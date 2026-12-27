import { randomUUID } from 'node:crypto';
import { available, config, callModel, streamModel, firstOutputMs, offline, limitsOf } from './upstream.js';
import { features, score, askTier, textOf, LOW, HIGH, kindOf, rank, rateOf, poor, chanceWrong, HARD_FROM } from './router.js';
import { runGate, judge, opening } from './gates.js';
import { liveAttempt, sendRest, sendTail, sendWhole, LIVE } from './live.js';
import { matcher } from './stops.js';
import { cacheable, fileUnder, lastUser, lookup, store } from './semcache.js';
import { compressMessages, summarise } from './compress.js';
import { getSummary, keepSummary } from './chats.js';
import { toolSearch, wanted } from './toolsearch.js';
import { POLICY, decide, ladder, canonModel, bareModel } from './taskpolicy.js';
import { settle, record, cost, r8, teamId, sessionId } from './ledger.js';
import { keysFor } from './secrets.js';
import { costByTag } from './status.js';
import { countBody, countText, factor, exact } from './tokens.js';
import { db } from './db.js';
import { NAME, MODEL_PREFIX } from './brand.js';
import { NATIVE } from './upstream-anthropic.js';

// The error contract: every error is {error:{message, type, code}} with one of these codes.
const TYPE = { rate_limited: 'rate_limit_error', upstream_unavailable: 'api_error', invalid_request: 'invalid_request_error',
  no_provider: 'api_error', permission_denied: 'permission_error', min_tier_unavailable: 'api_error', model_not_found: 'api_error', gate_failed: 'invalid_request_error', authentication_error: 'authentication_error',
  key_expired: 'authentication_error', key_revoked: 'authentication_error', quota_exceeded: 'rate_limit_error', too_many_concurrent: 'rate_limit_error', payload_too_large: 'invalid_request_error', first_output_timeout: 'api_error', stall_timeout: 'api_error' };
export const errBody = (message, code, extra = {}) => ({ error: { message, type: TYPE[code] ?? 'invalid_request_error', code, ...extra } });
const err = (status, message, code, { headers = {}, kif, ...extra } = {}) =>
  ({ status, body: errBody(message, code, extra), headers, kif });

// Google's total also counts the thinking tokens, which it bills as output and leaves out of completion_tokens (as others
// report it; not seen here), so the larger figure is taken. Cached tokens count apart only for a model priced that way.
const usage = ({ usage: u }, price) => {
  const tin = u?.prompt_tokens ?? 0, d = u?.prompt_tokens_details;
  return { tin, tout: Math.max(u?.completion_tokens ?? 0, (u?.total_tokens ?? 0) - tin), ...(price?.cached != null && { cached: d?.cached_tokens ?? 0, written: d?.cache_write_tokens ?? 0 }) };
};
const att = (m, r) => ({ model: m.id, price: m.price, lane: r.lane?.lane, ...usage(r, m.price) });
// signed thinking blocks belong to the one conversation they came from, so a kept answer has none
const unsigned = c => ({ ...c, choices: c.choices.map(({ message: { thinking_blocks, ...message }, ...ch }) => ({ ...ch, message })) });
const KEYLESS_402 = ' (keyless tier: one reply per 45 s per IP; wait and retry, or set GROQ_API_KEY, OPENROUTER_API_KEY or OLLAMA_URL)';
// Upstream failures that move to the next rung; any other 4xx (incl. 402) is the client's problem.
// 404 = this provider no longer serves the model: a provider failure, not the client's, so it falls through too.
// json_validate_failed: the provider checked JSON mode itself and the model's output was not valid JSON. That is
// the model failing the JSON gate at the provider, so it climbs like a failed gate, not a client error.
// tool_use_failed: the model did not call the tool it was told to call; too long: another model may read more.
const fallbackWhy = e => e.code === 'json_validate_failed' ? 'invalid_output' : e.code === 'tool_use_failed' ? 'tool_not_called'
  : ['context_length_exceeded', 'request_too_large'].includes(e.code) ? 'too_long' : e.status === 429 ? 'rate_limited' : e.status === 404 ? 'model_unavailable' : e.status >= 500 ? 'upstream_5xx'
  : e.name === 'TimeoutError' ? 'timeout' : e.status ? null : 'network';
// Thinking levels: OpenAI and Anthropic names, mapped to the nearest level the upstreams take.
// The most one upstream call can cost at a model's price, for budget holds: tokens in are at most the UTF-8 bytes
// sent plus chat-template overhead (extraIn: the classifier's or judge's own prompt); tokens out at most max_tokens.
const maxIn = (body, extraIn = 0) => Math.max(Buffer.byteLength(JSON.stringify(body)), body[NATIVE] ? Buffer.byteLength(JSON.stringify(body[NATIVE].body)) : 0) + 8 * (body.messages?.length ?? 0) + 64 + extraIn;
export function callMax(price, body, extraIn = 0, out = body.max_completion_tokens ?? body.max_tokens) {
  if (!(out >= 0)) throw new Error('a budget hold needs max_tokens');
  const tin = maxIn(body, extraIn);
  return Math.ceil(cost(price, tin, out, { written: tin }) * 1e8) / 1e8; // a write to the prompt cache is the dearest way to read a token
}
// Before each billed call, hold its worst case against the person's budget (ctx.hold, set only when they have one).
// Returns null when held, or the reason it does not fit. The call is never made without a hold.
export const images = body => body.messages.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url').length : 0), 0);
// images are priced at the most tokens an image costs on any of the model's lanes, on top of the bytes sent
export const imageTokens = m => Math.max(0, ...m.providers.map(p => p.image_tokens_max ?? 0));
const hold = (ctx, m, body, extraIn = 0, out) => ctx.hold?.(callMax(m.price, body, extraIn + images(body) * imageTokens(m), out), m) ?? null;
// an image goes only to a lane whose model can see it (vision in models.json): never silently sent to a text-only model
export const forImages = models => models.map(m => ({ ...m, providers: m.providers.filter(p => p.vision) })).filter(m => m.providers.length);
export const MAX_TOOLS = 128; // Groq and OpenAI both refuse more

