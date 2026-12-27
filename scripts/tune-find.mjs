// Where fine-tuning could pay: repeated work that costs enough on larger models. Reads the ledger, which holds no prompts, and calls no model.
//   node scripts/tune-find.mjs --db <ledger> [--days 30] [--team <organisation>] [--like gpt-oss-20b] [--tune-usd 4] [--min-calls 200]
// --like: the model whose price a tuned one is taken to have. --tune-usd: what one tuning run costs.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { kindOf } from '../src/router.js';

const MODELS = JSON.parse(readFileSync(new URL('../models.json', import.meta.url))).models;

// One line per organisation and piece of work: the task tag when the caller sent one, else the kind of prompt.
export function find(db, { days = 30, team, price, tuneUsd = 4, minCalls = 200, now = Date.now() }) {
  const names = new Map(db.prepare('select distinct team from keys').all().map(r => ['t_' + createHash('sha256').update(r.team).digest('hex').slice(0, 12), r.team])), by = {};
  for (const r of db.prepare(`select r.team, r.tags, r.features, r.tokens_in, r.tokens_out, r.actual_usd, r.correct_checked, f.good from requests r
    left join (select request, min(good) good from feedback group by request) f on f.request = r.id
    where r.ts >= ? and r.cache_hit = 0 and r.served_model is not null and r.features is not null`).iterate(now - days * 86_400_000)) {
    const org = names.get(r.team) ?? r.team ?? 'no organisation';
    if (team && org !== team) continue;
    const task = JSON.parse(r.tags || '{}').task, work = task ? `task ${task}` : `kind ${kindOf(JSON.parse(r.features))}`;
    const g = by[JSON.stringify([org, work])] ??= { org, work, calls: 0, usd: 0, small_usd: 0, checked: 0, good: 0, bad: 0 };
    g.calls++; g.usd += r.actual_usd ?? 0; g.small_usd += ((r.tokens_in ?? 0) * price.in + (r.tokens_out ?? 0) * price.out) / 1e6;
    g.checked += r.correct_checked ? 1 : 0; if (r.good != null) g[r.good ? 'good' : 'bad']++;
  }
  return Object.values(by).map(g => {
    const saves = (g.usd - g.small_usd) * 30 / days; // for 30 days, if the tuned model could take every one of these calls
    return { ...g, saves, months: saves > 0 ? tuneUsd / saves : null, verdict: g.calls < minCalls ? 'too few calls to say' : saves <= 0 ? 'does not pay: it already runs at that price or lower' : tuneUsd / saves > 6 ? 'does not pay within six months' : 'worth a test' };
  }).sort((a, b) => b.saves - a.saves);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({ options: { db: { type: 'string' }, days: { type: 'string', default: '30' }, team: { type: 'string' }, like: { type: 'string', default: 'gpt-oss-20b' }, 'tune-usd': { type: 'string', default: '4' }, 'min-calls': { type: 'string', default: '200' } } });
  const like = MODELS.find(m => m.id === o.like), [days, tuneUsd, minCalls] = [o.days, o['tune-usd'], o['min-calls']].map(Number);
  if (!o.db || !like || !(days > 0) || !(tuneUsd >= 0) || !(minCalls >= 0)) { console.error(!like ? `no model "${o.like}" in models.json` : 'usage: node scripts/tune-find.mjs --db <ledger> [--days 30] [--team <organisation>] [--like <model>] [--tune-usd 4] [--min-calls 200]'); process.exit(2); }
  const db = new DatabaseSync(o.db, { readOnly: true }), rows = find(db, { days, team: o.team, price: like.price, tuneUsd, minCalls }); db.close();
  if (!rows.length) console.log(`no answered calls in the last ${days} days`);
  for (const r of rows) console.log(`${r.org}, ${r.work}: ${r.calls} calls, $${r.usd.toFixed(4)} at list price; at the price of ${o.like} $${r.small_usd.toFixed(4)}. ${r.verdict}${r.verdict === 'worth a test' ? `: up to $${r.saves.toFixed(2)} a month, so $${tuneUsd} for tuning is back in ${r.months < 1 ? 'under a month' : r.months.toFixed(1) + ' months'}` : ''}. Answers checked right ${r.checked}, marked good ${r.good}, marked bad ${r.bad}.`);
  console.log('This is money only. Whether a tuned model answers well enough is shown by scripts/eval.mjs, before and after. Hosting a tuned model is not in these sums.');
}
