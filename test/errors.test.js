import { base, chat, close, addKey, bodies, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

test.after(close);
const CODES = ['rate_limited', 'upstream_unavailable', 'invalid_request', 'no_provider', 'gate_failed', 'authentication_error',
  'key_expired', 'quota_exceeded', 'payload_too_large', 'upstream_timeout', 'model_not_found'];
const ask = content => ({ messages: [{ role: 'user', content }] });

test('a 429 from the upstream yields code rate_limited plus Retry-After, never the raw upstream body', async () => {
  const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('RATE_LIMIT_ALL hello') });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '7');
  const text = await r.text(), { error } = JSON.parse(text);
  assert.equal(error.code, 'rate_limited');
  assert.equal(error.type, 'rate_limit_error');
  assert.deepEqual(error.failures.map(f => f.model), ['gpt-oss-20b', 'qwen3-32b', 'gpt-oss-120b']);
  assert.doesNotMatch(text, /SECRET_UPSTREAM_DETAIL/);
  assert.ok(r.headers.get('x-correlation-id'));
  assert.equal(r.headers.get('x-kif-cost-usd'), '0.00000000');
});

test('a bad gateway key yields 401 authentication_error, with a correlation id', async () => {
  const r = await chat(ask('hi'), {}, 'nope');
  assert.equal(r.status, 401);
  assert.deepEqual((await r.json()).error, { message: 'invalid API key', type: 'authentication_error', code: 'authentication_error' });
  assert.ok(r.headers.get('x-correlation-id'));
});

test('no usable provider yields 503 no_provider', async () => {
  const saved = process.env.FAKE_UPSTREAM_URL;
  delete process.env.FAKE_UPSTREAM_URL;
  process.env.KIF_KEYLESS = '0';
  const keys = ['GROQ_API_KEY', 'OPENROUTER_API_KEY', 'OLLAMA_URL'].map(k => [k, process.env[k]]);
  for (const [k] of keys) delete process.env[k];
  try {
    const r = await chat(ask('hi'));
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error.code, 'no_provider');
  } finally {
    process.env.FAKE_UPSTREAM_URL = saved;
    delete process.env.KIF_KEYLESS;
    for (const [k, v] of keys) if (v !== undefined) process.env[k] = v;
  }
});

test('the gateway rate limit answers 429 rate_limited with Retry-After', async () => {
  process.env.KIF_RPM = '1';
  try {
    const key = addKey('kif_ratelimited', 'rl');
    assert.equal((await chat(ask('one'), {}, key)).status, 200);
    const r = await chat(ask('two'), {}, key);
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    assert.equal((await r.json()).error.code, 'rate_limited');
  } finally { delete process.env.KIF_RPM; }
});

test('every other refusal carries a stable code', async () => {
  const unknown = await chat({ model: 'kif/not-a-model', ...ask('hi') });
  assert.equal(unknown.status, 404);
  assert.deepEqual((await unknown.json()).error.param, 'model');
  const strict = await chat({ ...ask('BAD_JSON_ALL as JSON'), response_format: { type: 'json_object' } }, { 'x-kif-gate': 'strict' });
  assert.equal(strict.status, 422);
  assert.equal((await strict.json()).error.code, 'gate_failed');
  const nf = await fetch(base + '/nope');
  assert.equal((await nf.json()).error.code, 'invalid_request');
  const bad = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer kif_testkey' }, body: '{oops' });
  assert.equal(bad.status, 400);
  for (const r of [unknown, strict, nf, bad]) assert.ok(r.headers.get('x-correlation-id'));
  const am = await fetch(base + '/v1/messages', { method: 'POST', headers: { 'x-api-key': 'kif_testkey' }, body: '{"messages":[]}' });
  const e = (await am.json()).error;
  assert.equal(e.code, 'invalid_request');
  assert.ok(CODES.includes(e.code));
});

// ---- error-path sweep: one test per path ----
const errOf = async r => (await r.json()).error;
const rowOf = cid => db.prepare('select * from requests where correlation_id=?').get(cid);

test('no key at all -> 401 authentication_error', async () => {
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', body: JSON.stringify(ask('hi')) });
  assert.equal(r.status, 401);
  assert.equal((await errOf(r)).code, 'authentication_error');
});

test('expired key -> 401 key_expired', async () => {
  const key = addKey('kif_expired', 'old', { expires: Date.now() - 1000 });
  const r = await chat(ask('hi'), {}, key);
  assert.equal(r.status, 401);
  const e = await errOf(r);
  assert.deepEqual([e.code, e.type], ['key_expired', 'authentication_error']);
  assert.equal((await chat(ask('hi'), {}, addKey('kif_notyet', 'new', { expires: Date.now() + 864e5 }))).status, 200, 'a future expiry still works');
});

test("over the key's monthly cap -> 429 quota_exceeded with Retry-After", async () => {
  const key = addKey('kif_capped', 'capped', { cap: 0.00003 }); // one fake answer costs $0.000035
  assert.equal((await chat({ model: 'kif/gpt-oss-20b', ...ask('first') }, {}, key)).status, 200);
  const before = bodies.length;
  const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('second') }, {}, key);
  assert.equal(r.status, 429);
  assert.equal((await errOf(r)).code, 'quota_exceeded');
  const ra = Number(r.headers.get('retry-after'));
  assert.ok(ra > 0 && ra <= 31 * 86400, 'Retry-After points at the start of next month');
  assert.equal(bodies.length, before, 'refused before any upstream call');
});

