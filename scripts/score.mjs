import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const GROUP = '120363403809662659_g.us';
const POINTS = { '👍': 1, '😂': 3, '❤️': 3, '🔥': 5, '💯': 5 };

function dateStr(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

const day = process.argv[2] || dateStr();
const archiveDir = join(homedir(), '.openclaw', 'archive');
const msgPath = join(archiveDir, `${GROUP}-${day}.jsonl`);
const reactPath = join(archiveDir, `reactions-${GROUP}-${day}.jsonl`);

function readJsonl(path) {
  try {
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch (e) {
    return [];
  }
}

const messages = readJsonl(msgPath);
const reactions = readJsonl(reactPath);

const msgAuthor = new Map();
const jidName = new Map();
for (const m of messages) {
  if (m.id && m.from) msgAuthor.set(m.id, m.from);
  if (m.from && m.pushName) jidName.set(m.from, m.pushName);
}

const tally = new Map();
let unmapped = 0;
for (const r of reactions) {
  const author = r.authorJid || msgAuthor.get(r.targetMsgId);
  if (!author) { unmapped++; continue; }
  const pts = POINTS[r.emoji];
  if (pts === undefined) continue;
  const t = tally.get(author) || { score: 0, count: 0 };
  t.score += pts;
  t.count += 1;
  tally.set(author, t);
}

const rows = [...tally.entries()]
  .map(([jid, t]) => ({ name: jidName.get(jid) || jid, score: t.score, count: t.count }))
  .sort((a, b) => b.score - a.score || b.count - a.count);

const nameW = Math.max(4, ...rows.map((r) => r.name.length));
console.log(`Digest scores — ${day}\n`);
console.log(`${'Name'.padEnd(nameW)}  ${'Score'.padStart(5)}  Reactions`);
for (const r of rows) {
  console.log(`${r.name.padEnd(nameW)}  ${String(r.score).padStart(5)}  ${r.count}`);
}
if (unmapped) console.log(`\n(${unmapped} reactions had no resolvable author)`);
