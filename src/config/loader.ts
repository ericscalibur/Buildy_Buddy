import { readFile, writeFile, mkdir, appendFile } from 'fs/promises';
import { join } from 'path';
import { homedir } from 'os';
import type { OpenClawConfig, CronJob, BufferedMessage } from './types.js';

export const OPENCLAW_DIR = join(homedir(), '.openclaw');
export const CONFIG_FILE = join(OPENCLAW_DIR, 'digest-bot.json');
export const CRONS_FILE = join(OPENCLAW_DIR, 'crons.json');
export const BUFFERS_DIR = join(OPENCLAW_DIR, 'buffers');
export const CREDENTIALS_DIR = join(OPENCLAW_DIR, 'buildy-credentials');
export const LOGS_DIR = join(OPENCLAW_DIR, 'logs');
export const PID_FILE = join(OPENCLAW_DIR, 'gateway.pid');
export const RUN_HISTORY_DIR = join(OPENCLAW_DIR, 'run-history');
export const ARCHIVE_DIR = join(OPENCLAW_DIR, 'archive');

export const DEFAULT_CONFIG: OpenClawConfig = {
  provider: 'ollama',
  model: 'gemma4:e4b',
  agents: {
    default: 'main',
    list: [
      { id: 'main', workspace: join(OPENCLAW_DIR, 'workspace') },
      { id: 'digest', workspace: join(OPENCLAW_DIR, 'workspace-digest') },
    ],
  },
  bindings: [],
  channels: {
    whatsapp: {
      dmPolicy: 'allowlist',
      allowFrom: [],
      groupPolicy: 'allowlist',
      groupAllowFrom: [],
      groups: {},
      historyBuffer: 200,
    },
  },
  cron: {
    enabled: true,
    maxConcurrentRuns: 1,
    retry: {
      maxAttempts: 3,
      backoffMs: [60000, 120000, 300000],
      retryOn: ['rate_limit', 'overloaded', 'network', 'server_error'],
    },
  },
};

export async function initDirectories() {
  for (const dir of [
    OPENCLAW_DIR,
    join(OPENCLAW_DIR, 'workspace'),
    join(OPENCLAW_DIR, 'workspace-digest'),
    BUFFERS_DIR,
    join(CREDENTIALS_DIR, 'whatsapp'),
    LOGS_DIR,
    RUN_HISTORY_DIR,
  ]) {
    await mkdir(dir, { recursive: true });
  }
}

