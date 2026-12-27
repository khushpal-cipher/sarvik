import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as anthropic from './upstream-anthropic.js';

const cfg = JSON.parse(readFileSync(new URL('../models.json', import.meta.url)));
export const config = () => cfg;
// a lane that takes images must say how many tokens an image can cost, or a budget hold could not bound it
for (const m of cfg.models) for (const [name, l] of Object.entries(m.lanes)) if (l.vision && !(l.image_tokens_max > 0)) throw new Error(`models.json: ${m.id} on ${name} has vision but no image_tokens_max`);

// Provider order, fixed: a configured key first, then a local Ollama that is actually running, then the keyless
// tier (a free third-party endpoint that can be down or rate limited: the zero-setup fallback, never the foundation).
// KIF_OFFLINE=1 keeps only local providers. FAKE_UPSTREAM_URL is a test hook: one provider serving every model by id.
export const RANK = { key: 0, local: 1, keyless: 2 };
const kind = p => p.key_env ? 'key' : p.url_env ? 'local' : 'keyless';
export const offline = (env = process.env) => env.KIF_OFFLINE === '1';

// Ollama counts as running only when its tag list answered; then only the models it has pulled are offered.
export const local = { ollama: null }; // null = not probed or not running; else a Set of pulled model names
export async function probeOllama(env = process.env) {
  const base = (env.OLLAMA_URL || 'http://localhost:11434/v1').replace(/\/v1\/?$/, '');
  try {
    const r = await fetch(base + '/api/tags', { signal: AbortSignal.timeout(800) });
    local.ollama = r.ok ? new Set((await r.json()).models?.map(m => m.name) ?? []) : null;
  } catch { local.ollama = null; }
  return local.ollama;
}

// A model with teams (a tuned one, see the fine-tuning page of the docs) exists for those organisations only. To anyone else, and
// where no organisation is known, it is not there: not in a list, not by name, not in Auto.
export const forTeam = (m, team) => !m.teams || m.teams.includes(team);

// own: an organisation's own provider keys by provider (secrets.js), used in place of the server's; null = off for them.
export function available(env = process.env, ollama = local.ollama, own = {}, team) {
  const off = offline(env);
  return cfg.models.filter(m => forTeam(m, team)).map(m => {
    const providers = env.FAKE_UPSTREAM_URL
      ? (off && !env.FAKE_UPSTREAM_LOCAL ? [] : [{ name: 'fake', kind: 'local', base_url: env.FAKE_UPSTREAM_URL, model: m.id, ...Object.values(m.lanes)[0], tpm: Number(env.FAKE_UPSTREAM_TPM) || undefined }])
      : Object.entries(cfg.providers).flatMap(([name, p]) => {
          const model = m.upstream[name], k = kind(p), lane = m.lanes?.[name];
          if (!model || (off && k !== 'local')) return [];
          if (k === 'keyless' && env.KIF_KEYLESS === '0') return []; // keyless tier switched off
          // base_env: the address may come from the environment; Cloudflare's holds the account id, so without it that lane is off
          const theirs = name in own, key = theirs ? own[name] : env[p.key_env];
          if (k === 'key') return key && (env[p.base_env] || p.base_url) ? [{ name, kind: k, base_url: env[p.base_env] || p.base_url, key, model, ...lane, format: p.format, max_tokens_as: p.max_tokens_as, drop: p.drop, trains: p.trains_on_data && (theirs || env.KIF_GEMINI_PAID !== '1') || undefined, timeout_ms: p.timeout_ms, tpm: !theirs && Number(env[p.tpm_env]) || lane?.tpm }] : [];
          if (k === 'local') return env[p.url_env] || ollama?.has(model) ? [{ name, kind: k, base_url: env[p.url_env] || p.base_url, model, ...lane }] : [];
          return [{ name, kind: k, base_url: p.base_url, model, ...lane }];
        }).sort((a, b) => RANK[a.kind] - RANK[b.kind]);
    return { ...m, ...(m.teams && { named_only: true }), providers };
  }).filter(m => m.providers.length)
    .sort((a, b) => RANK[a.providers[0].kind] - RANK[b.providers[0].kind]); // stable; the router then sorts by tier
}