test('malformed JSON body -> 400 invalid_request', async () => {
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer kif_testkey' }, body: '{"messages": [' });
  assert.equal(r.status, 400);
  assert.equal((await errOf(r)).code, 'invalid_request');
});

test('body over 10 MB -> 413 payload_too_large', async () => {
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer kif_testkey' },
    body: JSON.stringify(ask('x'.repeat(11 * 1024 * 1024))) });
  assert.equal(r.status, 413);
  assert.equal((await errOf(r)).code, 'payload_too_large');
});

test('upstream 500 -> 502 upstream_unavailable, and the fallback attempts are in route_reason', async () => {
  const r = await chat(ask('ERROR_500_ALL please'), { 'x-correlation-id': 'err-500-all' });
  assert.equal(r.status, 502);
  const text = await r.text();
  assert.equal(JSON.parse(text).error.code, 'upstream_unavailable');
  assert.doesNotMatch(text, /SECRET_UPSTREAM_DETAIL/);
  const why = rowOf('err-500-all').route_reason;
  assert.ok((why.match(/fake returned 500/g) ?? []).length >= 2, `every rung tried is recorded: ${why}`);
  // one rung failing and the next answering: 200, and the ledger names the fallback
  const ok = await chat({ model: 'kif/gpt-oss-20b', ...ask('ERROR_500_FIRST please') }, { 'x-correlation-id': 'err-500-first' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).kif.fallback.reason, 'upstream_5xx');
  assert.match(rowOf('err-500-first').route_reason, /gpt-oss-20b \(upstream: fake returned 500\) -> /);
});

test('upstream timeout -> 504 upstream_timeout', async () => {
  process.env.KIF_UPSTREAM_TIMEOUT_MS = '200';
  try {
    const t0 = Date.now();
    const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('SLEEP_1500 slow one') });
    assert.equal(r.status, 504);
    assert.equal((await errOf(r)).code, 'upstream_timeout');
    assert.ok(Date.now() - t0 < 1500, 'a timeout is not retried on the same provider');
  } finally { delete process.env.KIF_UPSTREAM_TIMEOUT_MS; }
});

test("upstream 404 model_not_found -> 502 model_not_found, never 400 invalid_request", async () => {
  const r = await chat({ model: 'kif/qwen3-32b', ...ask('NOT_FOUND_ALL here') });
  assert.equal(r.status, 502);
  const e = await errOf(r);
  assert.deepEqual([e.code, e.type], ['model_not_found', 'api_error']);
  assert.match(e.message, /models\.json/);
});

test('cache entry with a stale data version -> miss, never a hit', async () => {
  const q = { model: 'kif/gpt-oss-20b', ...ask('What is the refund window for annual plans?') };
  await chat(q, { 'x-kif-data-version': 'kb-v1' });
  assert.equal((await (await chat(q, { 'x-kif-data-version': 'kb-v1' })).json()).kif.cache.hit, true, 'same version: hit');
  const before = bodies.length;
  const r = await (await chat(q, { 'x-kif-data-version': 'kb-v2' })).json();
  assert.equal(r.kif.cache.hit, false);
  assert.equal(bodies.length, before + 1, 'the new version went to the model');
});

// ---- item 19: max_tokens lowered to what the model takes ----
test('max_tokens over the model limit is lowered per rung, and the reply says so', async () => {
  const n = bodies.length;
  const r = await chat({ model: 'kif/gpt-oss-20b', max_tokens: 128000, ...ask('lower me') });
  assert.equal(r.status, 200);
  assert.equal(bodies[n].max_tokens, 65536);
  assert.deepEqual((await r.json()).kif.max_tokens_lowered, { from: 128000, to: 65536 });
  assert.equal(r.headers.get('x-kif-max-tokens-lowered'), '128000->65536');
  const q = await chat({ model: 'kif/gpt-oss-20b', max_completion_tokens: 128000, ...ask('ERROR_500_FIRST lower me'), });
  assert.equal((await q.json()).kif.served_by.model, 'qwen3-32b');
  assert.equal(bodies.at(-1).max_completion_tokens, 16384);
  const ok = await chat({ model: 'kif/gpt-oss-20b', max_tokens: 500, ...ask('leave me') });
  assert.equal(bodies.at(-1).max_tokens, 500);
  assert.equal(ok.headers.get('x-kif-max-tokens-lowered'), null);
});