// Which lanes can take a prompt of est tokens (images are added per model) next to the output asked for. The count is an
// estimate, so a lane is ruled out only when it is over by more than the count can be wrong; closer calls are the
// provider's to refuse. Returns the models with the lanes that fit, and the roomiest lane that did not, for the error.
const SLACK = exact ? 1.05 : 1.25;
const num = n => Math.round(n).toLocaleString('en-US');
export function forSize(models, est, body) {
  let miss = null;
  const out = models.map(m => {
    const need = Math.round(est * factor(m.id)) + images(body) * imageTokens(m);
    const asked = Math.min(body.max_completion_tokens ?? body.max_tokens ?? 0, limitsOf(m).max_output);
    return { ...m, providers: m.providers.map(p => p.tpm ? { ...p, need, out: Math.max(500, p.tpm - need) } : p).filter(p => {
      const room = Math.min(p.tpm ?? Infinity, p.context - asked);
      if (need / SLACK <= room) return true;
      if (!miss || room > miss.room) miss = { room, need, asked, limit: room === p.tpm ? p.tpm : p.context, tpm: room === p.tpm };
      return false;
    }) };
  }).filter(m => m.providers.length);
  return { models: out, miss };
}
// A hold outlives the slowest possible request: every call, 3 tries each, at the first-output limit.
export const holdTtlMs = () => (POLICY.max_rungs + 2) * 3 * firstOutputMs() + 60_000;
export const BUDGET_MAX_TOKENS = 4096;

// Tool trail for the ledger: tools offered, calls the model asked for in this answer, and the results the client sent
// back in this request (only the trailing tool messages: earlier ones were ledgered on the turn they arrived).
function toolTrail(body, resp) {
  const names = new Map(body.messages.flatMap(m => (m.tool_calls ?? []).map(t => [t.id, t.function?.name])));
  const results = [];
  for (let i = body.messages.length - 1; i >= 0 && body.messages[i].role === 'tool'; i--)
    results.unshift({ id: body.messages[i].tool_call_id, name: names.get(body.messages[i].tool_call_id) ?? null });
  const offered = (body.tools ?? []).map(t => t.function?.name);
  const called = (resp?.choices?.[0]?.message?.tool_calls ?? []).map(t => ({ id: t.id, name: t.function?.name }));
  return offered.length || results.length ? JSON.stringify({ offered, called, results }) : null;
}

export const EFFORT = { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };

// Canonical entry point (OpenAI chat body in, chat.completion out). The Anthropic endpoint reuses it.
// ctx: {team, keyId, tags, dataVersion, rand, task, modelHeader, compress, correlationId, gateStrict, baseline}
// Returns {status, body, headers, kif}; body carries kif and usage.cost on success.
// Single flight: concurrent identical cacheable requests (same cache key and question) wait for the first one's answer,
// then read it from the cache. One upstream call, one priced row, the rest are cache hits: nobody is billed twice.
// shortcut: in-process only; several gateway instances behind a balancer each make their own first call.
const inflight = new Map();
export async function handleChat(body, ctx = {}) {
  // switched off: src/split.js is not loaded. Refused by name, so that KIF_UNKNOWN_MODEL=auto cannot turn it into a normal answer.
  if ([ctx.modelHeader, body?.model].some(m => typeof m === 'string' && bareModel(m) === 'split'))
    return err(400, `splitting one task over several models is not available: send it to ${MODEL_PREFIX}auto or to a model from GET /v1/models`, 'split_unavailable', { param: 'model' });
  const sf = {}, live = ctx.live ?? ctx.sink; // live: a checked stream, see live.js; sink: a raw one
  live?.start();
  try {
    const r = await chat(body, ctx, sf);
    if (!live?.opened || r.streamed) return r;
    // a keep-alive already sent the headers, so the outcome travels in the stream
    if (r.status === 200) sendWhole(live, r.body);
    else live.fail(r.body.error.message, r.kif, r.body.error.code);
    return { ...r, streamed: true };
  } catch (e) {
    if (live?.opened) live.fail('internal error', live.kif);
    throw e;
  } finally { live?.stop(); sf.release?.(); }
}