// What a model takes, in tokens: the smallest of its live lanes, because a call may fall from one lane to the next.
// For a model that is not live, the smallest of all its lanes.
export function limitsOf(m) {
  const lanes = m.providers?.length ? m.providers : Object.values(m.lanes);
  return { context: Math.min(...lanes.map(l => l.context)), max_output: Math.min(...lanes.map(l => l.max_output)) };
}

// Two limits: how long until a model says anything (reasoning counts), and how long it may go quiet after that.
// A call that is not streamed has no first output to see, so the first limit is its total.
// 300 s is also where Node's fetch gives up by itself, so a longer setting would have no effect.
export const firstOutputMs = () => Math.min(Number(process.env.KIF_FIRST_OUTPUT_TIMEOUT_MS) || 300_000, 300_000);
const firstMs = (p, limit) => Math.min(limit, p.timeout_ms ?? Infinity); // timeout_ms: a best-effort provider gets less time, then the next one answers
export const stallMs = () => Math.min(Number(process.env.KIF_STALL_TIMEOUT_MS) || 60_000, 300_000);
const timedOut = (code, ms, whole) => Object.assign(new Error(code === 'stall_timeout' ? `the model went quiet for ${ms / 1000} s` : `no ${whole ? 'whole answer' : 'output'} within ${ms / 1000} s`), { name: 'TimeoutError', code });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const delay = (res, i) => {
  const ra = Number(res?.headers.get('retry-after'));
  return ra > 0 ? Math.min(ra, 10) * 1000 : Number(process.env.KIF_BACKOFF_MS ?? 500) * 2 ** i;
};

// A provider's refusal as our own error. Its text can quote the prompt or the model's answer (Groq sends
// failed_generation), so nothing of it is copied: only short machine words (code, param, type) and, for the cases
// recorded from real providers, the numbers in it put into a fixed sentence.
const word = v => typeof v === 'string' && /^[\w.[\]-]{1,64}$/.test(v) ? v : undefined;
const count = n => Number(n).toLocaleString('en-US');
export const upstreamError = async (res, p, model) => refusal((await res.json().catch(() => null))?.error ?? {}, res, p, model);
function refusal(e, res, p, model) {
  const text = typeof e.message === 'string' ? e.message : '';
  let code = word(e.code), param = word(e.param), say = '', m;
  if (code === 'tool_use_failed') say = 'the model did not make a valid tool call';
  else if ((m = /\b(max_(?:completion_)?tokens)\b`? must be less than or equal to `?(\d+)/.exec(text))) { param = m[1]; say = `${param} can be at most ${count(m[2])} for this model`; }
  else if ((m = /'n' ?: number must be at most (\d+)/.exec(text))) { param = 'n'; say = `n can be at most ${m[1]}`; }
  else if (code === 'context_length_exceeded' || /reduce the length of the messages|maximum context length|prompt is too long/i.test(text)) { code = 'context_length_exceeded'; param = 'messages'; say = 'the request is longer than this model can read'; }
  else if (res.status === 413) {
    code = 'request_too_large'; param = 'messages';
    m = /Limit (\d+), Requested (\d+)/.exec(text);
    say = m ? `this lane accepts ${count(m[1])} tokens a minute and this request needs ${count(m[2])}` : 'the request is too large for this lane';
  }
  return Object.assign(new Error(`${p.name} returned ${res.status}${code ? ' ' + code : ''}${say && ': ' + say}`), { status: res.status, code, param,
    type: /^\w+_error$/.test(e.type) ? e.type : undefined, retryAfter: res.headers?.get('retry-after') ?? undefined, model: model.id, upstreamModel: p.model });
}

