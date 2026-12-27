process.env.KIF_DB = ':memory:';
process.env.KIF_ADMIN_KEY = 'admin-secret';
process.env.KIF_BACKOFF_MS = '1';
process.env.KIF_ROUTER = 'tiers'; // not the measured scores, which change with every eval run
process.env.KIF_SEM_MIN = '0.82'; // matching by meaning is opt-in
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// Fake OpenAI-compatible upstream. gpt-oss-20b returns broken JSON when asked; qwen3.8-27b behaves.
const seen = [];
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => {
    const b = JSON.parse(raw);
    seen.push(b.model);
    // RATE_LIMIT_ME: qwen3.8-27b answers 429. PAY_ME: answers 402 like the keyless tier over its limit.
    const limited = raw.includes('RATE_LIMIT_ME') && b.model === 'qwen3.8-27b';
    if (limited || raw.includes('PAY_ME')) { res.statusCode = limited ? 429 : 402; return res.end('{}'); }
    // JSON_400: like Groq's JSON mode, the provider rejects the model's invalid JSON itself (gpt-oss-20b only, or every
    // model with JSON_400_ALL); the body carries a provider message the gateway must not pass on
    if (raw.includes('JSON_400') && (b.model === 'gpt-oss-20b' || raw.includes('JSON_400_ALL'))) {
      res.statusCode = 400; res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ error: { code: 'json_validate_failed', message: 'PROVIDER-SECRET-DETAIL', failed_generation: 'xx' } }));
    }
    let content = 'A perfectly fine answer about the topic.';
    if (b.max_tokens === 3) content = 'EASY';
    else if (b.response_format) content = b.model === 'gpt-oss-20b' ? 'not json at all' : '{"ok":true}';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
const KEY = 'kif_testkey';
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'web', Date.now());
test.after(() => { app.close(); upstream.close(); });

const chat = (body, headers = {}) => fetch(base + '/v1/chat/completions', {
  method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model: 'kif/auto', ...body }) });

test('rejects unknown key in OpenAI error shape', async () => {
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.type, 'authentication_error');
});