async function chat(body, ctx, sf) {
  // step: tells whoever watches this request (x-kif-steps) what is happening, at the moment it starts
  let said = '', tell = null;
  const step = !ctx.step ? () => {} : (name, data) => { clearTimeout(tell); tell = null; said = ''; ctx.step(name, data); };
  const timer = { ms: 0, ...(ctx.step && { step, heard: piece => { // our own count of what has arrived: the provider's comes only with its last chunk
    said += piece;
    tell ??= setTimeout(() => { tell = null; ctx.step('tokens', { tokens: countText(said) }); }, 200);
  } }) };
  const t0 = Date.now(), cfg = config(), rand = ctx.rand ?? Math.random;
  const cid = ctx.correlationId ?? randomUUID();
  const requested = canonModel(body?.model ?? MODEL_PREFIX + 'auto');
  if (typeof requested !== 'string') return err(400, '"model" must be a string', 'invalid_request', { param: 'model' });
  const kif = { gateway: NAME, requested_model: requested, correlation_id: cid, ...(ctx.sources?.length && { sources: ctx.sources }),
    ...(ctx.withdrawn?.length && { withdrawn: ctx.withdrawn }) };
  if (ctx.live ?? ctx.sink) (ctx.live ?? ctx.sink).kif = kif;
  const fail = (status, message, code, extra) => err(status, message, code, { kif, ...extra });
  // several things can need saying about one reply: they share the one warning header
  const warn = text => { kif.warning = kif.warning ? `${kif.warning}; ${text}` : text; };
  if (!Array.isArray(body?.messages) || !body.messages.length) return fail(400, '"messages" must be a non-empty array', 'invalid_request', { param: 'messages' });
  const effort = body.reasoning_effort == null ? undefined : EFFORT[body.reasoning_effort];
  if (body.reasoning_effort != null && !effort) return fail(400, `reasoning_effort must be one of ${Object.keys(EFFORT).join(', ')}`, 'invalid_request', { param: 'reasoning_effort' });
  const t = body.temperature;
  if (t != null && !(typeof t === 'number' && t >= 0 && t <= 2)) return fail(400, 'temperature must be a number from 0 to 2', 'invalid_request', { param: 'temperature' });
  const f = features(body);
  const d = decide({ model: requested, header: ctx.modelHeader, task: ctx.task, type: f.type, team: ctx.team });
  if (d.unknown) return fail(404, `unknown model "${d.unknown}": GET /v1/models lists the ids this gateway serves`, 'model_not_found', { param: 'model', type: 'invalid_request_error' });
  const stops = [].concat(body.stop ?? []);
  if (stops.some(s => typeof s !== 'string' || !s)) return fail(400, 'stop must be a non-empty string or a list of them', 'invalid_request', { param: 'stop' });
  if (body.tests && process.env.KIF_RUN_TESTS !== '1') return fail(400, '"tests" runs code on this server, so it is off until KIF_RUN_TESTS=1 is set', 'unsupported_parameter', { param: 'tests' });
  if (body.tests && ctx.sink) return fail(400, '"tests" needs the quality gate on', 'invalid_request', { param: 'tests' });
  for (const n of ctx.notes ?? []) warn(n);
  if (ctx.dropped?.length) kif.dropped_tools = ctx.dropped;
  if (body.tools?.length > MAX_TOOLS && !(wanted(ctx) && !ctx.sink)) return fail(400, `this request has ${body.tools.length} tools and the providers take at most ${MAX_TOOLS}: send fewer`, 'too_many_tools', { param: 'tools' });
  let live = available(undefined, undefined, keysFor(ctx.team), ctx.team).filter(m => !m.named_only || m.id === d.pick); // named_only: never Auto's choice, nor a fallback
  // a lane whose provider may use what it is sent to improve its products is not there for a key that stores nothing
  const wide = live.find(m => m.id === d.pick);
  if (ctx.noStore) live = live.map(m => ({ ...m, providers: m.providers.filter(p => !p.trains) })).filter(m => m.providers.length);
  if (wide && !live.some(m => m.id === d.pick)) return fail(403, `this key stores nothing (no-store), and ${wide.providers[0].name} may use what it is sent on a free key to improve its products: name another model, or set KIF_GEMINI_PAID=1 once the key belongs to a paid project`, 'permission_denied');
  if (body.tools?.length && wide?.providers.every(p => p.no_tools)) return fail(400, `${MODEL_PREFIX}${d.pick} takes no tools here: its provider offers them only on another endpoint. Name another model`, 'invalid_request', { param: 'tools' });
  let models = images(body) ? forImages(live) : live;
  if (live.length && !models.length) return fail(400, 'this request has an image and no model that reads images is live: set GROQ_API_KEY (its qwen3.8-27b lane reads images) or pull gemma3:4b in a local Ollama', 'invalid_request');
  if (!models.length && offline()) return fail(503, 'offline mode (KIF_OFFLINE=1) allows only a local provider, and none is running: start Ollama with a model pulled, or set OLLAMA_URL', 'no_provider');
  if (!models.length) return fail(503, 'no upstream provider configured (set GROQ_API_KEY, OPENROUTER_API_KEY or OLLAMA_URL, or leave the keyless tier on)', 'no_provider');
  // The minimum tier: the highest of the server's (KIF_MIN_TIER), the key's and the request's. Models below it are not
  // there at all for this request, so nothing later (task policy, a long prompt, a fallback) can go under it. A model
  // named by the caller is what they asked for, so it is left alone.
  const floor = d.pick !== 'auto' && d.rule.startsWith('override:') ? 0 : Math.max(Number(process.env.KIF_MIN_TIER) || 0, ctx.minTier ?? 0);
  models = models.filter(m => m.tier >= floor);
  if (!models.length) return fail(503, `no live model of tier ${floor} or above, and the minimum tier allows no lower one`, 'min_tier_unavailable');
  let est = null; // the prompt's tokens, counted once the cache has missed

  const baseId = [ctx.baseline, requested].find(b => cfg.baselines[b]) ?? cfg.default_baseline;
  const baseline = cfg.baselines[baseId];
  const task = ctx.task ?? (requested.startsWith(MODEL_PREFIX + 'task:') ? requested.slice(MODEL_PREFIX.length + 5) : f.type);
  const tags = { task, ...ctx.tags };
  const mbody = { ...body, reasoning_effort: effort, stop: undefined, tests: undefined }; // stops are matched here, see stops.js
  // The answer ends before the first stop sequence in its text, and choices[0].stop_reason names it.
  // shortcut: a checked answer is fetched whole, so the tokens after the stop are paid for; stream it from the provider and drop the connection when that cost matters
  const cutAtStop = resp => {
    const ch = resp.choices?.[0], m = stops.length && typeof ch?.message?.content === 'string' ? matcher(stops) : null;
    if (!m) return;
    const kept = m.push(ch.message.content);
    if (!m.hit) return;
    ch.message.content = kept;
    delete ch.message.tool_calls; // they would have come after the stop
    Object.assign(ch, { finish_reason: 'stop', stop_reason: m.hit });
  };
  if (effort) kif.reasoning_effort = effort;
  kif.routing_mode = d.pick === 'auto' ? 'auto' : 'pinned';
  kif.baseline_model_id = baseId;

  // each rung is sent at most the output its model can give, instead of being refused by the provider
  const forModel = m => {
    const cap = limitsOf(m).max_output, b = { ...mbody };
    delete kif.max_tokens_lowered;
    for (const k of ['max_tokens', 'max_completion_tokens']) if (b[k] > cap) { kif.max_tokens_lowered = { from: b[k], to: cap }; b[k] = cap; }
    // min_output: a model that thinks first says nothing at all on a small limit
    for (const k of ['max_tokens', 'max_completion_tokens']) if (b[k] < m.min_output) { warn(`${m.id} thinks before it answers, so it was given ${m.min_output} tokens instead of ${b[k]}`); b[k] = m.min_output; }
    const gone = m.providers[0].drop?.filter(k => b[k] != null) ?? [];
    if (gone.length) warn(`${m.id} does not take ${gone.join(' or ')}, so it was left out`);
    return b;
  };
  // said once the serving model is known
  const named = m => { if (d.substituted) { kif.model_substituted = { from: d.substituted, to: m }; warn(`"${d.substituted}" is not served here: ${m} answered`); } };

  const attempts = [];
  const finish = (r, resp) => {
    const atts = attempts.map(a => ({ model: a.model, ...(a.lane && { lane: a.lane }), tokens_in: a.tin, tokens_out: a.tout, ...(a.cached && { tokens_cached: a.cached }), usd: r8(cost(a.price, a.tin, a.tout, a)), ...(a.error && { error: a.error }) }));
    (ctx.collect ?? record)({ team: teamId(ctx.team), key_id: ctx.keyId ?? null, person_id: ctx.personId ?? null, tags: JSON.stringify(tags), requested_model: requested,
      baseline_model: baseId, features: JSON.stringify(f), latency_ms: Date.now() - t0, upstream_ms: timer.ms,
      correlation_id: cid, attempts: JSON.stringify(atts), sources: ctx.sources?.length ? JSON.stringify(ctx.sources) : null,
      session_id: sessionId(body, ctx), endpoint: ctx.door ?? null, tool_trail: toolTrail(body, resp),
      tokens_est: attempts.length === 1 && !attempts[0].guess && !images(body) ? est : null, ...r }); // one metered call only, so it compares with tokens_in
    const mine = Object.entries(tags).filter(([k]) => ['pr', 'ticket', 'feature', 'task'].includes(k)).map(([k, v]) => `${k}=${v}`);
    kif.cost_by_tag = Object.fromEntries(costByTag(db, { team: teamId(ctx.team), tags: mine })
      .map(({ tag, ...x }) => [tag, x]));
  };
  // x-kif-document: the answer is also made into a file (ctx.attach, from the server). An answer is never lost over it.
  const attach = text => {
    if (!ctx.attach) return;
    try { kif.document = ctx.attach(text ?? ''); } catch (e) { if (!e.status) console.error(`document ${cid}: ${e.stack}`); warn(`no document was made: ${e.status ? e.message : 'internal error'}`); }
  };
  // cost is on every path: the success body, the error headers, and the ledger row
  const priced = (status, args) => {
    const e = fail(status, ...args);
    e.headers['x-kif-cost-usd'] = (kif.cost_usd ?? 0).toFixed(8);
    return e;
  };

  // the provider's own param and type, when it named them (short words only, see upstreamError)
  const about = e => ({ ...(e.param && { param: e.param }), ...(e.type && e.status === 400 && { type: e.type }) });
  const refused = (e, msg, extra) => e.code === 'tool_use_failed' ? priced(422, [`no model made the tool call that was asked for: ${msg}`, 'tool_not_called', { param: 'tool_choice', ...extra }])
    : fallbackWhy(e) === 'too_long' ? priced(400, [`this request is too long for every model that could answer it: ${msg}`, 'context_too_long', { param: 'messages', ...extra }]) : null;

  // 0. compress by selection (passages kept byte-identical or dropped, never rewritten), only when asked for, never on
  // agent or tool calls, and never when freshness is unproven. The cache below still fingerprints the original messages.
  let comp = null;
  if (ctx.compress || process.env.KIF_COMPRESS === '1') {
    const skip = body.tools?.length || body.messages.some(m => m.role === 'tool' || m.tool_calls) ? 'agent or tool call'
      : !ctx.dataVersion ? 'freshness not proven (no x-kif-data-version)' : null;
    if (skip) f.compress = { skipped: skip };
    else {
      const c = compressMessages({ messages: body.messages, task: textOf(body.messages.findLast(m => m.role === 'user')?.content) });
      mbody.messages = c.messages;
      f.compress = c.stats; // estimates, see tokens.js
      if (c.stats.after_tokens < c.stats.before_tokens) comp = { dropped: c.stats.before_tokens - c.stats.after_tokens };
    }
  }

  // 1. cache: answers without a model call
  // offline: no cache read or write, so no prompt or answer is stored
  const ck = !ctx.sink && !offline() && cacheable(body, ctx) ? fileUnder(body, ctx, floor) : null;
  if (ck) step('cache');
  let hit = ck && await lookup(ck, lastUser(body));
  for (const k = ck && ck + '\0' + lastUser(body); ck && !hit;) {
    const leader = inflight.get(k);
    if (!leader) { // this request goes to the model; followers wait on it, whatever its outcome
      let done; inflight.set(k, new Promise(r => { done = r; }));
      sf.release = () => { inflight.delete(k); done(); };
      break;
    }
    step('same');
    await leader;
    hit = await lookup(ck, lastUser(body)); // the leader's answer, if it passed its gate; else try to lead
  }
  if (hit) {
    const s = settle({ attempts: [], final: usage(hit.response), baseline, correct: hit.correct, cacheHit: true });
    named(hit.response.model);
    Object.assign(kif, { served_by: { model: hit.response.model, lane: 'cache' }, fallback: { used: false },
      rule: `cache hit (${hit.kind}${hit.kind === 'semantic' ? ' ' + hit.score : ''})`,
      cache: { hit: true, kind: hit.kind, score: hit.score ?? 1 }, gate: { passed: true, correct_checked: !!hit.correct, escalations: 0 },
      cost_usd: 0, baseline_usd: s.baseline, saved_usd: s.saved });
    finish({ tier_path: '[]', served_model: hit.response.model, gates: '{}', tokens_in: 0, tokens_out: 0,
      actual_usd: 0, baseline_usd: s.baseline, saved_usd: s.saved, cache_hit: 1, form_ok: 1, correct_checked: +!!hit.correct, escalations: 0, gate_failed: 0,
      route_reason: kif.rule });
    attach(hit.response.choices[0].message.content);
    return { status: 200, kif, headers: {}, body: { ...hit.response, id: 'chatcmpl-kif-' + Date.now(),
      usage: { ...hit.response.usage, cost: 0 }, kif } };
  }
  kif.cache = { hit: false };

  // a long chat of the chat page: the old turns go to the model as one summary, written by the cheapest model that can read them
  if (ctx.summary && !ctx.noStore) {
    const r = await summarise({ messages: mbody.messages, saved: getSummary(ctx.team, ctx.summary), ask: async messages => {
      const b = { messages, max_tokens: 2000, temperature: 0, reasoning_effort: 'low' };
      const m = forSize([...models].sort((x, y) => x.tier - y.tier), countBody(b), b).models[0];
      if (!m) throw new Error('no live model can read all of it');
      b.max_tokens = Math.max(b.max_tokens, m.min_output ?? 0);
      const no = hold(ctx, m, b);
      if (no) throw new Error(no);
      step('summary', { model: m.id });
      const resp = await callModel(m, b, timer);
      attempts.push(att(m, resp));
      if (resp.choices?.[0]?.finish_reason === 'length') throw new Error('it was cut off');
      return resp.choices?.[0]?.message?.content;
    } });
    mbody.messages = r.messages;
    if (r.summary) keepSummary(ctx.team, ctx.summary, r.summary);
    if (r.why !== 'short') kif.summary = r.stats ?? { used: false, reason: r.why };
  }

  // tool search, only when asked for; a raw stream goes straight to the client, so it cannot be searched in between
  const search = body.tools && !ctx.sink && wanted(ctx) ? toolSearch(body, ctx.team) : null;
  if (search) mbody.tools = search.tools();
  if (wanted(ctx) && ctx.sink) warn('tool search needs the quality gate on: all tools were sent');

  // 2. leave out the lanes this prompt cannot fit in; if none is left, say so without calling anyone
  est = countBody(mbody);
  const all = models, { miss, ...fit } = forSize(all, est, mbody);
  if (!fit.models.length) return priced(400, [miss.tpm
    ? `this free lane accepts ${num(miss.limit)} tokens a minute and this request needs about ${num(miss.need)}: send less (fewer tools, a shorter conversation), or use a paid plan and set KIF_GROQ_TPM to its limit`
    : `this request is about ${num(miss.need)} tokens${miss.asked ? ` plus ${num(miss.asked)} of output` : ''}, and the longest a live model takes is ${num(miss.limit)}`,
  'context_too_long', { param: 'messages', needed_tokens: miss.need + miss.asked, limit_tokens: miss.limit }]);
  models = fit.models;
  const tooLong = all.filter(m => !models.some(x => x.id === m.id)).map(m => m.id);
  const byTier = [...models].sort((a, b) => a.tier - b.tier); // stable: models.json order wins within a tier

  // 3. first rung: override > task policy > router
  const tiers = [...new Set(byTier.map(m => m.tier))];
  const fallback = { used: false };
  let reason = d.rule + (floor ? `; minimum tier ${floor}` : ''), first, then = [];
  const kind = kindOf(f), wrong = chanceWrong(body, f), up = f.care.length ? f.care.join(', ') : wrong > HARD_FROM ? `the smallest model is wrong here ${Math.round(100 * wrong)}% of the time` : effort === 'high' ? 'high effort' : null;
  const good = rank(kind, models).filter(m => m.tier > 0 || !up);
  const byName = d.rule.startsWith('override:'); // the caller named the model, so nothing is judged
  if (!byName) step('judge');
  const byScore = good.length && (d.pick === 'auto' || (d.inferred && POLICY.prefer_measured));
  if (d.pick !== 'auto' && !byScore) {
    first = models.find(m => m.id === d.pick);
    if (tooLong.includes(d.pick)) {
      first = byTier.find(m => m.tier >= all.find(x => x.id === d.pick).tier) ?? byTier.at(-1);
      reason += `; ${d.pick} cannot take about ${num(est)} tokens, starting at ${first.id}`;
      Object.assign(fallback, { used: true, from: d.pick, reason: 'too_long' });
    }
    if (!first && live.find(m => m.id === d.pick)?.tier < floor) first = byTier[0]; // the task's own model is below the minimum
    if (!first && images(body) && live.some(m => m.id === d.pick)) {
      if (ctx.gateStrict) return fail(400, `${MODEL_PREFIX}${d.pick} cannot take images; pick a vision model or ${MODEL_PREFIX}auto`, 'invalid_request', { param: 'model' });
      first = byTier[0];
      reason += `; ${d.pick} cannot read images, starting at ${first.id}`;
      Object.assign(fallback, { used: true, from: d.pick, reason: 'needs_vision' });
    }
    if (!first) {
      const known = cfg.models.find(m => m.id === d.pick);
      first = byTier.find(m => m.tier >= (known?.tier ?? 0)) ?? byTier.at(-1);
      reason += `; ${d.pick} has no configured provider, starting at ${first.id}`;
      Object.assign(fallback, { used: true, from: d.pick, reason: 'no_provider' });
    }
  } else {
    if (tooLong.length) reason += `; about ${num(est)} tokens is too long for ${tooLong.join(', ')}`;

    const sc = score(f);
    let want;
    if (byScore) {
      first = good[0];
      then = good.slice(1).sort((a, b) => rateOf(kind, b) - rateOf(kind, a));
      reason += `; ${kind}: ${first.id} was right on ${Math.round(100 * rateOf(kind, first))}% of our graded tasks, at the lowest price per right answer${up ? ` above tier 0 (${up})` : ''}`;
    }
    else if (wrong !== null) { want = up ? 1 : tiers[0]; reason += up ? `; ${up}, starting at tier 1` : `; the smallest model is likely right (${Math.round(100 * (1 - wrong))}%)`; }
    else if (sc < LOW) { want = tiers[0]; reason += `; score ${sc} < ${LOW}`; }
    else if (sc > HIGH) { want = 2; reason += `; score ${sc} > ${HIGH}`; }
    else if (tiers.length === 1) { want = tiers[0]; reason += `; score ${sc} ambiguous, one tier available, classifier skipped`; }
    else {
      const m0 = byTier[0], no = hold(ctx, m0, body, 128, 3);
      if (no) { want = 1; reason += `; score ${sc} ambiguous, classifier skipped (budget), tier 1 because it is unclear`; }
      else try {
        step('classify', { model: m0.id });
        const a = await askTier(body, m0, timer);
        attempts.push(att(m0, a.resp));
        want = a.tier; reason += `; score ${sc} ambiguous, classifier said ${a.word}`;
      } catch (e) { want = 1; reason += `; score ${sc} ambiguous, classifier failed (${e.message}), default tier 1`; }
    }
    if (f.care.length && want < 1) { want = 1; reason += `; ${f.care.join(', ')} starts at tier 1`; }
    if (effort === 'high' && want < 1) { want = 1; reason += '; reasoning effort high starts at tier 1'; }
    first ??= byTier.find(m => m.tier >= want && !poor(kind, m)) ?? byTier.find(m => m.tier >= want) ?? byTier.at(-1); // snap to a tier we actually have
  }
  const rungs = POLICY.on_failure === 'next_tier' ? ladder(byTier, first, POLICY.max_rungs, then) : [first];
  step('route', { model: first.id, picked: byName && d.pick === first.id, reason });
  if (ctx.sink) return rawStream(first);

  // Gate off (x-kif-gate: off with stream: true): the routed model's own deltas go to the client as they arrive.
  // No gate, so no escalation, no cache read or write, and no saving claimed (form_ok 0, saved 0). The model's worst
  // case is held first, like any call; if the provider sends no usage, the row is charged that worst case (or a
  // chars/4 estimate when no max_tokens bounds it), so a person's cap stays a hard limit.
  async function rawStream(m) {
    const rule = reason + '; gate off: raw token stream, no gate, no escalation, no cache';
    Object.assign(kif, { fallback, rule, gate: { passed: null, off: true },
      stream: "raw: the model's own deltas, passed through as they arrive; no quality gate ran" });
    // allowed on purpose, and marked so no caller can miss it (header x-kif-warning, and kif.warning in the last chunk)
    if (kif.routing_mode === 'auto') warn(`Auto routing with the gate off: ${m.id} was picked by the router, but no quality gate checked its answer and nothing could escalate`);
    named(m.id);
    const sent = forModel(m);
    const prior = settle({ attempts, final: { tin: 0, tout: 0 }, baseline }).actual; // classifier, if it ran
    const stop = hold(ctx, m, sent);
    if (stop) {
      kif.cost_usd = prior;
      if (attempts.length) finish({ tier_path: '[]', served_model: null, gates: '{}', tokens_in: 0, tokens_out: 0, actual_usd: prior,
        baseline_usd: 0, saved_usd: 0, cache_hit: 0, form_ok: 0, escalations: 0, gate_failed: 0, route_reason: rule + '; budget' });
      return priced(429, [stop, 'quota_exceeded']);
    }
    let opened = false, got = null, e = null, said = '';
    const show = c => { if (ctx.attach) said += c.choices?.[0]?.delta?.content ?? ''; ctx.sink.write(c); };
    const sm = stops.length ? matcher(stops) : null;
    const called = []; // tool calls seen in the deltas, for the ledger's tool trail (ids and names arrive in the first delta of each)
    try {
      got = await streamModel(m, sent, timer, lane => { opened = true; kif.served_by = { model: m.id, ...lane }; ctx.sink.open(kif); },
        c => {
          for (const t of c.choices?.[0]?.delta?.tool_calls ?? []) if (t.id) called.push({ id: t.id, function: { name: t.function?.name } });
          const ch = c.choices?.[0];
          if (sm && ch) {
            const d = ch.delta ?? {}, over = ch.finish_reason || d.tool_calls;
            let content = d.content ? sm.push(d.content) : '';
            if (sm.hit) { show({ ...c, model: m.id, choices: [{ ...ch, delta: { content }, finish_reason: 'stop', stop_reason: sm.hit }] }); return false; }
            if (over) content += sm.end();
            if (d.content || content) c = { ...c, choices: [{ ...ch, delta: { ...d, content } }] };
          }
          show({ ...c, model: m.id });
        });
      const rest = sm?.end();
      if (rest) show({ id: got.id, object: 'chat.completion.chunk', created: got.created, model: m.id, choices: [{ index: 0, delta: { content: rest }, finish_reason: null }] });
    } catch (x) { e = x; }
    const u = got?.usage, n = usage({ usage: u }, m.price), { tin, tout } = n;
    let usd = 0, note = '';
    const guess = () => r8(cost(m.price, Math.ceil(JSON.stringify(sent.messages).length / 4), Math.ceil((got?.chars ?? 0) / 4)));
    if (u) usd = r8(cost(m.price, tin, tout, n));
    else if (got?.cut) { usd = guess(); note = '; ended at a stop sequence, so the provider sent no usage: charged a chars/4 estimate'; }
    else if (opened) { // the provider may have billed what it sent; charge the most it could have been
      try { usd = callMax(m.price, sent, images(sent) * imageTokens(m)); note = '; provider sent no usage: charged the held maximum'; }
      catch { usd = guess(); note = '; provider sent no usage: charged a chars/4 estimate'; }
    }
    const total = r8(prior + usd), base = r8(cost(baseline, tin, tout, n));
    attempts.push({ model: m.id, price: m.price, lane: kif.served_by?.lane, ...n });
    Object.assign(kif, { cost_usd: total, baseline_usd: base, saved_usd: 0 });
    finish({ tier_path: JSON.stringify([{ tier: m.tier, model: m.id, ok: !e, reason: e ? 'upstream: ' + e.message : 'gate off' }]),
      served_model: opened ? m.id : null, gates: JSON.stringify({ gate: 'off' }),
      tokens_in: attempts.reduce((n, a) => n + a.tin, 0), tokens_out: attempts.reduce((n, a) => n + a.tout, 0),
      actual_usd: total, baseline_usd: base, saved_usd: 0, cache_hit: 0, form_ok: 0, escalations: 0, gate_failed: 0,
      route_reason: rule + note + (e ? `; stopped: ${e.message}` : '') }, { choices: [{ message: { tool_calls: called } }] });
    if (e && !opened) {
      const msg = 'upstream: ' + e.message, extra = e.retryAfter ? { headers: { 'retry-after': e.retryAfter } } : {};
      const known = refused(e, msg, extra);
      if (known) return known;
      if (e.status === 429) return priced(429, [msg, 'rate_limited', extra]);
      if (e.name === 'TimeoutError') return priced(504, [msg, e.code]);
      if (e.status >= 400 && e.status < 500) return priced(400, [msg, 'invalid_request', about(e)]);
      return priced(502, ['upstream failed before streaming: ' + msg, 'upstream_unavailable']);
    }
    if (!e) attach(said);
    if (e) ctx.sink.fail(`upstream stopped mid-stream: ${e.message}`, kif, e.name === 'TimeoutError' ? e.code : undefined);
    else ctx.sink.close({ id: got.id, object: 'chat.completion.chunk', created: got.created, model: m.id, choices: [],
      usage: { prompt_tokens: tin, completion_tokens: tout, total_tokens: tin + tout, cost: total }, kif });
    return { status: 200, streamed: true, kif, headers: {} };
  }

  // What a streamed call used when the provider sent no usage: our own count of the prompt and of what it said.
  // For the person's budget, a call we did not end ourselves counts as the most it could have been.
  const unmetered = (m, sent, said, ours) => {
    const u = { prompt_tokens: Math.round(est * factor(m.id)) + images(sent) * imageTokens(m), completion_tokens: countText(said) };
    kif.cost_estimated = true;
    const worst = ctx.hold && !ours;
    attempts.push({ model: m.id, price: m.price, guess: true, tin: worst ? maxIn(sent, images(sent) * imageTokens(m)) : u.prompt_tokens,
      tout: worst ? sent.max_completion_tokens ?? sent.max_tokens : u.completion_tokens });
    return u;
  };

  // 4. try, gate, climb: a failed gate or a 429/5xx/timeout moves to the next rung. On a checked stream the climb ends at
  // the first released byte (live.js has the rule). JSON is held whole, so it is fetched whole.
  // shortcut: with tool search on the answer is held whole too, because text could come before a search; stream it when someone needs both
  const liveSink = f.type === 'json' || search || body.tests ? null : ctx.live;
  // someone watches a whole answer: it is streamed from the provider so that its tokens can be counted, and still held to its end
  const watched = ctx.step && !liveSink && !(f.type === 'json' || search || body.tests);
  if (search) {
    reason += `; tool search: ${search.count} of ${search.of} tools sent`;
    kif.tool_search = { sent: search.count, of: search.of, searched: search.searched };
  }
  const path = [], failures = [];
  let released = false, broken = null; // released: a byte of the answer is out; broken: the model whose stream then died
  let final = null, stopErr = null, budgetStop = null;
  const rungAtts = []; // the answers the ladder paid for, in order (classifier and judge excluded)
  for (const [i, m] of rungs.entries()) {
    // each rung holds its own worst case before it runs: an escalation the budget cannot cover does not happen
    const sent = forModel(m), lowered = kif.max_tokens_lowered;
    budgetStop = hold(ctx, m, sent);
    const once = async b => liveSink ? liveAttempt({ m, sent: b, timer, stops, check: text => opening(body, text, f), write: liveSink.write,
      onRelease: lane => { released = true; named(m.id); Object.assign(kif, { served_by: { model: m.id, ...lane }, fallback, rule: reason, stream: LIVE }); } })
      : watched ? liveAttempt({ m, sent: b, timer, stops, hold: true }) : { resp: await callModel(m, b, timer) };
    const call = b => search ? search.run(once, b, (resp, next) => { // a round that only searched is paid for like any other
      attempts.push(att(m, resp));
      const no = hold(ctx, m, next);
      if (no) throw Object.assign(new Error(no), { status: 429 });
    }) : once(b);
    if (budgetStop) { if (i) reason += `; escalation to ${m.id} stopped: ${budgetStop}`; break; }
    let got;
    // a declined tool call costs an unknown amount (the provider sends no usage with it): kept in the trail at 0 tokens
    const declined = e => {
      if (e.code === 'tool_use_failed') attempts.push({ model: m.id, price: m.price, tin: 0, tout: 0, error: e.code });
      path.push({ tier: m.tier, model: m.id, ok: false, reason: 'upstream: ' + e.message });
    };
    try {
      got = await call(sent).catch(e => {
        const nudged = { ...sent, messages: [...sent.messages, { role: 'user', content: 'Call one of the tools you were given now, with arguments that match its parameters.' }] };
        if (e.code !== 'tool_use_failed' || e.released || hold(ctx, m, nudged)) throw e;
        declined(e);
        reason += `; ${m.id} did not call a tool, asked once more`;
        return call(nudged);
      });
    }
    catch (e) {
      const why = fallbackWhy(e) ?? 'client_error';
      declined(e);
      failures.push({ model: m.id, reason: why, ...(e.status && { status: e.status }) });
      stopErr = e;
      step('failed', { model: m.id, reason: e.message });
      if (e.partial) unmetered(m, sent, e.partial);
      if (e.released) { broken = m; final = null; break; }
      if (why === 'client_error') break;
      if (rungs[i + 1]) {
        reason += `; fallback:${why} ${m.id}->${rungs[i + 1].id}`;
        if (!fallback.used) Object.assign(fallback, { used: true, from: m.id, reason: why });
      }
      continue;
    }

    const { resp } = got;
    if (resp.usage) attempts.push(att(m, resp));
    else if (got.said != null) { resp.usage = unmetered(m, sent, got.said, got.cut); reason += `; ${got.cut ? 'ended at a stop sequence, so' : 'the'} provider sent no usage: the cost is an estimate`; }
    else attempts.push(att(m, resp));
    rungAtts.push(attempts.at(-1));
    if (!liveSink) cutAtStop(resp);
    step('check', { model: m.id });
    const g = await runGate(body, resp, f);
    if (!g.ok) step('failed', { model: m.id, reason: g.reason, checked: true });
    path.push({ tier: m.tier, model: m.id, ok: g.ok, reason: g.reason, lane: resp.lane?.lane, tried: resp.lane?.tried });
    if (!g.ok) failures.push({ model: m.id, reason: 'gate_failed', detail: g.reason });
    final = { m, resp, g, lowered };
    if (released) sendRest(liveSink, { ...resp, model: m.id });
    if (g.ok || released) break;
  }
  const escalations = Math.max(0, new Set(path.map(p => p.model)).size - 1);
  if (escalations) reason += `; escalated ${path.map(p => `${p.model} (${p.ok ? 'pass' : p.reason})`).join(' -> ')}`;
  Object.assign(kif, { fallback, rule: reason });

  if (!final && budgetStop && !path.length) {
    kif.cost_usd = settle({ attempts, final: { tin: 0, tout: 0 }, baseline }).actual;
    if (attempts.length) finish({ tier_path: '[]', served_model: null, gates: '{}', tokens_in: 0, tokens_out: 0, actual_usd: kif.cost_usd,
      baseline_usd: 0, saved_usd: 0, cache_hit: 0, form_ok: 0, escalations: 0, gate_failed: 0, route_reason: reason + '; budget' });
    return priced(429, [budgetStop, 'quota_exceeded']);
  }
  if (!final) {
    reason = kif.rule = reason + (broken ? `; stopped mid-stream: ${stopErr.message}` : '; all upstream calls failed');
    kif.cost_usd = settle({ attempts, final: { tin: 0, tout: 0 }, baseline }).actual;
    finish({ tier_path: JSON.stringify(path), served_model: broken?.id ?? null, gates: '{}',
      tokens_in: broken ? attempts.reduce((n, a) => n + a.tin, 0) : 0, tokens_out: broken ? attempts.reduce((n, a) => n + a.tout, 0) : 0,
      actual_usd: kif.cost_usd, baseline_usd: 0, saved_usd: 0, cache_hit: 0, form_ok: 0, escalations, gate_failed: 0, route_reason: reason });
    if (broken) {
      Object.assign(kif, { gate: { passed: false, reason: 'the stream broke' }, saved_usd: 0, failures });
      const message = `upstream stopped mid-stream: ${stopErr.message}`, code = stopErr.name === 'TimeoutError' ? stopErr.code : 'upstream_unavailable';
      liveSink.fail(message, kif, code);
      return { ...err(502, message, code, { kif }), streamed: true };
    }
    const st = stopErr?.status, ra = stopErr?.retryAfter, msg = path.at(-1).reason;
    const extra = { failures, ...(ra && { headers: { 'retry-after': ra } }) };
    const known = stopErr && refused(stopErr, msg, extra);
    if (known) return known;
    if (stopErr?.code === 'json_validate_failed') return priced(422, [`no rung produced valid JSON: ${msg}`, 'gate_failed', extra]);
    if (st === 429) return priced(429, [msg, 'rate_limited', extra]);
    if (st === 402) return priced(402, [msg + KEYLESS_402, 'rate_limited', extra]);
    // upstream 404 = the model id in models.json is wrong for this provider account: the gateway's config, never the client's request
    if (stopErr?.name === 'TimeoutError') return priced(504, [msg, stopErr.code, extra]);
    if (st === 404) return priced(502, [`upstream has no model "${stopErr.upstreamModel ?? stopErr.model}" for this account (fix its id in models.json): ${msg}`, 'model_not_found', extra]);
    if (st >= 400 && st < 500) return priced(400, [msg, 'invalid_request', { ...about(stopErr), ...extra }]);
    return priced(502, ['all upstream providers failed: ' + msg, 'upstream_unavailable', extra]);
  }

  // 5. sampled (KIF_JUDGE_RATE, default 10%) log-only judge for hard text (cost is counted, verdict never blocks; no self-grading)
  const gates = { gate: final.g.ok ? 'pass' : final.g.reason, ...(final.g.check && { check: final.g.check }) };
  const top = byTier.findLast(m => !m.min_output); // the judge gets 3 tokens: never a model that thinks first
  if (top && final.g.ok && f.type === 'text' && final.m.tier === top.tier && models.length > 1 && rand() < Number(process.env.KIF_JUDGE_RATE ?? 0.1)) {
    if (hold(ctx, top, body, 16_256, 3)) gates.judge = 'skipped: budget';
    else try {
      step('grade', { model: top.id });
      const j = await judge(body, final.resp.choices[0].message.content, top, timer);
      attempts.push(att(top, j.resp));
      gates.judge = j.verdict;
    } catch { gates.judge = 'error'; }
  }

  // 6. ledger: actual = every attempt at list price; baseline = the served answer's tokens at the baseline's price
  const s = settle({ attempts, final: usage(final.resp, final.m.price), baseline, correct: final.g.correct });
  const out = { ...final.resp, model: final.m.id };
  // Compression, measured per request. After: the provider's own prompt token count. Dropped: our count of the
  // passages left out, priced at every rung that ran. Net: that saving less any rung whose gate failed; a final gate
  // failure makes the whole request cost a loss. Never added to saved_usd.
  let compression = null;
  if (comp) {
    const savedEst = r8(rungAtts.reduce((n, a) => n + cost(a.price, comp.dropped, 0), 0));
    const failedRungs = r8(rungAtts.slice(0, -1).reduce((n, a) => n + cost(a.price, a.tin, a.tout, a), 0));
    const net = final.g.ok ? r8(savedEst - failedRungs) : -s.actual, after = usage(final.resp).tin;
    kif.compression = { before_tokens_est: after + comp.dropped, after_tokens: after, dropped_tokens_est: comp.dropped,
      saved_usd_est: savedEst, gate: final.g.ok ? 'pass' : 'fail', escalations, failed_rungs_usd: failedRungs, net_usd: net,
      outcome: net > 0 ? 'saved' : 'loss' };
    compression = JSON.stringify(kif.compression);
  }
  if (!released) named(final.m.id);
  if (final.lowered) kif.max_tokens_lowered = final.lowered; else delete kif.max_tokens_lowered;
  if (ck && final.g.ok) await store(ck, lastUser(body), unsigned(out), ctx.dataVersion ?? null, Date.now(), teamId(ctx.team), final.g.correct, ctx.keyId);
  Object.assign(kif, { served_by: { model: final.m.id, ...final.resp.lane }, gate: { passed: final.g.ok, correct_checked: !!final.g.correct, ...(final.g.check && { check: final.g.check }), escalations,
    ...(!final.g.ok && { reason: final.g.reason, ...(released && { late: true }) }) }, cost_usd: s.actual, baseline_usd: s.baseline, saved_usd: s.saved,
    ...(failures.length && { failures }) });
  finish({ tier_path: JSON.stringify(path), served_model: final.m.id, gates: JSON.stringify(gates),
    tokens_in: attempts.reduce((n, a) => n + a.tin, 0), tokens_out: attempts.reduce((n, a) => n + a.tout, 0),
    actual_usd: s.actual, baseline_usd: s.baseline, saved_usd: s.saved, cache_hit: 0, form_ok: +final.g.ok, correct_checked: +!!final.g.correct,
    escalations, gate_failed: +!final.g.ok, route_reason: reason, compression }, final.resp);
  if (!final.g.ok && ctx.gateStrict) return priced(422, [`no rung passed the quality gate: ${final.g.reason}`, 'gate_failed', { failures }]);
  attach(out.choices[0].message.content);
  const answer = { ...out, usage: { ...out.usage, total_tokens: out.usage.total_tokens ?? out.usage.prompt_tokens + out.usage.completion_tokens, cost: s.actual }, kif };
  if (released) sendTail(liveSink, answer, kif);
  return { status: 200, kif, headers: {}, body: answer, ...(released && { streamed: true }) };
}
