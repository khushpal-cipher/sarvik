process.env.KIF_DB = ':memory:';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
process.env.KIF_EMBED_URL = 'off';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// Stand-in upstream. stream:true -> three content deltas 150 ms apart, then a usage chunk, then [DONE].
// Markers: NO_USAGE -> no usage chunk; MID_FAIL -> the socket drops after two deltas; LIMITED -> 429 before any byte.
// stream:false -> one ordinary chat.completion.
const seen = [];
const GAP = 150;
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', async () => {
    const b = JSON.parse(raw);
    seen.push(b);
    if (raw.includes('LIMITED')) { res.writeHead(429, { 'retry-after': '3', 'content-type': 'application/json' }); return res.end('{"error":{"message":"SECRET"}}'); }
    if (!b.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hello there, world.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 5 } }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: 'up-1', object: 'chat.completion.chunk', created: 7, model: b.model,
      choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    if (raw.includes('TOOL_CALL')) { // a function call whose arguments arrive in two pieces
      res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '' } }] }));
      res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] }));
      await new Promise(r => setTimeout(r, GAP));
      res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }] }));
      res.write(chunk({}, 'tool_calls'));
      res.write(`data: ${JSON.stringify({ id: 'up-1', object: 'chat.completion.chunk', created: 7, model: b.model, choices: [], usage: { prompt_tokens: 20, completion_tokens: 8 } })}\n\n`);
      return res.end('data: [DONE]\n\n');
    }
    const slow = /(SLOW_START|STALL)_(\d+)/.exec(raw); // SLOW_START: a role chunk at once, then a wait before any text; STALL: the wait comes after the first text
    if (slow) {
      res.write(chunk({ role: 'assistant', content: '' }));
      if (slow[1] === 'STALL') res.write(chunk({ content: 'Hel' }));
      await new Promise(r => setTimeout(r, +slow[2]));
    }
    if (raw.includes('ERROR_CHUNK')) { res.write(chunk({ content: 'Hel' })); return res.end('data: {"error":{"message":"SECRET","type":"server_error"}}\n\ndata: [DONE]\n\n'); }
    if (raw.includes('SHORT_END')) return res.end(chunk({ content: 'Hel' })); // ends cleanly with no finish_reason
    const parts = ['Hello', ' there,', ' world.'];
    for (const [i, p] of parts.entries()) {
      res.write(chunk(i ? { content: p } : { role: 'assistant', content: p }));
      if (raw.includes('MID_FAIL') && i === 1) return setTimeout(() => res.destroy(), 50); // let the second delta flush first
      await new Promise(r => setTimeout(r, GAP));
    }
    res.write(chunk({}, 'stop'));
    if (!raw.includes('NO_USAGE')) res.write(`data: ${JSON.stringify({ id: 'up-1', object: 'chat.completion.chunk', created: 7, model: b.model, choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { personId } = await import('../src/ledger.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.close(); upstream.close(); });
const sha = k => crypto.createHash('sha256').update(k).digest('hex');
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(sha('kif_stream_test'), 'st', Date.now());
const lastRow = () => db.prepare('select * from requests order by id desc limit 1').get();

const post = (path, body, headers = {}, key = 'kif_stream_test') => fetch(base + path, { method: 'POST',
  headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const ask = (text, headers, extra) => post('/v1/chat/completions', { model: 'kif/gpt-oss-20b', stream: true, messages: [{ role: 'user', content: text }], ...extra }, headers);
// every SSE event with the time it reached the client
async function events(r) {
  const out = [], dec = new TextDecoder();
  let buf = '';
  for await (const part of r.body) {
    buf += dec.decode(part, { stream: true });
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const ev = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = ev.replace(/^data: /, '');
      out.push({ at: Date.now(), data: data === '[DONE]' ? data : JSON.parse(data) });
    }
  }
  return out;
}
const OFF = { 'x-kif-gate': 'off' };

test('gate off: the model\'s own deltas reach the client as they arrive, then usage, cost and kif, then [DONE]', async () => {
  const r = await ask('Say hello', OFF);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-kif-stream'), 'raw');
  assert.equal(r.headers.get('x-kif-model'), 'gpt-oss-20b');
  const ev = await events(r);
  const text = ev.filter(e => e.data.choices?.length).map(e => e.data.choices[0].delta.content ?? '');
  assert.deepEqual(text, ['Hello', ' there,', ' world.', '']);
  // incremental, not buffered: the first word arrived at least two gaps before the last one
  const content = ev.filter(e => e.data.choices?.[0]?.delta?.content);
  assert.ok(content.at(-1).at - content[0].at >= 2 * GAP - 40, `spread ${content.at(-1).at - content[0].at} ms`);
  assert.equal(seen.at(-1).stream, true);
  assert.deepEqual(seen.at(-1).stream_options, { include_usage: true });
  const tail = ev.at(-2).data;
  assert.deepEqual(tail.choices, []);
  assert.equal(tail.usage.prompt_tokens, 12);
  assert.equal(tail.usage.completion_tokens, 5);
  assert.equal(tail.usage.cost, Math.round((12 * 0.17 + 5 * 0.36) / 1e6 * 1e8) / 1e8);
  assert.match(tail.kif.stream, /^raw:/);
  assert.equal(tail.kif.warning, undefined, 'a pinned model carries no Auto warning');
  assert.deepEqual(tail.kif.gate, { passed: null, off: true });
  assert.equal(ev.at(-1).data, '[DONE]');
  const row = lastRow();
  assert.deepEqual([row.served_model, row.tokens_in, row.tokens_out, row.actual_usd, row.form_ok, row.saved_usd, row.cache_hit, row.gates],
    ['gpt-oss-20b', 12, 5, tail.usage.cost, 0, 0, 0, '{"gate":"off"}']);
  assert.match(row.route_reason, /gate off: raw token stream, no gate, no escalation, no cache/);
});

test('gate on (the default): a short answer is over before its opening is, so it is held whole, and the header and kif say so', async () => {
  const r = await ask('Say hello');
  assert.equal(r.headers.get('x-kif-stream'), 'buffered');
  const ev = await events(r);
  assert.equal(ev.filter(e => e.data.choices?.[0]?.delta?.content).length, 1, 'one content chunk: the whole answer');
  assert.match(ev.at(-2).data.kif.stream, /^buffered: the whole answer went through the quality gate/);
});

test('gate off is refused where it cannot be honoured: without stream, on another door, with an Idempotency-Key', async () => {
  const n = seen.length;
  const plain = await ask('Say hello', OFF, { stream: false });
  assert.equal(plain.status, 400);
  assert.match((await plain.json()).error.message, /send it with "stream": true/);
  const msgs = await post('/v1/messages', { model: 'kif/gpt-oss-20b', max_tokens: 50, stream: true, messages: [{ role: 'user', content: 'hi' }] }, OFF);
  assert.equal(msgs.status, 400);
  assert.match((await msgs.json()).error.message, /\/v1\/chat\/completions and \/v1\/responses only/);
  const idem = await ask('Say hello', { ...OFF, 'idempotency-key': 'k1' });
  assert.equal(idem.status, 400);
  assert.equal(seen.length, n, 'no upstream call for any of them');
});

test('gate off: an upstream 429 before any byte comes back as an ordinary error, not a stream', async () => {
  const r = await ask('LIMITED please', OFF);
  assert.equal(r.status, 429);
  assert.match(r.headers.get('content-type'), /application\/json/);
  assert.equal(r.headers.get('retry-after'), '3');
  const e = (await r.json()).error;
  assert.equal(e.code, 'rate_limited');
  assert.doesNotMatch(e.message, /SECRET/);
});

test('gate off: a drop mid-stream ends the stream with an error event, and the row is charged the held maximum', async () => {
  const r = await ask('MID_FAIL please', OFF, { max_tokens: 40 });
  const ev = await events(r);
  assert.deepEqual(ev.filter(e => e.data.choices?.length).map(e => e.data.choices[0].delta.content), ['Hello', ' there,']);
  assert.equal(ev.at(-1).data.error.code, 'upstream_unavailable');
  assert.match(ev.at(-1).data.error.message, /^upstream stopped mid-stream/);
  const row = lastRow();
  assert.match(row.route_reason, /provider sent no usage: charged the held maximum/);
  assert.ok(row.actual_usd > 0);
});

test('gate off keeps the strict cap: a hold the budget cannot cover stops it before any upstream call, and a no-usage stream is charged its hold', async () => {
  const pid = personId('st', 'cy');
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(pid, 'st', 'cy', 1e-9, Date.now());
  db.prepare('insert into keys (hash,team,created,person_id) values (?,?,?,?)').run(sha('kif_cy'), 'st', Date.now(), pid);
  const n = seen.length;
  const r = await post('/v1/chat/completions', { model: 'kif/gpt-oss-20b', stream: true, messages: [{ role: 'user', content: 'hi' }] }, OFF, 'kif_cy');
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error.code, 'quota_exceeded');
  assert.equal(seen.length, n);

  const cap = 0.01, pid2 = personId('st', 'di');
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(pid2, 'st', 'di', cap, Date.now());
  db.prepare('insert into keys (hash,team,created,person_id) values (?,?,?,?)').run(sha('kif_di'), 'st', Date.now(), pid2);
  const s = await post('/v1/chat/completions', { model: 'kif/gpt-oss-20b', stream: true, messages: [{ role: 'user', content: 'NO_USAGE hi' }] }, OFF, 'kif_di');
  await events(s);
  assert.equal(seen.at(-1).max_tokens, 4096, 'the budget bounded the output so the hold is a true maximum');
  const row = lastRow();
  assert.match(row.route_reason, /charged the held maximum/);
  assert.ok(row.actual_usd >= 4096 * 0.36 / 1e6, 'at least the output part of the worst case');
  assert.ok(row.actual_usd <= cap);
  assert.equal(db.prepare('select count(*) n from reservations where person_id=?').get(pid2).n, 0, 'hold released after the row');
});

// Responses SSE: "event: <type>\ndata: <json>" blocks, each with the time it reached the client
async function rEvents(r) {
  const out = [], dec = new TextDecoder();
  let buf = '';
  for await (const part of r.body) {
    buf += dec.decode(part, { stream: true });
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const ev = buf.slice(0, i); buf = buf.slice(i + 2);
      out.push({ at: Date.now(), ...JSON.parse(/^data: (.*)$/m.exec(ev)[1]), event: /^event: (.*)$/m.exec(ev)[1] });
    }
  }
  return out;
}
const { HEADER_PREFIX: HP, SLUG } = await import('../src/brand.js');
const respond = (input, headers, extra) => post('/v1/responses', { model: 'kif/gpt-oss-20b', stream: true, input, ...extra }, headers);

test('/v1/responses with the gate off: the model\'s own deltas as Responses events, as they arrive, with cost and a ledger row', async () => {
  const r = await respond('Say hello', { [HP + 'gate']: 'off' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get(HP + 'stream'), 'raw');
  assert.equal(r.headers.get(HP + 'gate'), 'off');
  const ev = await rEvents(r);
  assert.deepEqual(ev.map(e => e.event), ['response.created', 'response.in_progress', 'response.output_item.added', 'response.content_part.added',
    'response.output_text.delta', 'response.output_text.delta', 'response.output_text.delta',
    'response.output_text.done', 'response.content_part.done', 'response.output_item.done', 'response.completed']);
  assert.deepEqual(ev.map(e => e.sequence_number), ev.map((e, i) => i));
  const d = ev.filter(e => e.event === 'response.output_text.delta');
  assert.deepEqual(d.map(e => e.delta), ['Hello', ' there,', ' world.']);
  assert.ok(d.at(-1).at - d[0].at >= 2 * GAP - 40, `spread ${d.at(-1).at - d[0].at} ms: token by token, not buffered`);
  const done = ev.at(-1).response;
  assert.equal(done.status, 'completed');
  assert.equal(done.output[0].content[0].text, 'Hello there, world.');
  assert.deepEqual([done.usage.input_tokens, done.usage.output_tokens], [12, 5]);
  const row = lastRow();
  assert.equal(done.usage.cost, row.actual_usd);
  assert.equal(done[SLUG].cost_usd, row.actual_usd, 'the brand key carries the same block');
  assert.deepEqual([row.endpoint, row.form_ok, row.saved_usd, row.gates], ['responses', 0, 0, '{"gate":"off"}']);
  assert.match(row.route_reason, /gate off: raw token stream/);
});

test('/responses (no /v1) with the gate off: a streamed function call arrives as argument deltas, and the ledger keeps its tool trail', async () => {
  const tools = [{ type: 'function', name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } }];
  const r = await post('/responses', { model: 'kif/gpt-oss-20b', stream: true, input: 'TOOL_CALL weather in Paris?', tools }, { [HP + 'gate']: 'off' });
  assert.equal(r.status, 200);
  const ev = await rEvents(r);
  assert.deepEqual(ev.filter(e => e.event === 'response.function_call_arguments.delta').map(e => e.delta), ['{"city":', '"Paris"}']);
  assert.equal(ev.find(e => e.event === 'response.function_call_arguments.done').arguments, '{"city":"Paris"}');
  const out = ev.at(-1).response.output;
  assert.deepEqual(out.map(o => [o.type, o.call_id, o.name, o.arguments]), [['function_call', 'call_1', 'get_weather', '{"city":"Paris"}']]);
  assert.deepEqual(seen.at(-1).tools.map(t => t.function.name), ['get_weather'], 'the tool reached the model in chat shape');
  assert.deepEqual(JSON.parse(lastRow().tool_trail), { offered: ['get_weather'], called: [{ id: 'call_1', name: 'get_weather' }], results: [] });
});

test('chat completions with the gate off: a streamed tool call is in the ledger\'s tool trail too', async () => {
  const tools = [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } }];
  const ev = await events(await ask('TOOL_CALL weather?', { [HP + 'gate']: 'off' }, { tools }));
  assert.equal(ev.at(-1).data, '[DONE]');
  assert.deepEqual(JSON.parse(lastRow().tool_trail).called, [{ id: 'call_1', name: 'get_weather' }]);
});

test('Auto with the gate off is allowed, and says so unmissably: a warning header, a warning in the last chunk, verified 0 in the ledger', async () => {
  const r = await post('/v1/chat/completions', { model: 'kif/auto', stream: true, messages: [{ role: 'user', content: 'Say hello' }] }, { [HP + 'gate']: 'off' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get(HP + 'warning'), /^Auto routing with the gate off: .* was picked by the router, but no quality gate checked its answer/);
  const tail = (await events(r)).at(-2).data;
  assert.equal(tail[SLUG].warning, r.headers.get(HP + 'warning'));
  const row = lastRow();
  assert.deepEqual([row.form_ok, row.saved_usd], [0, 0]);
  assert.match(row.route_reason, /gate off: raw token stream/);
  const rr = await post('/v1/responses', { model: 'kif/auto', stream: true, input: 'Say hello' }, { [HP + 'gate']: 'off' });
  assert.match(rr.headers.get(HP + 'warning'), /^Auto routing with the gate off/);
  assert.match((await rEvents(rr)).at(-1).response[SLUG].warning, /^Auto routing with the gate off/);
});

test('the chat page and its module send and read only the brand\'s own header names, never the old ones', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['public/chat.html', 'public/assets/chat-send.js']) {
    const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /x-kif-|\.kif\b|\?\.kif\b/, f);
  }
  const page = await (await fetch(base + '/chat')).text();
  assert.match(page, new RegExp(`useSlug\\('${SLUG}'\\)`));
  assert.match(page, new RegExp(`'${HP}cost-by-tag'`));
});

test('/v1/responses with the gate off keeps the person budget: a hold the cap cannot cover stops it before any upstream call', async () => {
  const pid = personId('st', 'tight');
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(pid, 'st', 'tight', 1e-9, Date.now());
  db.prepare('insert into keys (hash,team,created,person_id) values (?,?,?,?)').run(sha('kif_tight_resp'), 'st', Date.now(), pid);
  const n = seen.length;
  const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', stream: true, input: 'Say hello', max_output_tokens: 50 }, { [HP + 'gate']: 'off' }, 'kif_tight_resp');
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error.code, 'quota_exceeded');
  assert.equal(seen.length, n, 'no upstream call');
  assert.equal(db.prepare('select count(*) n from reservations').get().n, 0);
});

test('a stop sequence split over two deltas ends the raw stream at the match and drops the provider; the row is an estimate, not 0', async () => {
  const t0 = Date.now(), ev = await events(await ask('Say hello', OFF, { stop: ['lo there'], max_tokens: 4000 }));
  assert.ok(Date.now() - t0 < 3 * GAP, 'the rest of the answer was not waited for');
  const ch = ev.filter(e => e.data.choices?.length).map(e => e.data.choices[0]);
  assert.equal(ch.map(c => c.delta.content ?? '').join(''), 'Hel');
  assert.deepEqual([ch.at(-1).finish_reason, ch.at(-1).stop_reason], ['stop', 'lo there']);
  assert.equal(seen.at(-1).stop, undefined);
  assert.equal(ev.at(-1).data, '[DONE]');
  const row = lastRow();
  assert.ok(row.actual_usd > 0 && row.actual_usd < 0.0001, `an estimate of what was sent, not the held maximum: ${row.actual_usd}`);
  assert.match(row.route_reason, /stop sequence/);
  const none = await events(await ask('Say hello', OFF, { stop: 'ld.END' }));
  assert.equal(none.filter(e => e.data.choices?.length).map(e => e.data.choices[0].delta.content ?? '').join(''), 'Hello there, world.', 'text held back for a possible match is not lost');
});

test('timeouts in a raw stream: a slow start may outlast the stall limit; no first output, a stall, and headers that never come each have their code', async () => {
  process.env.KIF_FIRST_OUTPUT_TIMEOUT_MS = '700';
  process.env.KIF_STALL_TIMEOUT_MS = '300';
  const failed = async text => (await events(await ask(text, OFF))).at(-1).data.error;
  try {
    const ok = await events(await ask('SLOW_START_450', OFF));
    assert.equal(ok.filter(e => e.data.choices?.length).map(e => e.data.choices[0].delta.content ?? '').join(''), 'Hello there, world.');
    assert.equal((await failed('SLOW_START_3000')).code, 'first_output_timeout');
    const e = await failed('STALL_3000');
    assert.deepEqual([e.code, e.type], ['stall_timeout', 'api_error']);
    assert.match(e.message, /0\.3 s/);
    const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', stream: true, input: 'STALL_3000' }, OFF);
    assert.match(await r.text(), /"code":"stall_timeout"/);
  } finally { delete process.env.KIF_FIRST_OUTPUT_TIMEOUT_MS; delete process.env.KIF_STALL_TIMEOUT_MS; }
});

test('an error the provider sends inside a stream ends it as an error, without its text', async () => {
  const ev = await events(await ask('ERROR_CHUNK', OFF)), { error } = ev.at(-1).data;
  assert.equal(error.code, 'upstream_unavailable');
  assert.doesNotMatch(JSON.stringify(ev), /SECRET/);
});

// ---- item 14: a broken stream must look broken to the official SDKs ----
const sdk = name => import(name).then(m => m.default, () => null); // dev dependencies: skipped without npm install
test('a stream cut after two pieces makes the OpenAI SDK throw, on chat and on Responses, instead of returning half an answer', async t => {
  const OpenAI = await sdk('openai');
  if (!OpenAI) return t.skip('openai is not installed');
  const c = new OpenAI({ baseURL: base + '/v1', apiKey: 'kif_stream_test', maxRetries: 0, defaultHeaders: OFF });
  const messages = [{ role: 'user', content: 'MID_FAIL' }], got = [];
  await assert.rejects(async () => { for await (const x of await c.chat.completions.create({ model: 'kif/gpt-oss-20b', stream: true, messages })) got.push(x.choices[0]?.delta?.content); }, /stopped mid-stream/);
  assert.deepEqual(got, ['Hello', ' there,'], 'what had arrived was delivered first');
  await assert.rejects(c.chat.completions.stream({ model: 'kif/gpt-oss-20b', messages }).finalChatCompletion(), /stopped mid-stream/);
  await assert.rejects(async () => { for await (const _ of await c.responses.create({ model: 'kif/gpt-oss-20b', stream: true, input: 'MID_FAIL' })); }, /stopped mid-stream/);
  await assert.rejects(c.responses.stream({ model: 'kif/gpt-oss-20b', input: 'MID_FAIL' }).finalResponse(), /stopped mid-stream/);
});

test('no [DONE] after an error, and a provider that closes politely in the middle of an answer is an error too', async () => {
  for (const text of ['MID_FAIL', 'SHORT_END']) {
    const ev = await events(await ask(text, OFF));
    assert.equal(ev.at(-1).data.error?.code, 'upstream_unavailable', text);
    assert.ok(!ev.some(e => e.data === '[DONE]'), text);
  }
});

test('gate off with x-kif-document: the file is made from the text that was streamed, and its link is in the last chunk', async () => {
  const ev = await events(await ask('Say hello', { ...OFF, 'x-kif-document': 'pdf' }));
  const d = ev.at(-2).data.kif.document;
  assert.equal(d.pages, 1); assert.equal((await fetch(d.url, { headers: { authorization: 'Bearer kif_stream_test' } })).status, 200);
});