test('failed gate escalates one tier and is ledgered', async () => {
  const r = await chat({ messages: [{ role: 'user', content: 'Summarize into JSON' }], response_format: { type: 'json_object' } },
    { 'x-kif-tags': 'pr=431,feature=search' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-kif-model'), 'qwen3.8-27b');
  assert.equal(r.headers.get('x-kif-cache'), 'miss');
  assert.equal(Number(r.headers.get('x-kif-saved-usd')), 0, 'the form is fine, nothing says the answer is right');
  const row = db.prepare('select * from requests order by id desc limit 1').get();
  assert.equal(row.escalations, 1);
  assert.deepEqual([row.form_ok, row.correct_checked], [1, 0]);
  assert.equal(JSON.parse(row.tier_path).length, 2);
  assert.equal(JSON.parse(row.tags).pr, '431');
  // both attempts billed: 100/50 tokens on tier 0 and on tier 1
  const expect = (100 * 0.17 + 50 * 0.36 + 100 * 0.80 + 50 * 4.00) / 1e6;
  assert.ok(Math.abs(row.actual_usd - expect) < 1e-12);
});

test('cache needs a data version; then hits (exact and near), cost 0', async () => {
  const q = 'what is your refund policy for annual plans bought last month';
  const msg = t => ({ messages: [{ role: 'user', content: t }] });
  await chat(msg(q));
  assert.equal((await (await chat(msg(q))).text(), (await chat(msg(q))).headers.get('x-kif-cache')), 'miss'); // no version, never cached
  const h = { 'x-kif-data-version': 'v1' };
  assert.equal((await chat(msg(q), h)).headers.get('x-kif-cache'), 'miss');
  const hit = await chat(msg(q + ' please'), h);
  assert.equal(hit.headers.get('x-kif-cache'), 'hit');
  const row = db.prepare('select * from requests order by id desc limit 1').get();
  assert.equal(row.actual_usd, 0);
  assert.equal(row.cache_hit, 1);
});

test('manual kif/<id> skips routing; stream returns SSE', async () => {
  const r = await chat({ model: 'kif/gpt-oss-120b', stream: true, messages: [{ role: 'user', content: 'hi there' }] });
  assert.equal(r.headers.get('content-type'), 'text/event-stream');
  assert.equal(r.headers.get('x-kif-model'), 'gpt-oss-120b');
  const t = await r.text();
  assert.match(t, /chat\.completion\.chunk/);
  assert.match(t, /"finish_reason":"stop"/);
  assert.ok(t.trimEnd().endsWith('data: [DONE]'));
});

test('task policy pins code to qwen3.8-27b; reason names the rule', async () => {
  const r = await chat({ messages: [{ role: 'user', content: 'hello' }] }, { 'x-kif-task': 'code' });
  assert.equal(r.headers.get('x-kif-model'), 'qwen3.8-27b');
  const row = db.prepare('select route_reason from requests order by id desc limit 1').get();
  assert.ok(row.route_reason.startsWith('policy:code->qwen3.8-27b'), row.route_reason);
});

test('x-kif-model header overrides the task map', async () => {
  const r = await chat({ messages: [{ role: 'user', content: 'hello' }] }, { 'x-kif-task': 'code', 'x-kif-model': 'kif/gpt-oss-20b' });
  assert.equal(r.headers.get('x-kif-model'), 'gpt-oss-20b');
  assert.ok(db.prepare('select route_reason from requests order by id desc limit 1').get().route_reason.startsWith('override:header->gpt-oss-20b'));
});

test('a 429 falls up a tier and the reason records it', async () => {
  const r = await chat({ messages: [{ role: 'user', content: 'RATE_LIMIT_ME hello' }] }, { 'x-kif-task': 'code' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-kif-model'), 'gpt-oss-120b');
  const reason = db.prepare('select route_reason from requests order by id desc limit 1').get().route_reason;
  assert.match(reason, /^policy:code->qwen3.8-27b/);
  assert.match(reason, /fallback:rate_limited qwen3.8-27b->gpt-oss-120b/);
});

test('a 402 is a client error: returned once, never retried', async () => {
  const before = seen.length;
  const r = await chat({ messages: [{ role: 'user', content: 'PAY_ME hello' }] }, { 'x-kif-model': 'kif/gpt-oss-20b' });
  assert.equal(r.status, 402);
  assert.match((await r.json()).error.message, /keyless tier/);
  assert.equal(seen.length - before, 1);
});

test('x-kif-compress: 1 compresses and records the stats', async () => {
  const doc = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} about office plants and parking rules on floor ${i}.`).join('\n\n');
  const r = await chat({ messages: [{ role: 'user', content: doc + '\n\nRefund window for KIF-12 is 30 days.' },
    { role: 'assistant', content: 'Noted.' }, { role: 'user', content: 'What is the refund window for KIF-12?' }] },
    { 'x-kif-compress': '1', 'x-kif-data-version': 'e2e-compress' }); // compression needs proven freshness, like the cache
  assert.equal(r.status, 200);
  const f = JSON.parse(db.prepare('select features from requests order by id desc limit 1').get().features);
  assert.ok(f.compress.saved_pct > 0 && f.compress.after_tokens < f.compress.before_tokens);
});

test('an identical request with the same x-kif-data-version makes zero upstream calls', async () => {
  const body = { messages: [{ role: 'user', content: 'How long does delivery to Pune take?' }] }, h = { 'x-kif-data-version': 'kb-9' };
  const first = await (await chat(body, h)).json();
  assert.deepEqual(first.kif.cache, { hit: false });
  const before = seen.length;
  const again = await (await chat(body, h)).json();
  assert.equal(seen.length - before, 0);
  assert.equal(again.kif.cache.hit, true);
  assert.equal(again.usage.cost, 0);
});

test('stats needs admin key and reports totals, tags, models', async () => {
  assert.equal((await fetch(base + '/api/stats', { headers: { 'x-admin-key': 'wrong' } })).status, 401);
  const s = await (await fetch(base + '/api/stats', { headers: { 'x-admin-key': 'admin-secret' } })).json();
  assert.ok(s.totals.requests >= 5 && s.totals.saved_usd === 0 && s.totals.cache_hit_pct > 0 && s.totals.escalation_pct > 0);
  assert.ok(s.by_tag.some(t => t.tag === 'pr=431'));
  assert.ok(s.by_model.length && s.recent[0].route_reason);
  const d = await fetch(base + '/dashboard');
  assert.equal(d.status, 200);
  assert.equal(((await d.text()).match(/<h1[ >]/g) ?? []).length, 1);
});

test('a chat from /chat is ledgered under its own tag and the reply carries the running chat total', async () => {
  assert.equal((await fetch(base + '/chat')).status, 200);
  const tag = 'feature=chat-test1', hdr = { 'x-kif-tags': tag };
  const msgs = [{ role: 'user', content: 'Tell me about the topic.' }];
  const a = await chat({ messages: msgs }, hdr);
  assert.equal(a.status, 200);
  const first = JSON.parse(a.headers.get('x-kif-cost-by-tag'))[tag];
  assert.equal(first.requests, 1);
  assert.equal(first.cost_usd, Number(a.headers.get('x-kif-cost-usd')));
  msgs.push({ role: 'assistant', content: (await a.json()).choices[0].message.content }, { role: 'user', content: 'And more about it?' });
  const b = await chat({ model: 'kif/gpt-oss-20b', messages: msgs }, hdr);
  assert.equal(b.headers.get('x-kif-model'), 'gpt-oss-20b');
  const second = JSON.parse(b.headers.get('x-kif-cost-by-tag'))[tag];
  assert.equal(second.requests, 2);
  assert.equal(second.cost_usd, +(first.cost_usd + Number(b.headers.get('x-kif-cost-usd'))).toFixed(8));
});

test("a provider's own JSON check failing (json_validate_failed) climbs the ladder like a failed gate", async () => {
  const before = seen.length;
  const r = await chat({ messages: [{ role: 'user', content: 'JSON_400 give json' }], response_format: { type: 'json_object' } }, { 'x-kif-model': 'kif/gpt-oss-20b' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-kif-model'), 'qwen3.8-27b');
  assert.deepEqual(seen.slice(before), ['gpt-oss-20b', 'qwen3.8-27b']);
  const reason = db.prepare('select route_reason from requests order by id desc limit 1').get().route_reason;
  assert.match(reason, /fallback:invalid_output gpt-oss-20b->qwen3.8-27b/);
});

test('when no rung produces valid JSON, the answer is 422 gate_failed, without the provider body', async () => {
  const r = await chat({ messages: [{ role: 'user', content: 'JSON_400_ALL give json' }], response_format: { type: 'json_object' } }, { 'x-kif-model': 'kif/gpt-oss-20b' });
  assert.equal(r.status, 422);
  const raw = await r.text();
  assert.equal(JSON.parse(raw).error.code, 'gate_failed');
  assert.match(JSON.parse(raw).error.message, /no rung produced valid JSON/);
  assert.doesNotMatch(raw, /PROVIDER-SECRET-DETAIL|failed_generation/);
});
