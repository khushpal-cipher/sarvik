import { randomUUID } from 'node:crypto';
import { record, cost, r8 } from './ledger.js';
import { config } from './upstream.js';
import { textOf } from './router.js';
import { MODEL_PREFIX } from './brand.js';

// Switched off, 25 December 2026: no file that serves requests loads this, and <slug>/split is refused in handleChat
// (split_unavailable). What it does when called: one call plans up to 4 independent parts, each part goes through Auto, and
// a last call joins them. One ledger row holds every call. A plan that cannot be used, or a part that fails, means one
// normal Auto call instead, and the row still holds what was spent before it.
const PLAN = `Decide whether the user's last message can be cut into 2 to 4 parts that can be worked on at the same time, none needing the result of another.
Reply with JSON only: {"parts": ["...", "..."]}. Each part is a full instruction of one or two sentences. When it cannot be cut like that, reply {"parts": []}.`;
const parts = text => {
  try { const p = JSON.parse(text).parts; return Array.isArray(p) && p.length >= 2 && p.length <= 4 && p.every(x => typeof x === 'string' && x.trim()) ? p : null; } catch { return null; }
};

// chat: the pipeline's own function, (body, ctx, {}) => result, run with ctx.collect so that no call writes a row itself.
export async function split(body, ctx, chat) {
  const t0 = Date.now(), cid = ctx.correlationId ?? randomUUID(), rows = [];
  const { model: _, stream, ...rest } = body;
  const inner = { ...ctx, correlationId: cid, live: null, sink: null, dataVersion: null, summary: null, modelHeader: undefined, task: undefined, gateStrict: false, collect: r => rows.push(r) };
  const call = (messages, extra = {}) => chat({ ...rest, ...extra, messages, model: MODEL_PREFIX + 'auto' }, inner, {});
  const system = body.messages.filter(m => m.role === 'system'), asked = body.messages.filter(m => m.role !== 'system');
  const plain = why => call(body.messages).then(r => ({ r, why }));

  const run = async () => {
    if (body.tools?.length || body.response_format || body.tests) return plain('tools, JSON and tests are not split');
    const plan = await call([{ role: 'system', content: PLAN }, ...asked], { response_format: { type: 'json_object' } });
    const list = plan.status === 200 && plan.body.kif.gate.passed ? parts(plan.body.choices[0].message.content) : null;
    if (!list) return plain(plan.status === 200 ? 'no usable plan' : `the plan failed: ${plan.body.error.message}`);
    const done = await Promise.all(list.map(p => call([...body.messages, { role: 'user', content: `Do only this part of it, and nothing else:\n${p}` }])));
    const bad = done.find(r => r.status !== 200 || !r.body.kif.gate.passed);
    if (bad) return plain('a part failed');
    const r = await call([...system, ...asked, { role: 'user', content: `The work was done in parts. Join them into the one final answer to my request above, in the form I asked for, and correct what contradicts.\n\n${list.map((p, i) => `Part ${i + 1}: ${p}\n${textOf(done[i].body.choices[0].message.content)}`).join('\n\n')}` }]);
    return r.status === 200 ? { r, parts: list.length } : plain('joining failed');
  };
  const out = await run(), { r } = out;
  if (!rows.length) return r; // refused before any call: nothing was spent
  const last = rows.at(-1), sum = k => rows.reduce((n, x) => n + (x[k] ?? 0), 0), actual = r8(sum('actual_usd'));
  const rule = out.parts ? `split: ${out.parts} parts, ${rows.length} calls` : `split: one normal call, ${out.why}`;
  // the baseline is one call for the question as it was asked, with the final answer's length
  const first = rows.at(out.parts ? 1 : -1), base = r.status === 200 ? r8(cost(config().baselines[last.baseline_model], first.tokens_in, r.body.usage.completion_tokens)) : 0;
  record({ ...last, requested_model: MODEL_PREFIX + 'split', actual_usd: actual, baseline_usd: base, saved_usd: last.correct_checked ? r8(base - actual) : 0,
    tokens_in: sum('tokens_in'), tokens_out: sum('tokens_out'), attempts: JSON.stringify(rows.flatMap(x => JSON.parse(x.attempts))), tokens_est: null,
    latency_ms: Date.now() - t0, upstream_ms: Math.min(Date.now() - t0, sum('upstream_ms')), route_reason: `${rule}; ${last.route_reason}` });
  if (r.kif) Object.assign(r.kif, { requested_model: MODEL_PREFIX + 'split', cost_usd: actual, baseline_usd: base, saved_usd: last.correct_checked ? r8(base - actual) : 0, rule: `${rule}; ${r.kif.rule}`,
    split: out.parts ? { parts: out.parts, calls: rows.length } : { parts: 0, reason: out.why } });
  if (r.status === 200) r.body.usage.cost = actual;
  else r.headers['x-kif-cost-usd'] = actual.toFixed(8);
  return r;
}