// timer: the clock of one request. When someone watches that request it also has step(name, data), told of each lane as it
// is called, and heard(text), told of each piece as it arrives.

// Non-streaming chat completion. 3 tries per provider on 5xx/network, then next provider.
// 429 moves on at once (the next rung is faster than waiting out a free-tier limit); other 4xx, incl. the
// keyless tier's 402, are client errors and never retried. Errors carry .status for the caller's ladder.
export async function callModel(model, body, timer, limitMs = firstOutputMs()) {
  const t0 = Date.now();
  try { return await tryProviders(model, body, limitMs, timer?.step); } finally { if (timer) timer.ms += Date.now() - t0; }
}

// Streaming chat completion: the provider's own SSE deltas, handed to onChunk as they arrive. Providers in order until
// one answers 200. tries: how often each is asked on a 5xx or a network error before it has answered; above 1 the
// lanes are also walked as callModel does, past any refusal.
// onOpen runs once, before the first delta. There is no limit on the total: firstOutputMs until the first output,
// then stallMs per silence, so a long answer is not cut off while it is still coming. Returns { usage, chars, id, created }.
// onChunk returning false ends the call there: the connection is dropped, so there is no usage (cut: true).
// What a lane is told about the answer's length. default_output: it cuts an answer short unless it is told how long it
// may be (Cloudflare: 256 tokens). out: what its minute limit leaves next to this prompt; Groq counts a share of
// max_tokens against that limit before it starts, so asking for 32,000 gets a request refused that would have fitted.
export function cap(p, body) {
  const key = body.max_completion_tokens != null ? 'max_completion_tokens' : 'max_tokens', asked = body[key];
  const most = Math.min(asked ?? p.default_output ?? Infinity, p.out ?? Infinity);
  return most === Infinity || most === asked ? {} : { [key]: most };
}

// What each lane has left, from its last answer: Groq sends the tokens and requests that remain, and a 429 says when to
// come back. A lane that is resting, or has less left than this request needs (p.need), goes to the back of the line.
// shortcut: in memory, per process; two gateways on one key each learn it for themselves, share it through the ledger if that matters
// Each provider account has its own limits, so the lane is told apart by its key too (kept as a hash).
const lanes = new Map(), laneKey = p => `${p.base_url} ${p.model} ${p.key ? createHash('sha256').update(p.key).digest('hex') : ''}`;
export const laneReset = () => lanes.clear();
const MOMENT_MS = 5000; // the longest wait for a lane when no other one is free
const ms = s => { // "17h2m24s", "25.8s", "757ms", or plain seconds
  if (Number(s) >= 0) return Number(s) * 1000;
  let n = 0;
  for (const [, v, u] of String(s ?? '').matchAll(/([\d.]+)(ms|h|m|s)/g)) n += v * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[u];
  return n;
};
function noteLane(p, res) {
  const now = Date.now(), l = lanes.get(laneKey(p)) ?? {}, h = k => res.headers.get(k);
  const tokens = h('x-ratelimit-remaining-tokens');
  if (tokens != null) Object.assign(l, { tokens: Number(tokens), at: now });
  if (res.status === 429) l.rest = now + Math.min(h('retry-after') ? ms(h('retry-after')) : 10_000, 3_600_000);
  if (h('x-ratelimit-remaining-requests') === '0') l.rest = Math.max(l.rest ?? 0, now + ms(h('x-ratelimit-reset-requests')));
  lanes.set(laneKey(p), l);
}
// ms until the lane can take this request, 0 = now. The minute's tokens come back evenly, not all at once.
function laneWait(p, now = Date.now()) {
  const l = lanes.get(laneKey(p));
  if (!l) return 0;
  const short = p.tpm && l.at ? Math.min(p.need ?? 1, p.tpm) - l.tokens : 0;
  return Math.max(0, (l.rest ?? 0) - now, short > 0 ? l.at + short / p.tpm * 60_000 - now : 0);
}
async function inOrder(providers) {
  const line = providers.map(p => ({ p, wait: laneWait(p) })).sort((a, b) => a.wait - b.wait); // stable: the usual order among free lanes
  if (line[0]?.wait > 0 && line[0].wait <= MOMENT_MS) await sleep(line[0].wait);
  return line.map(x => x.p);
}
const served = (p, res, tried) => ({ lane: p.name, region: res.headers.get('x-groq-region') ?? res.headers.get('x-region') ?? undefined, ...(tried.length && { tried }) });

