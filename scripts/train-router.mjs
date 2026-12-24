// Writes router-weights.json: what Auto goes by. From the graded answers in eval/results, and from the marks people gave
// (POST /v1/feedback) when --db names a ledger. You run it; nothing retrains by itself.
//   node scripts/train-router.mjs                    graded answers only
//   node scripts/train-router.mjs --db <ledger>      with the marks; one key counts for at most --cap (3) marks per kind and model
//   node scripts/train-router.mjs --check            only print the held-out figures, write nothing
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { loadTasks, resultsOf, messagesOf, MODELS_SEEN } from './eval.mjs';
import { features, score, inputs, sigmoid, kindOf, LOW, HARD_FROM } from '../src/router.js';
import { embedder } from '../src/embed.js';

export const CHEAP = 'gpt-oss-20b';

// Logistic regression by plain gradient descent, with a pull towards 0 because there are more inputs than examples.
export function fit(rows, { l2 = 0.02, steps = 400, rate = 1 } = {}) {
  const w = new Array(rows[0].x.length).fill(0);
  for (let s = 0; s < steps; s++) {
    const g = w.map(v => l2 * v);
    for (const { x, y } of rows) { const d = (sigmoid(w, x) - y) / rows.length; for (let i = 0; i < x.length; i++) g[i] += d * x[i]; }
    for (let i = 0; i < w.length; i++) w[i] -= rate * g[i];
  }
  return w;
}

// Every row is judged once by a model that did not see it (five parts, split by a fixed rule, so it is the same each time).
export function heldOut(rows, parts = 5) {
  const says = rows.map(() => 0);
  for (let p = 0; p < parts; p++) {
    const w = fit(rows.filter((_, i) => i % parts !== p));
    rows.forEach((r, i) => { if (i % parts === p) says[i] = sigmoid(w, r.x); });
  }
  const acc = f => rows.filter((r, i) => f(r, i) === !!r.y).length / rows.length, wrong = rows.filter(r => r.y).length;
  return { n: rows.length, wrong, trained: acc((r, i) => says[i] > HARD_FROM), old: acc(r => r.old >= LOW), old_words_only: acc(r => r.plain >= LOW), always_cheap: 1 - wrong / rows.length,
    caught: rows.filter((r, i) => r.y && says[i] > HARD_FROM).length, sent_up: says.filter(x => x > HARD_FROM).length };
}

// Marks: how a kind of prompt went on a model, by key. No text is stored, so they count on the scores, not on single prompts.
export function marks(db, cap = 3) {
  const by = {};
  for (const r of db.prepare(`select f.key_id, f.good, r.features, r.served_model from feedback f join requests r on r.id = f.request
    where r.served_model is not null order by f.created`).all()) {
    const kind = kindOf(JSON.parse(r.features)), k = `${kind}\0${r.served_model}`, m = by[k] ??= { kind, model: r.served_model, keys: {}, n: 0, good: 0 };
    if ((m.keys[r.key_id] = (m.keys[r.key_id] ?? 0) + 1) > cap) continue;
    m.n++; m.good += r.good;
  }
  return Object.values(by);
}
export function addMarks(scores, list) {
  const out = structuredClone(scores);
  // a mark says nothing about price, so the price per right answer is kept as it was measured
  for (const { kind, model, n, good } of list) { const s = out[kind]?.[model]; if (s) { const each = s.usd / s.passed; s.n += n; s.passed += good; s.usd = +(each * s.passed).toFixed(8); } }
  return out;
}

export async function graded() {
  const tasks = loadTasks().filter(t => !['repair', 'chats', 'parts'].includes(t.group)), scores = {}, rows = [], e = embedder(), f = new Map();
  for (const t of tasks) { const body = { messages: await messagesOf(t), ...(t.json && { response_format: { type: 'json_object' } }) }; f.set(t.id, features(body)); }
  for (const model of MODELS_SEEN()) {
    const res = await resultsOf(model, 'full', tasks);
    for (const t of tasks) {
      const r = res.get(t.id); if (!r || r.pass === null) continue;
      const s = (scores[kindOf(f.get(t.id))] ??= {})[model] ??= { n: 0, passed: 0, usd: 0 };
      s.n++; s.passed += r.pass; s.usd = +(s.usd + r.usd).toFixed(8);
      if (model === CHEAP) rows.push({ x: inputs(e.vec(t.prompt), f.get(t.id)), y: +!r.pass, old: score(f.get(t.id)), plain: score({ ...f.get(t.id), care: [] }) });
    }
  }
  return { scores, rows, embedder: e.name };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({ options: { db: { type: 'string' }, cap: { type: 'string', default: '3' }, check: { type: 'boolean' } } });
  const g = await graded(), h = heldOut(g.rows), pct = x => (100 * x).toFixed(1) + '%';
  console.log(`Will ${CHEAP} be wrong? ${h.n} graded answers, ${h.wrong} wrong. Right about that, on answers held out of the training:\n  trained ${pct(h.trained)}, hand-set score ${pct(h.old)}, the 14 keywords alone ${pct(h.old_words_only)}, always saying "it is right" ${pct(h.always_cheap)}\n  it sends ${h.sent_up} of ${h.n} up, and ${h.caught} of the ${h.wrong} wrong ones are among them`);
  let scores = g.scores;
  if (o.db) { const db = new DatabaseSync(o.db, { readOnly: true }), m = marks(db, Number(o.cap)); db.close(); scores = addMarks(scores, m); console.log(`marks counted: ${m.reduce((n, x) => n + x.n, 0)}`); }
  for (const [k, ms] of Object.entries(scores)) console.log(`${k}: ` + Object.entries(ms).map(([m, s]) => `${m} ${s.passed}/${s.n}, $${(s.usd / s.passed).toFixed(6)}`).join('; '));
  // It may steer only when it beats the hand-set score and also a plain guess, on answers it did not see.
  const steers = h.trained > h.old && h.trained > h.always_cheap;
  console.log(steers ? 'the trained model steers' : 'the trained model is no better than a plain guess, so it is left out: the scores per kind steer, and the hand-set score where there are none');
  if (!o.check) writeFileSync(new URL('../router-weights.json', import.meta.url), JSON.stringify({ made: new Date().toISOString().slice(0, 10), scores, cheap: steers ? { model: CHEAP, embedder: g.embedder, w: fit(g.rows).map(x => +x.toFixed(4)) } : null }) + '\n');
}
