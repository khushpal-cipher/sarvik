import { base, chat, close, addKey, bodies, script, db, KEY, lastRow } from './helpers.js';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';

test.after(close);
const CODES = ['rate_limited', 'upstream_unavailable', 'invalid_request', 'no_provider', 'gate_failed', 'authentication_error',
  'key_expired', 'quota_exceeded', 'payload_too_large', 'first_output_timeout', 'stall_timeout', 'model_not_found'];
const ask = content => ({ messages: [{ role: 'user', content }] });

test('a 429 from the upstream yields code rate_limited plus Retry-After, never the raw upstream body', async () => {
  const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('RATE_LIMIT_ALL hello') });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '7');
  const text = await r.text(), { error } = JSON.parse(text);
  assert.equal(error.code, 'rate_limited');
  assert.equal(error.type, 'rate_limit_error');
  assert.deepEqual(error.failures.map(f => f.model), ['gpt-oss-20b', 'qwen3.8-27b', 'gpt-oss-120b']);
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
  const bad = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer kif_testkey', 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
  for (const r of [unknown, strict, nf, bad]) assert.ok(r.headers.get('x-correlation-id'));
  const am = await fetch(base + '/v1/messages', { method: 'POST', headers: { 'x-api-key': 'kif_testkey', 'content-type': 'application/json' }, body: '{"messages":[]}' });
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
  const key = addKey('kif_capped', 'capped', { cap: 0.00007 }); // one fake answer costs $0.000035; its worst case is held first
  assert.equal((await chat({ model: 'kif/gpt-oss-20b', max_tokens: 50, ...ask('first') }, {}, key)).status, 200);
  const before = bodies.length;
  const r = await chat({ model: 'kif/gpt-oss-20b', max_tokens: 50, ...ask('second') }, {}, key);
  assert.equal(r.status, 429);
  assert.equal((await errOf(r)).code, 'quota_exceeded');
  const ra = Number(r.headers.get('retry-after'));
  assert.ok(ra > 0 && ra <= 31 * 86400, 'Retry-After points at the start of next month');
  assert.equal(bodies.length, before, 'refused before any upstream call');
});

test('malformed JSON body -> 400 invalid_request', async () => {
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer kif_testkey', 'content-type': 'application/json' }, body: '{"messages": [' });
  assert.equal(r.status, 400);
  assert.equal((await errOf(r)).code, 'invalid_request');
});

test('31 MB is accepted on /v1, 33 MB is 413 payload_too_large with the limit; 10 MB elsewhere; KIF_MAX_BODY_MB lowers both', async () => {
  const big = mb => ({ model: 'kif/gpt-oss-20b', ...ask('hi'), metadata: { pad: 'x'.repeat(mb * 1024 * 1024) } });
  const over = async (r, mb) => { const e = await errOf(r); assert.deepEqual([r.status, e.code], [413, 'payload_too_large']); assert.match(e.message, new RegExp(`over ${mb} MB`)); };
  assert.equal((await chat(big(31))).status, 200);
  await over(await chat(big(33)), 32);
  await over(await door('/api/chat/files', big(11)), 10);
  process.env.KIF_MAX_BODY_MB = '2';
  try { await over(await chat(big(3)), 2); await over(await door('/api/chat/files', big(3)), 2); } finally { delete process.env.KIF_MAX_BODY_MB; }
});

// ---- item 47: only JSON bodies ----
test('a form or multipart body is 415 unsupported_media_type; JSON with a charset, or no content type, passes', async () => {
  const send = (type, body) => new Promise((ok, no) => {
    const r = http.request(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, ...(type && { 'content-type': type }) } },
      res => { let t = ''; res.on('data', d => t += d); res.on('end', () => ok([res.statusCode, JSON.parse(t).error?.code])); });
    r.on('error', no); r.end(body);
  });
  const json = JSON.stringify({ model: 'kif/gpt-oss-20b', ...ask('hi') });
  assert.deepEqual(await send('application/x-www-form-urlencoded', 'a=b'), [415, 'unsupported_media_type']);
  assert.deepEqual(await send('multipart/form-data; boundary=x', '--x--'), [415, 'unsupported_media_type']);
  assert.deepEqual(await send('application/json; charset=utf-8', json), [200, undefined]);
  assert.deepEqual(await send(null, json), [200, undefined]);
});