// The body as this lane takes it. text_content: it refuses content: null, which is how a tool call usually comes back
// in a conversation, and takes an empty text (gpt-oss on Cloudflare). drop: fields the provider answers with a 400.
// max_tokens_as: the only name it takes the output limit under. tools_effort: the one level at which it takes tools.
function wire(model, p, body) {
  const b = { ...body, ...cap(p, body), model: p.model,
    // reasoning_effort goes only to models that take it; the rest would 400 on an unknown field
    reasoning_effort: !model.reasoning ? undefined : p.tools_effort && body.tools?.length ? p.tools_effort : body.reasoning_effort,
    ...(p.text_content && { messages: body.messages.map(m => m.content == null ? { ...m, content: '' } : m) }) };
  for (const k of p.drop ?? []) delete b[k];
  if (p.max_tokens_as && b.max_tokens != null) { b[p.max_tokens_as] ??= b.max_tokens; delete b.max_tokens; }
  return b;
}
// The call as fetch takes it, in the format of this lane.
function request(model, p, body, stream) {
  const b = wire(model, p, body);
  if (p.format === 'anthropic') return anthropic.request(p, b, stream);
  return { url: p.base_url.replace(/\/$/, '') + '/chat/completions', headers: { 'content-type': 'application/json', ...(p.key && { authorization: `Bearer ${p.key}` }) },
    body: JSON.stringify({ ...b, stream, stream_options: stream ? { include_usage: true } : undefined }) };
}

