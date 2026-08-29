import { writeFile, unlink } from 'fs/promises';
import { initDirectories, PID_FILE } from './config/loader.js';
import { connect } from './channels/whatsapp/index.js';
import { startScheduler } from './cron/manager.js';
import { startApiServer } from './api/server.js';
import { notify, ntfyConfigured } from './notify.js';

export async function startGateway() {
  await initDirectories();
  await writeFile(PID_FILE, String(process.pid), 'utf-8');

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  if (!ntfyConfigured()) {
    console.warn('[ntfy] BUILDY_NTFY_TOPIC is not set — push alerts are disabled.');
  }

  console.log('Starting OpenClaw gateway...');
  await startApiServer();
  await connect();
  await startScheduler();
  console.log('OpenClaw gateway running. Press Ctrl+C to stop.');
}

async function cleanup() {
  console.log('\nShutting down...');
  try { await unlink(PID_FILE); } catch {}
  notify('Buildy gateway stopped — no digest will run until restarted.', {
    priority: 'urgent',
    tags: 'stop',
  });
  setTimeout(() => process.exit(0), 500);
}
