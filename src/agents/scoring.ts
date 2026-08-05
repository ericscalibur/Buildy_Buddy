import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localDayStr } from '../config/loader.js';

const POINTS: Record<string, number> = { '👍': 1, '😂': 3, '❤️': 3, '🔥': 5, '💯': 5 };

function readJsonl(path: string): any[] {
  try {
    return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

export function buildScoreTable(groupJid: string, day = localDayStr()): string | null {
  const group = groupJid.replace('@', '_');
  const dir = join(homedir(), '.openclaw', 'archive');
  const messages = readJsonl(join(dir, `${group}-${day}.jsonl`));
  const reactions = readJsonl(join(dir, `reactions-${group}-${day}.jsonl`));

  const jidName = new Map<string, string>();
  const msgAuthor = new Map<string, string>();
  for (const m of messages) {
    if (m.id && m.from) msgAuthor.set(m.id, m.from);
    if (m.from && m.pushName) jidName.set(m.from, m.pushName);
  }

  const tally = new Map<string, { score: number; count: number }>();
  for (const r of reactions) {
    const author = r.authorJid || msgAuthor.get(r.targetMsgId);
    if (!author) continue;
    const pts = POINTS[r.emoji];
    if (pts === undefined) continue;
    const t = tally.get(author) || { score: 0, count: 0 };
    t.score += pts;
    t.count += 1;
    tally.set(author, t);
  }

  const rows = [...tally.entries()]
    .map(([jid, t]) => ({ name: jidName.get(jid), score: t.score, count: t.count }))
    .filter((r) => r.name !== undefined && r.count >= 2)
    .map((r) => ({ name: r.name, score: r.score, count: r.count }))
    .sort((a, b) => b.score - a.score || b.count - a.count);

  if (rows.length === 0) return null;

  const lines = rows.map((r, i) => `${i + 1}. ${r.name} — ${r.score} pts (${r.count})`);
  return `🏆 *Participation — ${day}*\n\n${lines.join('\n')}`;
}