export async function loadConfig(): Promise<OpenClawConfig> {
  try {
    return JSON.parse(await readFile(CONFIG_FILE, 'utf-8')) as OpenClawConfig;
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export async function saveConfig(config: OpenClawConfig) {
  await mkdir(OPENCLAW_DIR, { recursive: true });
  await writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
}

export async function loadCronJobs(): Promise<CronJob[]> {
  try {
    return JSON.parse(await readFile(CRONS_FILE, 'utf-8')) as CronJob[];
  } catch {
    return [];
  }
}

export async function saveCronJobs(jobs: CronJob[]) {
  await writeFile(CRONS_FILE, JSON.stringify(jobs, null, 2), 'utf-8');
}

export async function loadAgentSystemPrompt(workspacePath: string): Promise<string> {
  try {
    return await readFile(join(workspacePath, 'AGENTS.md'), 'utf-8');
  } catch {
    return 'You are a helpful assistant.';
  }
}

function sanitizeJid(jid: string): string {
  return jid.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export async function loadMessageBuffer(groupJid: string): Promise<BufferedMessage[]> {
  try {
    return JSON.parse(
      await readFile(join(BUFFERS_DIR, `${sanitizeJid(groupJid)}.json`), 'utf-8')
    ) as BufferedMessage[];
  } catch {
    return [];
  }
}

export async function saveMessageBuffer(groupJid: string, messages: BufferedMessage[]) {
  await mkdir(BUFFERS_DIR, { recursive: true });
  await writeFile(
    join(BUFFERS_DIR, `${sanitizeJid(groupJid)}.json`),
    JSON.stringify(messages, null, 2),
    'utf-8'
  );
}

export async function appendToBuffer(groupJid: string, msg: BufferedMessage, maxSize: number) {
  let buf = await loadMessageBuffer(groupJid);
  buf.push(msg);
  // Prune messages older than 24 hours
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  buf = buf.filter((m) => m.timestamp >= cutoff);
  // Also enforce count limit
  if (buf.length > maxSize) buf = buf.slice(buf.length - maxSize);
  await saveMessageBuffer(groupJid, buf);
}

export async function clearMessageBuffer(groupJid: string) {
  await saveMessageBuffer(groupJid, []);
}

export async function isGatewayRunning(): Promise<number | null> {
  try {
    const pid = parseInt(await readFile(PID_FILE, 'utf-8'), 10);
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

// Durable, append-only message archive. Never pruned, never cleared.
// One JSONL file per group per day. Independent of the buffer lifecycle.
export async function persistMessage(
  groupJid: string,
  msg: BufferedMessage & { id?: string }
): Promise<void> {
  await mkdir(ARCHIVE_DIR, { recursive: true });
  const day = localDayStr(msg.timestamp);
  const file = join(ARCHIVE_DIR, `${sanitizeJid(groupJid)}-${day}.jsonl`);
  await appendFile(file, JSON.stringify(msg) + '\n', 'utf-8');
}

// Durable reaction record for participation scoring.
// Same JSONL-per-day pattern as persistMessage. Purged at tally time (see wipeArchive).
export interface ArchivedReaction {
  reactorJid: string;   // who reacted
  targetMsgId: string;  // message being reacted to
  authorJid: string;    // author of that message (for crediting points)
  emoji: string;        // reaction emoji; empty string = reaction removed
  timestamp: number;
}

export async function persistReaction(
  groupJid: string,
  reaction: ArchivedReaction
): Promise<void> {
  await mkdir(ARCHIVE_DIR, { recursive: true });
  const day = localDayStr(reaction.timestamp);
  const file = join(ARCHIVE_DIR, `reactions-${sanitizeJid(groupJid)}-${day}.jsonl`);
  await appendFile(file, JSON.stringify(reaction) + '\n', 'utf-8');
}

// Purge all archive files for a group (messages + reactions, all days).
// Called after the tally completes, implementing the self-purging daily cycle.
export async function wipeArchive(groupJid: string): Promise<void> {
  const { readdir, unlink } = await import('fs/promises');
  const prefix = sanitizeJid(groupJid);
  let files: string[];
  try {
    files = await readdir(ARCHIVE_DIR);
  } catch {
    return;
  }
  for (const f of files) {
    if (f.includes(prefix) && f.endsWith('.jsonl')) {
      await unlink(join(ARCHIVE_DIR, f)).catch(() => {});
    }
  }
}

// Look up a message's author + pushName from the archive by message ID.
// Reactions only carry the target message ID, so we resolve the author here.
export async function lookupMessageAuthor(
  groupJid: string,
  msgId: string
): Promise<{ authorJid: string; pushName?: string } | null> {
  const { readdir } = await import('fs/promises');
  const prefix = sanitizeJid(groupJid);
  let files: string[];
  try {
    files = await readdir(ARCHIVE_DIR);
  } catch {
    return null;
  }
  for (const f of files) {
    if (!f.startsWith(prefix) || !f.endsWith('.jsonl')) continue;
    if (f.startsWith('reactions-')) continue;
    let content: string;
    try {
      content = await readFile(join(ARCHIVE_DIR, f), 'utf-8');
    } catch {
      continue;
    }
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      try {
        const m = JSON.parse(line);
        if (m.id === msgId) return { authorJid: m.from, pushName: m.pushName };
      } catch {}
    }
  }
  return null;
}

// Remove a single message from the buffer by its WhatsApp key id (revoke/delete).
export async function removeFromBuffer(groupJid: string, msgId: string): Promise<boolean> {
  const buf = await loadMessageBuffer(groupJid);
  const next = buf.filter((m) => m.id !== msgId);
  if (next.length === buf.length) return false;
  await saveMessageBuffer(groupJid, next);
  return true;
}

// El Salvador is UTC-6 year-round (no DST). Compute the local calendar date
// for a given epoch-ms timestamp, so archive files bucket by community day,
// not UTC day. Used by persistMessage, persistReaction, and the scorer.
export function localDayStr(timestampMs: number = Date.now()): string {
  return new Date(timestampMs - 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