// ---- item 30: a table of accepted fields ----
test('a field the gateway cannot honour is refused by name before any call; harmless ones pass and are not forwarded', async () => {
  const n = bodies.length;
  for (const [path, base0, extra, param] of [
    ['/v1/chat/completions', ask('hi'), { n: 2 }, 'n'], ['/v1/chat/completions', ask('hi'), { logprobs: true }, 'logprobs'],
    ['/v1/chat/completions', ask('hi'), { made_up_field: 1 }, 'made_up_field'], ['/v1/chat/completions', ask('hi'), { functions: [] }, 'functions'],
    ['/v1/responses', { input: 'hi' }, { background: true }, 'background'], ['/v1/responses', { input: 'hi' }, { made_up_field: 1 }, 'made_up_field']]) {
    const r = await door(path, { model: 'kif/gpt-oss-20b', ...base0, ...extra }), e = (await r.json()).error;
    assert.deepEqual([r.status, e.code, e.param], [400, 'unsupported_parameter', param]);
    assert.match(e.message, new RegExp(param));
  }
  assert.equal((await door('/v1/chat/completions', [1])).status, 400, 'a body that is not an object');
  assert.equal(bodies.length, n, 'no upstream call');
  const ok = await chat({ model: 'kif/gpt-oss-20b', ...ask('hi'), n: 1, logprobs: false, metadata: { a: 'b' }, store: false, user: 'u', seed: 7, service_tier: 'auto', modalities: ['text'], top_p: null });
  assert.equal(ok.status, 200);
  const sent = bodies.at(-1);
  assert.deepEqual([sent.user, sent.seed], ['u', 7]);
  for (const k of ['n', 'logprobs', 'metadata', 'store', 'service_tier', 'modalities', 'top_p']) assert.ok(!(k in sent), k);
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

test('a slow answer under the first-output limit works, even past the stall limit; over it -> 504 first_output_timeout', async () => {
  process.env.KIF_FIRST_OUTPUT_TIMEOUT_MS = '400';
  process.env.KIF_STALL_TIMEOUT_MS = '50';
  try {
    assert.equal((await chat({ model: 'kif/gpt-oss-20b', ...ask('SLEEP_150 slow one') })).status, 200);
    const t0 = Date.now();
    const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('SLEEP_3000 slow one') });
    assert.equal(r.status, 504);
    const e = await errOf(r);
    assert.deepEqual([e.code, e.type], ['first_output_timeout', 'api_error']);
    assert.match(e.message, /0\.4 s/);
    assert.ok(Date.now() - t0 < 2500, 'a timeout is not retried on the same provider');
  } finally { delete process.env.KIF_FIRST_OUTPUT_TIMEOUT_MS; delete process.env.KIF_STALL_TIMEOUT_MS; }
});

test('the default limits: 300 s to the first output, 60 s of silence after it', async () => {
  const { firstOutputMs, stallMs } = await import('../src/upstream.js');
  assert.deepEqual([firstOutputMs(), stallMs()], [300_000, 60_000]);
});

test("upstream 404 model_not_found -> 502 model_not_found, never 400 invalid_request", async () => {
  const r = await chat({ model: 'kif/qwen3.8-27b', ...ask('NOT_FOUND_ALL here') });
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
  assert.equal((await q.json()).kif.served_by.model, 'qwen3.8-27b');
  assert.equal(bodies.at(-1).max_completion_tokens, 16384);
  const ok = await chat({ model: 'kif/gpt-oss-20b', max_tokens: 500, ...ask('leave me') });
  assert.equal(bodies.at(-1).max_tokens, 500);
  assert.equal(ok.headers.get('x-kif-max-tokens-lowered'), null);
});

// ---- item 20: Groq's recorded refusals (2026-12-24), said in our own words ----
const groq = (status, error) => ({ status, body: { error } });
const answer = (message, finish_reason = 'stop') => ({ body: { id: 'x', object: 'chat.completion', created: 1, model: 'm',
  choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }], usage: { prompt_tokens: 100, completion_tokens: 50 } } });
