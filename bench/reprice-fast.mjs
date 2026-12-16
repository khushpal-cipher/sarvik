// Reprices the 2026-12-15 fast run at the prices now in models.json, with no new requests.
// Inputs: bench/fast-2026-12-15.log (served model and cost of each of the 300 requests, at the prices of that day),
// bench/fixtures.json (exact tokens of all 157 model answers) and the BENCH.md fast table (tokens per task type).
// The run's own ledger was in a temp folder the bench script deletes, so the earlier attempts of escalated requests
// are rebuilt per task type: their tokens are the type total minus the answers, and their model is the one cheaper
// rung whose old price reproduces the logged leftover cost (checked below, to 6-decimal log rounding).
// Usage: node bench/reprice-fast.mjs
import { readFileSync } from 'node:fs';
import { workload, keyOf } from '../scripts/bench.mjs';

const root = new URL('../', import.meta.url);
const OLD = { 'gpt-oss-20b': { in: 0.10, out: 0.50 }, 'qwen3-32b': { in: 0.29, out: 0.59 }, 'gpt-oss-120b': { in: 0.15, out: 0.75 } };
const NEW = Object.fromEntries(JSON.parse(readFileSync(new URL('models.json', root))).models.map(m => [m.id, m.price]));
const usd = (p, i, o) => (i * p.in + o * p.out) / 1e6;
const fx = JSON.parse(readFileSync(new URL('bench/fixtures.json', root))).completions;
const items = workload(300, 'fast');
const log = readFileSync(new URL('bench/fast-2026-12-15.log', root), 'utf8').trim().split('\n');
const md = readFileSync(new URL('BENCH.md', root), 'utf8');
const sec = md.slice(md.indexOf('<!-- bench:fast -->'), md.indexOf('<!-- /bench:fast -->'));
const bench = Object.fromEntries(sec.split('\n').filter(l => /^\| [a-z*]/.test(l) && !l.startsWith('| Task')).map(l => {
  const c = l.split('|').slice(1, -1).map(x => x.trim().replace(/\*\*/g, ''));
  return [c[0], { requests: +c[1], failed: +c[2], cache: c[3], esc: c[4], tin: +c[5], tout: +c[6], base: +c[8].slice(1) }];
}));
const GIT = { 'shop-api': { ticket: 'DEV-431', pr: '431' }, 'web-app': { ticket: 'DEV-502', pr: '502' }, docs: { ticket: 'DOC-7' } };

const rows = log.map((l, i) => {
  const [, type, status, what, c] = l.split(/\s+/), it = items[i];
  if (it.type !== type) throw new Error(`log line ${i + 1} is not ${it.type}`);
  const tags = { ...GIT[it.cwd] };
  for (const p of (it.tags ?? '').split(',')) { const [k, v] = p.split('='); if (v) tags[k.trim()] = v.trim(); }
  const r = { type, ok: status === '200', oldUsd: +c.slice(1), tags };
  if (r.ok && !what.startsWith('cache')) {
    const f = fx[keyOf(it)];
    if (f?.model !== what) throw new Error(`no answer for request ${i + 1}`);
    Object.assign(r, { model: what, tin: f.prompt_tokens, tout: f.completion_tokens });
  }
  return r;
});

const types = Object.keys(bench).filter(t => t !== 'overall'), out = {};
for (const t of types) {
  const rs = rows.filter(r => r.type === t), ans = rs.filter(r => r.model);
  const tin = bench[t].tin - ans.reduce((s, r) => s + r.tin, 0), tout = bench[t].tout - ans.reduce((s, r) => s + r.tout, 0);
  const left = rs.reduce((s, r) => s + r.oldUsd, 0) - ans.reduce((s, r) => s + usd(OLD[r.model], r.tin, r.tout), 0);
  let early = 0, earlyModel = null;
  if (tin || tout) {
    earlyModel = ['gpt-oss-20b', 'qwen3-32b'].find(m => Math.abs(usd(OLD[m], tin, tout) - left) < 3e-6);
    if (!earlyModel) throw new Error(`${t}: no single model explains the earlier attempts`);
    early = usd(NEW[earlyModel], tin, tout);
  }
  const actual = ans.reduce((s, r) => s + usd(NEW[r.model], r.tin, r.tout), 0) + early;
  const ids = k => new Set(rs.filter(r => r.tags[k]).map(r => r.tags[k])).size;
  out[t] = { ...bench[t], answered: rs.filter(r => r.ok).length, actual, tickets: ids('ticket'), prs: ids('pr'), earlyModel, earlyTokens: [tin, tout] };
}
const all = Object.values(out), sum = k => all.reduce((s, x) => s + x[k], 0);
const prActual = all.filter(x => x.prs).reduce((s, x) => s + x.actual, 0), prIds = new Set(rows.filter(r => r.tags.pr).map(r => r.tags.pr)).size;
const ticketIds = new Set(rows.filter(r => r.tags.ticket).map(r => r.tags.ticket)).size;
out.overall = { ...bench.overall, answered: sum('answered'), actual: sum('actual'), base: bench.overall.base, perTicket: sum('actual') / ticketIds, perPr: prActual / prIds };

const $ = x => x == null ? '-' : '$' + x.toFixed(4);
for (const [t, x] of Object.entries(out)) {
  const perT = x.perTicket ?? x.actual / x.tickets, perP = x.perPr ?? (x.prs ? x.actual / x.prs : null);
  console.log(`| ${t === 'overall' ? '**overall**' : t} | ${x.requests} | ${x.failed} | ${x.cache} | ${x.esc} | ${x.tin} | ${x.tout} | ${$(x.actual)} | ${$(x.base)} | ${((1 - x.actual / x.base) * 100).toFixed(1)}% | ${$(perT)} | ${$(perP)} |`);
}
for (const t of types) if (out[t].earlyModel) console.error(`${t}: earlier attempts ${out[t].earlyTokens.join(' in / ')} out on ${out[t].earlyModel}`);
console.error(`answered ${out.overall.answered}, failed ${out.overall.failed}; tickets ${ticketIds}, PRs ${prIds}`);