// whole: the caller waits for the whole answer, so the limits, the tries and the next lane are callModel's: one limit for
// all of it, and a call that breaks half way is made again (onOpen runs again: what came before it is void).
export async function streamModel(model, body, timer, onOpen, onChunk, tries = 1, whole = false) {
  const t0 = Date.now();
  let last = new Error('no provider');
  const tried = [];
  try {
    timer?.step?.('lane', { model: model.id });
    lanes: for (const p of await inOrder(model.providers)) for (let i = 0; i < tries; i++) {
      const ac = new AbortController();
      let quiet, opened = false, started = false, finished = false;
      const arm = (code, ms) => { clearTimeout(quiet); quiet = setTimeout(() => ac.abort(timedOut(code, ms, whole)), ms); };
      arm('first_output_timeout', firstMs(p, firstOutputMs()));
      timer?.step?.('call', { model: model.id, lane: p.name, try: i + 1, limit_ms: firstMs(p, firstOutputMs()), whole, after: last.model && last.message });
      try {
        const { url, ...call } = request(model, p, body, true);
        const res = await fetch(url, { method: 'POST', signal: ac.signal, ...call });
        noteLane(p, res);
        if (!res.ok) {
          last = await upstreamError(res, p, model);
          tried.push(`${p.name} ${res.status}`);
          clearTimeout(quiet);
          if (res.status >= 500 && i < tries - 1) { await sleep(delay(res, i)); continue; }
          if (tries === 1 && res.status < 500 && res.status !== 429) break lanes;
          continue lanes;
        }
        opened = true;
        onOpen(served(p, res, tried));
        if (/^application\/json/.test(res.headers.get('content-type') ?? '')) { // a provider that does not stream sent the whole answer
          const j = await res.json(), c = p.format === 'anthropic' ? anthropic.whole(j, body) : j, ch = c.choices?.[0] ?? {};
          const cut = onChunk({ id: c.id, object: 'chat.completion.chunk', created: c.created, choices: [{ index: 0, delta: ch.message ?? {}, finish_reason: ch.finish_reason ?? 'stop' }] }) === false;
          return { usage: c.usage ?? null, chars: (ch.message?.content ?? '').length, id: c.id, created: c.created, cut };
        }
        const dec = new TextDecoder(), read = p.format === 'anthropic' ? anthropic.reader(body) : c => c;
        let buf = '', usage = null, chars = 0, id, created;
        for await (const part of res.body) {
          if (started && !whole) arm('stall_timeout', stallMs());
          buf += dec.decode(part, { stream: true });
          for (let i; (i = buf.indexOf('\n')) >= 0;) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') continue;
            let c;
            try { c = JSON.parse(data); } catch { throw new Error('malformed stream chunk from upstream'); } // never quote it
            c = read(c);
            if (!c) continue;
            if (c.error) { // its text can quote the prompt
              const known = refusal(c.error, { status: 400 }, p, model);
              throw ['tool_use_failed', 'context_length_exceeded'].includes(known.code) ? known : new Error('the provider reported an error');
            }
            const ch = c.choices?.[0];
            if (ch?.finish_reason) finished = true;
            if (!started && (ch?.finish_reason || Object.entries(ch?.delta ?? {}).some(([k, v]) => k !== 'role' && v?.length))) { started = true; if (!whole) arm('stall_timeout', stallMs()); }
            const u = c.usage ?? c.x_groq?.usage;
            if (u) usage = u;
            id ??= c.id; created ??= c.created;
            const piece = (ch?.delta?.reasoning ?? ch?.delta?.reasoning_content ?? '') + (ch?.delta?.content ?? '');
            if (piece) timer?.heard?.(piece);
            if (c.choices?.length) { chars += (c.choices[0].delta?.content ?? '').length; if (onChunk(c) === false) return { usage, chars, id, created, cut: true }; }
          }
        }
        if (!finished) throw new Error('the stream ended in the middle of the answer');
        return { usage, chars, id, created };
      } catch (e) {
        last = Object.assign(e, { model: model.id, upstreamModel: p.model });
        if (opened && !whole) throw last; // it had begun to answer: what comes next is the caller's to decide
        if (e.name === 'TimeoutError') { if (tries === 1) break lanes; continue lanes; }
        if (i < tries - 1) { clearTimeout(quiet); await sleep(delay(null, i)); }
      } finally { clearTimeout(quiet); }
    }
    throw last;
  } finally { if (timer) timer.ms += Date.now() - t0; }
}

async function tryProviders(model, body, limitMs, step) {
  let last = new Error('no provider');
  const tried = [];
  step?.('lane', { model: model.id });
  for (const p of await inOrder(model.providers)) {
    for (let i = 0; i < 3; i++) {
      step?.('call', { model: model.id, lane: p.name, try: i + 1, limit_ms: firstMs(p, limitMs), whole: true, after: last.model && last.message });
      try {
        const { url, ...call } = request(model, p, body, false);
        const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(firstMs(p, limitMs)), ...call });
        noteLane(p, res);
        // lane/region ride as a non-enumerable property, so spreading the answer never leaks them
        if (res.ok) {
          const c = await res.json();
          return Object.defineProperty(p.format === 'anthropic' ? anthropic.whole(c, body) : c, 'lane', { value: served(p, res, tried) });
        }
        last = await upstreamError(res, p, model);
        tried.push(`${p.name} ${res.status}`);
        if (res.status < 500) break;
        if (i < 2) await sleep(delay(res, i));
      } catch (e) {
        last = Object.assign(e.name === 'TimeoutError' ? timedOut('first_output_timeout', firstMs(p, limitMs)) : e, { model: model.id, upstreamModel: p.model });
        if (e.name === 'TimeoutError') break; // retrying a timeout would make the client wait the timeout again
        if (i < 2) await sleep(delay(null, i));
      }
    }
  }
  throw last;
}
