// Writes one organisation's training examples as JSONL, in the shape MLX and most tuning services read. An example is a
// question and an answer that a person gave for this with "Keep for training" on the chat page; nothing else is ever read.
//   node scripts/tune-export.mjs --db <ledger> --team <organisation> [--out data/tuning/<organisation>]
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const MODELS = JSON.parse(readFileSync(new URL('../models.json', import.meta.url))).models;
const teamId = team => 't_' + createHash('sha256').update(team).digest('hex').slice(0, 12); // as in src/ledger.js, which would open the ledger for writing
// Only answers written by a model under one of these licences. The terms of closed models can forbid training on what they
// wrote, and the other licences here were not reviewed, so their answers are left out and counted.
export const OPEN = ['Apache-2.0', 'MIT'];

// rows, oldest first: { body, owner }. Of the same question asked twice the newest answer counts. About one in ten goes to each of
// valid and test, by a hash of the question, so an example stays on its side from one export to the next.
export function split(rows, models = MODELS) {
  const by = new Map(), left = { unreadable: 0, other_licence: 0, repeated: 0 }, out = { train: [], valid: [], test: [] };
  for (const { body, owner } of rows) {
    let e; try { e = JSON.parse(body); } catch {}
    const ms = e?.messages;
    if (!Array.isArray(ms) || ms.length !== 2 || ms.some((m, i) => m?.role !== ['user', 'assistant'][i] || typeof m.content !== 'string' || !m.content.trim())) { left.unreadable++; continue; }
    if (!OPEN.includes(models.find(m => m.id === String(e.model).split('/').pop())?.licence)) { left.other_licence++; continue; }
    const q = ms[0].content.trim().toLowerCase().replace(/\s+/g, ' ');
    if (by.has(q)) left.repeated++;
    by.set(q, { owner, messages: ms.map(({ role, content }) => ({ role, content })) });
  }
  for (const [q, { messages }] of by) { const n = createHash('sha256').update(q).digest()[0] % 10; out[n === 0 ? 'valid' : n === 1 ? 'test' : 'train'].push({ messages }); }
  return { ...out, left, people: new Set([...by.values()].map(x => x.owner)).size };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({ options: { db: { type: 'string' }, team: { type: 'string' }, out: { type: 'string' } } });
  if (!o.db || !o.team) { console.error('usage: node scripts/tune-export.mjs --db <ledger> --team <organisation> [--out <folder>]'); process.exit(2); }
  const db = new DatabaseSync(o.db, { readOnly: true }), rows = db.prepare("select body, owner from kept where kind='example' and team=? order by updated, id").all(teamId(o.team));
  db.close();
  const s = split(rows), dir = o.out ?? fileURLToPath(new URL(`../data/tuning/${teamId(o.team)}`, import.meta.url));
  console.log(`${rows.length} examples given; left out: ${s.left.unreadable} not readable, ${s.left.other_licence} written by a model whose licence is not ${OPEN.join(' or ')}, ${s.left.repeated} asked twice`);
  if (!s.train.length) { console.error('nothing to train on, so nothing was written'); process.exit(1); }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of ['train', 'valid', 'test']) { const p = join(dir, f + '.jsonl'); writeFileSync(p, s[f].map(x => JSON.stringify(x) + '\n').join(''), { mode: 0o600 }); chmodSync(p, 0o600); }
  console.log(`${dir}: ${s.train.length} to train on, ${s.valid.length} to validate, ${s.test.length} kept apart for a test, from ${s.people} people`);
  console.log('Read the files before you use them: they hold whatever people wrote. An example deleted later stays in a file and in a model made before.');
}
