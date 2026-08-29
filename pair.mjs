import makeWASocket, { useMultiFileAuthState, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, DisconnectReason } from "@whiskeysockets/baileys";
import qrcode from "qrcode-terminal";
import { join } from "path";
import { homedir } from "os";

const AUTH_DIR = join(homedir(), ".openclaw", "buildy-credentials", "whatsapp");

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, console) },
    browser: ["Buildy Buddy", "Chrome", "1.0.0"],
  });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", (u) => {
    const { connection, qr, lastDisconnect } = u;
    if (qr) {
      console.log("\n=== SCAN THIS QR WITH WHATSAPP BUSINESS ===\n");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      console.log("\n✅✅✅ FULLY CONNECTED AND LOGGED IN — leave running 10s then Ctrl+C\n");
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log("connection closed, code:", code);
      if (code !== DisconnectReason.loggedOut) {
        console.log(">> reconnecting after close...");
        setTimeout(start, 3000);
      } else {
        console.log(">> logged out, not reconnecting");
      }
    }
  });
}
start();
