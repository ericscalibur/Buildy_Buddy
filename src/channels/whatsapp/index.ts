import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  type WASocket,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import { join } from 'path';
import { CREDENTIALS_DIR, appendToBuffer, persistMessage, persistReaction, lookupMessageAuthor, loadConfig, removeFromBuffer } from '../../config/loader.js';
import type { BufferedMessage } from '../../config/types.js';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'qr';

const AUTH_DIR = join(CREDENTIALS_DIR, 'whatsapp');

const silentLogger = {
  level: 'silent',
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  child: () => silentLogger,
} as unknown as import('pino').Logger;

let sock: WASocket | null = null;
let status: ConnectionStatus = 'disconnected';
let qrCode: string | null = null;
let hasConnectedBefore = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnecting = false;

export const getConnectionStatus = (): ConnectionStatus => status;
export const getQrCode = (): string | null => qrCode;
export const getSocket = (): WASocket | null => sock;

export async function connect(onQR?: (qr: string) => void): Promise<void> {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  status = 'connecting';

  sock = makeWASocket({
    version,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, silentLogger),
    },
    printQRInTerminal: false,
    logger: silentLogger,
    browser: ['OpenClaw', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      qrCode = qr;
      status = 'qr';
      onQR?.(qr);
    }

    if (connection === 'close') {
      status = 'disconnected';
      const shouldReconnect =
        (lastDisconnect?.error as Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
      if (shouldReconnect) {
        if (!reconnecting) {
          reconnecting = true;
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => { reconnecting = false; connect(onQR); }, 5000);
        }
        fetch('https://ntfy.sh/buildy-bies-alert', {
          method: 'POST',
          body: 'Buildy WhatsApp disconnected — messages will not be buffered until reconnected.',
          headers: { Title: 'Buildy Alert', Priority: 'urgent', Tags: 'warning' },
        }).catch(() => {});
      }
    } else if (connection === 'open') {
      const wasReconnect = hasConnectedBefore;
      hasConnectedBefore = true;
      status = 'connected';
      reconnecting = false;
      qrCode = null;
      console.log('[whatsapp] connected');
      if (wasReconnect) {
        fetch('https://ntfy.sh/buildy-bies-alert', {
          method: 'POST',
          body: 'Buildy WhatsApp reconnected — all good.',
          headers: { Title: 'Buildy Alert', Priority: 'default', Tags: 'white_check_mark' },
        }).catch(() => {});
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    const config = await loadConfig();
    const waConfig = config.channels?.whatsapp;
    if (!waConfig) return;

    for (const msg of messages) {
      const proto = msg.message?.protocolMessage;
      if (proto && proto.type === 0 && proto.key?.id) {
        const gjid = msg.key.remoteJid;
        if (gjid && gjid.endsWith('@g.us')) {
          const removed = await removeFromBuffer(gjid, proto.key.id);
          console.error('[REVOKE]', proto.key.id, removed ? 'removed from buffer' : 'not in buffer');
        }
        continue;
      }
      if (msg.message?.reactionMessage) console.error('[UPSERT-REACTION]', JSON.stringify(msg.message.reactionMessage), 'key:', JSON.stringify(msg.key));
      if (!msg.message || msg.key.fromMe) continue;

      const jid = msg.key.remoteJid;
      if (!jid) continue;

      const body =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text ||
        msg.message?.imageMessage?.caption ||
        '';
      if (!body) continue;

      // Group message — buffer it
      if (jid.endsWith('@g.us')) {
        if (waConfig.groupPolicy === 'allowlist' && !waConfig.groupAllowFrom?.includes(jid)) continue;
        const buffered: BufferedMessage = {
          from: msg.key.participant || jid,
          id: msg.key.id ?? undefined,
          pushName: msg.pushName ?? undefined,
          body,
          timestamp: (msg.messageTimestamp as number) * 1000,
        };
        await appendToBuffer(jid, buffered, waConfig.historyBuffer ?? 200);
        await persistMessage(jid, { ...buffered, id: msg.key.id ?? undefined });
        continue;
      }

      // DM — @s.whatsapp.net or @lid (newer WA privacy format)
      const isDm = jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
      if (!isDm) continue;

      // For @s.whatsapp.net verify against adminNumber; @lid is opaque so we trust it
      if (jid.endsWith('@s.whatsapp.net')) {
        const senderNumber = jid.replace('@s.whatsapp.net', '').replace(/\D/g, '');
        const adminNumber = config.adminNumber?.replace(/\D/g, '');
        if (adminNumber && !senderNumber.includes(adminNumber)) continue;
      }

      try {
        const { runDmAgent } = await import('../../agents/runner.js');
        const reply = await runDmAgent(body, config);
        if (reply && reply.trim() !== 'NO_REPLY') {
          await sock!.sendMessage(jid, { text: reply });
        }
      } catch (err) {
        console.error('[whatsapp] DM agent error:', err);
      }
    }
  });

  sock.ev.on('messages.reaction', async (reactions) => {
    console.error('[REACTION-DEBUG] raw event:', JSON.stringify(reactions, null, 2));
    const config = await loadConfig();
    const waConfig = config.channels?.whatsapp;
    if (!waConfig) return;

    for (const r of reactions) {
      const targetJid = r.key?.remoteJid;
      if (!targetJid || !targetJid.endsWith('@g.us')) continue;
      if (waConfig.groupPolicy === 'allowlist' && !waConfig.groupAllowFrom?.includes(targetJid)) continue;

      const targetMsgId = r.key?.id;
      if (!targetMsgId) continue;

      // Reactor JID: on group reactions this is the reaction's own key.participant
      const reactorJid = r.reaction?.key?.participant || r.reaction?.key?.remoteJid || '';
      const emoji = r.reaction?.text ?? '';
      const ts = r.reaction?.senderTimestampMs
        ? Number(r.reaction.senderTimestampMs)
        : Date.now();

      const author = await lookupMessageAuthor(targetJid, targetMsgId);
      if (!author) continue; // reaction to a message outside this cycle — skip

      await persistReaction(targetJid, {
        reactorJid,
        targetMsgId,
        authorJid: author.authorJid,
        emoji,
        timestamp: ts,
      });
    }
  });
}


export async function listGroups(): Promise<Array<{ id: string; subject: string; participants: number }>> {
  if (!sock || status !== 'connected') throw new Error('WhatsApp not connected');
  const groups = await sock.groupFetchAllParticipating();
  return Object.values(groups).map((g) => ({
    id: g.id,
    subject: g.subject,
    participants: g.participants.length,
  }));
}

function waitForConnection(timeoutMs = 90000): Promise<void> {
  if (sock && status === 'connected') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const iv = setInterval(() => {
      if (sock && status === 'connected') { clearInterval(iv); resolve(); }
      else if (Date.now() - start > timeoutMs) { clearInterval(iv); reject(new Error('WhatsApp not connected (timeout)')); }
    }, 1000);
  });
}

export async function sendTextMessage(jid: string, text: string): Promise<void> {
  await waitForConnection();
  await sock!.sendMessage(jid, { text });
}

export async function disconnect(): Promise<void> {
  if (sock) {
    await sock.logout();
    sock = null;
    status = 'disconnected';
  }
}