const door = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('a provider refusal names the field and the limit, and never copies the provider text', async () => {
  script.push(groq(400, { message: '`max_tokens` must be less than or equal to `65536`, the maximum value for `max_tokens` is less than the `context_window` for this model SECRET_PROMPT', type: 'invalid_request_error', param: 'max_tokens' }));
  let r = await chat({ model: 'kif/gpt-oss-20b', ...ask('hi') }), text = await r.text(), e = JSON.parse(text).error;
  assert.deepEqual([r.status, e.code, e.param, e.type], [400, 'invalid_request', 'max_tokens', 'invalid_request_error']);
  assert.match(e.message, /max_tokens can be at most 65,536/);
  assert.doesNotMatch(text, /SECRET_PROMPT/);
  script.push(groq(400, { message: "'n' : number must be at most 1 SECRET_PROMPT", type: 'invalid_request_error' }));
  r = await chat({ model: 'kif/gpt-oss-20b', ...ask('hi') }); text = await r.text(); e = JSON.parse(text).error;
  assert.deepEqual([r.status, e.param], [400, 'n']);
  assert.doesNotMatch(text, /SECRET_PROMPT/);
  script.push(groq(400, { message: 'something new SECRET_PROMPT', type: 'invalid_request_error', code: 'odd code with SECRET_PROMPT', param: 'messages[0].content' }));
  r = await chat({ model: 'kif/gpt-oss-20b', ...ask('hi') }); text = await r.text(); e = JSON.parse(text).error;
  assert.deepEqual([r.status, e.param], [400, 'messages[0].content'], 'an unknown refusal still passes its param on');
  assert.doesNotMatch(text, /SECRET_PROMPT/);
});

// the fake provider always says 100 tokens, which would teach a wrong correction
const unlearn = () => db.exec('update requests set tokens_est = null');
const words = n => 'dog '.repeat(n); // one token and four characters each, so the count is the same without the tokenizer
test('1,200,000 tokens are refused before any upstream call, with both numbers', async () => {
  unlearn();
  const before = bodies.length, r = await chat(ask(words(1_200_000))), e = (await r.json()).error;
  assert.deepEqual([r.status, e.code, e.param], [400, 'context_too_long', 'messages']);
  assert.equal(bodies.length, before, 'nothing was sent');
  assert.match(e.message, /about 1,200,\d{3} tokens.*1,048,576/);
  assert.ok(e.needed_tokens > 1_190_000 && e.limit_tokens === 1_048_576);
});

test('90,000 tokens skip the rung that cannot take them and go to one that can', async () => {
  unlearn();
  // 65,536 of output next to 90,000 of prompt does not fit in 131,072; laguna-xs-2.1 reads 262,144, so it does
  const before = bodies.length, r = await chat({ model: 'kif/gpt-oss-20b', max_tokens: 65_536, ...ask(words(90_000)) }), b = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual(bodies.slice(before).map(x => x.model), ['laguna-xs-2.1']);
  assert.deepEqual([b.kif.fallback.used, b.kif.fallback.from, b.kif.fallback.reason], [true, 'gpt-oss-20b', 'too_long']);
  assert.match(b.kif.rule, /gpt-oss-20b cannot take about 90,\d{3} tokens/);
  assert.ok(lastRow().tokens_est > 89_000, 'the estimate is kept next to the real count');
});

test('a prompt over a free lane\'s tokens a minute is refused with that limit, not with the provider\'s 413', async () => {
  unlearn();
  process.env.FAKE_UPSTREAM_TPM = '8000';
  try {
    const before = bodies.length, r = await chat(ask(words(12_000))), e = (await r.json()).error;
    assert.deepEqual([r.status, e.code, e.limit_tokens], [400, 'context_too_long', 8000]);
    assert.match(e.message, /this free lane accepts 8,000 tokens a minute and this request needs about 12,\d{3}/);
    assert.equal(bodies.length, before);
    assert.equal((await chat(ask(words(5_000)))).status, 200);
  } finally { delete process.env.FAKE_UPSTREAM_TPM; }
});

test('the free Groq lanes carry their tokens a minute, and a paid plan can raise it', async () => {
  const { available } = await import('../src/upstream.js');
  const tpm = env => available({ KIF_KEYLESS: '0', GROQ_API_KEY: 'x', ...env }, null).map(m => m.providers[0].tpm);
  assert.deepEqual(tpm({}), [8000, 7000, 8000]);
  assert.deepEqual(tpm({ KIF_GROQ_TPM: '250000' }), [250000, 250000, 250000]);
});

