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
await new Promise(r => upstream.listen(0, r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { personId } = await import('../src/ledger.js');
const app = createApp();
await new Promise(r => app.listen(0, r));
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
  assert.deepEqual(tail.kif.gate, { passed: null, off: true });
  assert.equal(ev.at(-1).data, '[DONE]');
  const row = lastRow();
  assert.deepEqual([row.served_model, row.tokens_in, row.tokens_out, row.actual_usd, row.verified, row.saved_usd, row.cache_hit, row.gates],
    ['gpt-oss-20b', 12, 5, tail.usage.cost, 0, 0, 0, '{"gate":"off"}']);
  assert.match(row.route_reason, /gate off: raw token stream, no gate, no escalation, no cache/);
});

test('gate on (the default): the stream is buffered and says so in the header and in kif', async () => {
  const r = await ask('Say hello');
  assert.equal(r.headers.get('x-kif-stream'), 'buffered');
  const ev = await events(r);
  assert.equal(ev.filter(e => e.data.choices?.[0]?.delta?.content).length, 1, 'one content chunk: the whole answer');
  assert.match(ev.at(-2).data.kif.stream, /^buffered: the quality gate needs the whole answer first/);
  assert.equal(seen.at(-1).stream, false, 'upstream was asked for the whole answer');
});

test('gate off is refused where it cannot be honoured: without stream, on another door, with an Idempotency-Key', async () => {
  const n = seen.length;
  const plain = await ask('Say hello', OFF, { stream: false });
  assert.equal(plain.status, 400);
  assert.match((await plain.json()).error.message, /send it with "stream": true/);
  const msgs = await post('/v1/messages', { model: 'kif/gpt-oss-20b', max_tokens: 50, stream: true, messages: [{ role: 'user', content: 'hi' }] }, OFF);
  assert.equal(msgs.status, 400);
  assert.match((await msgs.json()).error.message, /\/v1\/chat\/completions only/);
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
  assert.equal(ev.at(-2).data.error.code, 'upstream_unavailable');
  assert.match(ev.at(-2).data.error.message, /^upstream stopped mid-stream/);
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