test('too long for one model climbs to the next; too long for all is 400 context_too_long', async () => {
  const long = groq(413, { message: 'Request too large for model `openai/gpt-oss-20b` in organization `org_SECRET` on tokens per minute (TPM): Limit 8000, Requested 11150, please reduce', type: 'tokens', code: 'rate_limit_exceeded' });
  script.push(long);
  assert.equal((await (await chat({ model: 'kif/gpt-oss-20b', ...ask('hi') })).json()).kif.served_by.model, 'qwen3.8-27b');
  script.push(long, long, groq(400, { message: 'Please reduce the length of the messages or completion.', code: 'context_length_exceeded' }));
  const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('hi') }), text = await r.text(), e = JSON.parse(text).error;
  assert.deepEqual([r.status, e.code], [400, 'context_too_long']);
  script.push(long, long, long);
  const again = await (await chat({ model: 'kif/gpt-oss-20b', ...ask('hi') })).text();
  assert.match(again, /accepts 8,000 tokens a minute and this request needs 11,150/);
  assert.doesNotMatch(text + again, /org_SECRET/);
});

// ---- item 24: tool count ----
test('129 tools are refused on all three doors before any call; 128 pass', async () => {
  const p = { type: 'object', properties: {} }, name = i => 'tool_' + i, n = bodies.length, many = k => Array.from({ length: k }, (_, i) => name(i));
  const sends = k => [
    ['/v1/chat/completions', { ...ask('hi'), tools: many(k).map(name => ({ type: 'function', function: { name, parameters: p } })) }],
    ['/v1/messages', { max_tokens: 50, ...ask('hi'), tools: many(k).map(name => ({ name, input_schema: p })) }],
    ['/v1/responses', { input: 'hi', tools: many(k).map(name => ({ type: 'function', name, parameters: p })) }]];
  for (const [path, body] of sends(129)) {
    const r = await door(path, { model: 'kif/gpt-oss-20b', ...body }), e = (await r.json()).error;
    assert.deepEqual([r.status, e.code, e.param], [400, 'too_many_tools', 'tools'], path);
    assert.match(e.message, /129 tools.*128/);
  }
  assert.equal(bodies.length, n, 'no upstream call');
  for (const [path, body] of sends(128)) assert.equal((await door(path, { model: 'kif/gpt-oss-20b', ...body })).status, 200, path);
});

// ---- item 25: a model that does not call the tool it was told to call ----
const TOOLS = [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }];
const declined = groq(400, { message: "Tool choice is required, but model did not call a tool SECRET_PROMPT", type: 'invalid_request_error', code: 'tool_use_failed', failed_generation: 'SECRET_PROMPT Hello!' });
const called = answer({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Pune"}' } }] }, 'tool_calls');

test('tool_use_failed: asked once more on the same model, then the answer, with both attempts in the ledger', async () => {
  const n = bodies.length;
  script.push(declined, called);
  const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('Say hello.'), tools: TOOLS, tool_choice: 'required' }), text = await r.text(), j = JSON.parse(text);
  assert.equal(r.status, 200);
  assert.equal(j.choices[0].message.tool_calls[0].id, 'c1');
  assert.deepEqual(bodies.slice(n).map(b => b.model), ['gpt-oss-20b', 'gpt-oss-20b']);
  assert.match(bodies.at(-1).messages.at(-1).content, /call one of the tools/i);
  const row = lastRow();
  assert.deepEqual(JSON.parse(row.attempts).map(a => [a.model, a.error]), [['gpt-oss-20b', 'tool_use_failed'], ['gpt-oss-20b', undefined]]);
  assert.equal(row.escalations, 0, 'asking the same model again is not an escalation');
  assert.doesNotMatch(text, /SECRET_PROMPT/);
});

test('tool_use_failed everywhere: two tries a model, then 422 tool_not_called, and no provider text', async () => {
  const n = bodies.length;
  script.push(...Array(6).fill(declined));
  const r = await chat({ model: 'kif/gpt-oss-20b', ...ask('Say hello.'), tools: TOOLS, tool_choice: 'required' }), text = await r.text();
  assert.deepEqual([r.status, JSON.parse(text).error.code], [422, 'tool_not_called']);
  assert.equal(bodies.length - n, 6);
  assert.doesNotMatch(text, /SECRET_PROMPT/);
});
