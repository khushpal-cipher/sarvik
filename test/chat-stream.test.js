process.env.KIF_DB = ':memory:';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
process.env.KIF_EMBED_URL = 'off';
import { say, OPEN } from './say.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// The chat page's own request and reply code (public/assets/chat-send.js) against a streaming stand-in upstream.
// Stand-in: stream:true -> three deltas, then usage; stream:false -> one chat.completion.
// ORDERED in the prompt: each delta after the first waits until the client says it has read the one before (read()),
// so "as they arrive" is proven by order and not by a clock: a buffered stream would never get its second delta.
const seen = [];
let got = 0, wake = () => {};
const read = () => { got++; wake(); };
const until = n => new Promise(r => { wake = () => { if (got >= n) r(); }; wake(); });
// plays: what the next calls answer, one function each, whatever the prompt says.
const plays = [];
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', async () => {
    const b = JSON.parse(raw);
    seen.push(b);
    if (plays.length) return plays.shift()(say(res, b), b);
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
      if (i && raw.includes('ORDERED')) await until(i);
      res.write(chunk(i ? { content: p } : { role: 'assistant', content: p }));
      if (raw.includes('MID_FAIL') && i === 1) return setTimeout(() => res.destroy(), 50); // let the second delta flush first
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
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(sha('kif_chat_stream'), 'st', Date.now());
const lastRow = () => db.prepare('select * from requests order by id desc limit 1').get();

const { request, readReply, useSlug } = await import('../public/assets/chat-send.js');
const { SLUG, HEADER_PREFIX } = await import('../src/brand.js');
useSlug(SLUG); // the page passes its slug the same way
const PINNED = 'kif/gpt-oss-20b', AUTO = 'kif/auto';
const send = async (opts, key = 'kif_chat_stream') => {
  const q = request({ key, messages: [{ role: 'user', content: opts.text ?? 'hello' }], chatId: opts.chatId ?? 'chat-t', ...opts });
  return { q, r: await fetch(base + '/v1/chat/completions', q.init) };
};
const sum = tag => db.prepare(`select count(*) n, sum(actual_usd) usd from requests where tags like ?`).get(`%"feature":"${tag}"%`);

test('pinned model, stream on: the page reads the model\'s own deltas as they arrive, with the reply cost and the chat total', { timeout: 20_000 }, async () => {
  got = 0;
  const { q, r } = await send({ model: PINNED, stream: true, chatId: 'chat-raw', text: 'ORDERED hello' });
  assert.equal(q.raw, true);
  assert.equal(q.init.headers[HEADER_PREFIX + 'gate'], 'off');
  assert.equal(JSON.parse(q.init.body).stream, true);
  const pieces = [];
  const rep = await readReply(r, d => { pieces.push(d); read(); });
  assert.equal(rep.mode, 'raw');
  assert.deepEqual(pieces, ['Hello', ' there,', ' world.'], 'each piece was sent only after the page had read the one before');
  assert.equal(rep.text, 'Hello there, world.');
  const row = lastRow();
  assert.equal(rep.cost, row.actual_usd, 'the reply cost is the ledger row');
  assert.ok(rep.cost > 0);
  assert.equal(JSON.parse(row.gates).gate, 'off');
  const t = rep.costByTag['feature=chat-raw'], s = sum('chat-raw');
  assert.deepEqual([t.requests, t.cost_usd], [1, s.usd]);
  const two = await readReply((await send({ model: PINNED, stream: true, chatId: 'chat-raw', text: 'again' })).r);
  assert.equal(two.costByTag['feature=chat-raw'].requests, 2, 'the chat total counts the streamed replies');
  assert.equal(two.costByTag['feature=chat-raw'].cost_usd, sum('chat-raw').usd);
});

test('Auto stays buffered even with stream on: the gate runs, and the reply says so', async () => {
  const n = seen.length;
  const { q, r } = await send({ model: AUTO, stream: true, chatId: 'chat-auto' });
  assert.equal(q.raw, false);
  assert.equal(q.init.headers[HEADER_PREFIX + 'gate'], undefined);
  assert.equal(JSON.parse(q.init.body).stream, undefined);
  const rep = await readReply(r);
  assert.equal(rep.mode, 'buffered');
  assert.equal(rep.text, 'Hello there, world.');
  assert.ok(!seen.at(-1).stream, 'the upstream call was not streamed');
  assert.ok(seen.length > n);
  assert.notEqual(JSON.parse(lastRow().gates).gate, 'off', 'the quality gate ran');
  assert.equal(rep.cost, lastRow().actual_usd);
  assert.equal(rep.costByTag['feature=chat-auto'].requests, 1);
});

test('a pinned model with stream off is buffered too', async () => {
  const rep = await readReply((await send({ model: PINNED, chatId: 'chat-off' })).r);
  assert.equal(rep.mode, 'buffered');
  assert.equal(rep.costByTag['feature=chat-off'].cost_usd, sum('chat-off').usd);
});

test('a streamed reply still respects the person budget: refused before any upstream call, nothing charged', async () => {
  const pid = personId('st', 'chat-cap');
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(pid, 'st', 'chat-cap', 1e-9, Date.now());
  db.prepare('insert into keys (hash,team,created,person_id) values (?,?,?,?)').run(sha('kif_chat_cap'), 'st', Date.now(), pid);
  const n = seen.length, rows = db.prepare('select count(*) n from requests').get().n;
  const { r } = await send({ model: PINNED, stream: true, chatId: 'chat-cap' }, 'kif_chat_cap');
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error.code, 'quota_exceeded');
  assert.equal(seen.length, n, 'no upstream call');
  assert.equal(db.prepare('select count(*) n from requests').get().n, rows, 'no row: nothing was spent');
  assert.equal(db.prepare('select count(*) n from reservations where person_id=?').get(pid).n, 0);
});

test('the page loads the module from /assets with a JavaScript type, and the chat page imports it', async () => {
  const r = await fetch(base + '/assets/chat-send.js');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/javascript/);
  const page = await (await fetch(base + '/chat')).text();
  assert.match(page, /<script type="module">\s*import \{[^}]*\breadReply\b[^}]*\} from '\/assets\/chat-send.js'/);
  assert.match(page, /id="stream" disabled/);
});

// ---- the checked stream: the rule (P1), live text (9), keep-alive (13) ----
const { RULE } = await import('../src/live.js');
const live = (body, headers = {}, key = 'kif_chat_stream') => fetch(base + '/v1/chat/completions', { method: 'POST',
  headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model: PINNED, stream: true, messages: [{ role: 'user', content: 'Tell me about ports.' }], ...body }) });
// every data event in order; onText is called with each piece of text as it is read
async function drain(r, onText = () => {}) {
  const out = [], dec = new TextDecoder();
  let buf = '';
  for await (const part of r.body) {
    buf += dec.decode(part, { stream: true });
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (line.startsWith(':')) { out.push({ comment: line }); continue; }
      const e = line.slice(6) === '[DONE]' ? { done: true } : JSON.parse(line.slice(6));
      out.push(e);
      if (e.choices?.[0]?.delta?.content) onText(e.choices[0].delta.content);
    }
  }
  const text = out.map(e => e.choices?.[0]?.delta?.content ?? '').join(''), kif = out.findLast(e => e.kif)?.kif;
  return { out, text, kif, mode: r.headers.get('x-kif-stream'), pieces: out.filter(e => e.choices?.[0]?.delta?.content).length };
}
const REFUSE = "I'm sorry, but I can't help with that. ";
const TOOLS = [{ type: 'function', function: { name: 'look', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } } }];
const callTool = (name, args) => ({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name, arguments: args } }] });

test('the documented rule: what is held, what is live, and whether a bad opening or a bad ending still reaches the next model', async () => {
  const good = { text: p => { p.text(OPEN + 'fine.'); p.end(); }, short: p => { p.text('All fine.'); p.end(); }, tools: p => { p.delta(callTool('look', '{"q":"x"}')); p.end('tool_calls'); },
    json: p => p.whole({ content: '{"ok":true}' }), strict: p => p.whole({ content: OPEN }), off: p => { p.text(OPEN); p.end(); } };
  const badOpening = { text: p => { p.text(REFUSE + OPEN); p.text('never read'); p.end(); }, short: p => { p.text(REFUSE); p.end(); }, tools: p => { p.delta(callTool('nope', '{}')); p.end('tool_calls'); },
    json: p => p.whole({ content: 'not json' }), strict: p => p.whole({ content: REFUSE }), off: p => { p.text(REFUSE + OPEN); p.end(); } };
  const badEnding = { text: p => { p.text(OPEN); p.text('and then'); p.end('length'); }, short: p => { p.text('All fi'); p.end('length'); }, tools: p => { p.delta(callTool('look', '{"q":')); p.end('tool_calls'); },
    json: p => p.whole({ content: '{"ok":' }), strict: p => p.whole({ content: OPEN }, 'length'), off: p => { p.text(OPEN); p.end('length'); } };
  const more = { tools: { tools: TOOLS }, json: { response_format: { type: 'json_object' } } }, gate = { strict: { 'x-kif-gate': 'strict' }, off: { 'x-kif-gate': 'off' } };
  const seenRule = [];
  for (const { id, answer } of RULE) {
    const run = async first => {
      plays.push(first[id], good[id]);
      const n = seen.length, d = await drain(await live(more[id], gate[id]));
      const climbed = seen.length - n === 2;
      plays.length = 0;
      return { d, what: climbed ? 'next model' : d.kif.gate.passed === false ? 'reported' : 'not checked' };
    };
    const o = await run(badOpening), e = await run(badEnding);
    if (o.what === 'next model') { assert.doesNotMatch(o.d.text, /sorry/, id); assert.equal(o.d.kif.gate.passed, true, id); }
    seenRule.push({ id, answer, sent: o.d.mode === 'buffered' ? 'held' : id === 'off' ? 'live' : 'live after its opening', opening: o.what, ending: e.what });
  }
  assert.deepEqual(seenRule, RULE);
  const docs = await (await fetch(base + '/docs/streaming')).text(), { readFileSync } = await import('node:fs');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const r of RULE) {
    assert.ok(docs.includes(`<tr><td>${r.answer}</td><td>${r.sent}</td><td>${r.opening}</td><td>${r.ending}</td></tr>`), `docs: ${r.id}`);
    assert.ok(readme.includes(`| ${r.answer} | ${r.sent} | ${r.opening} | ${r.ending} |`), `README: ${r.id}`);
  }
});

test('checked text is live: the second piece is read before the fifth is sent, and the last event carries usage, cost and the verdict', { timeout: 20_000 }, async () => {
  got = 0;
  let before5;
  plays.push(async p => { for (let i = 1; i <= 5; i++) { if (i === 5) { await until(2); before5 = got; } p.text(i === 1 ? OPEN : ['Mail listens on twenty-five.', 'Web pages use eighty.', 'Secure pages took 443.', 'Names are looked up on 53.'][i - 2] + ' '); await new Promise(r => setTimeout(r, 80)); } p.end(); });
  const d = await drain(await live(), read);
  assert.ok(before5 >= 2);
  assert.deepEqual([d.mode, d.pieces], ['live', 5]);
  assert.match(d.kif.stream, /^live:/);
  assert.equal(d.kif.gate.passed, true);
  assert.deepEqual(d.out.at(-1), { done: true });
  const tail = d.out.at(-2), row = lastRow();
  assert.deepEqual([tail.usage.prompt_tokens, tail.usage.completion_tokens, tail.usage.cost], [12, 5, row.actual_usd]);
  assert.deepEqual([row.form_ok, row.tokens_in, row.served_model], [1, 12, 'gpt-oss-20b']);
  assert.deepEqual([row.correct_checked, row.saved_usd], [0, 0]);
});

test('a bad opening whose next models all fail still gives the caller that answer, held whole and marked as failed', async () => {
  plays.push(p => { p.text(REFUSE + OPEN); p.text('End.'); p.end(); }, ...Array(20).fill(p => { p.res.writeHead(429, { 'content-type': 'application/json' }); p.res.end('{"error":{"message":"x"}}'); }));
  const d = await drain(await live());
  plays.length = 0;
  assert.deepEqual([d.mode, d.text], ['buffered', REFUSE + OPEN + 'End.']);
  assert.deepEqual([d.kif.gate.passed, lastRow().form_ok, d.kif.cost_estimated], [false, 0, undefined]);
});

test('a slow opening is released after 1.5 seconds, not kept until 200 characters', { timeout: 20_000 }, async () => {
  got = 0;
  let waited;
  plays.push(async p => { const t = Date.now(); p.text('Ports are'); await until(1); waited = Date.now() - t; p.text(' doors.'); p.end(); });
  const d = await drain(await live(), read);
  assert.ok(waited >= 1400, `released after ${waited} ms`);
  assert.deepEqual([d.mode, d.text], ['live', 'Ports are doors.']);
});

test('an empty first model, or one that breaks before its opening is out, climbs before any byte; the call it made is still charged', async () => {
  plays.push(p => p.end(), p => { p.text(OPEN); p.end(); });
  let d = await drain(await live());
  assert.deepEqual([d.text, d.kif.served_by.model, d.kif.gate.escalations], [OPEN, 'qwen3.8-27b', 1]);
  assert.equal(JSON.parse(lastRow().attempts).length, 2);
  plays.push(p => { p.text('Ports'); setTimeout(p.cut, 30); }, p => { p.text(OPEN); p.end(); });
  d = await drain(await live());
  assert.equal(d.text, OPEN);
  const [first] = JSON.parse(lastRow().attempts);
  assert.ok(first.usd > 0, 'what the broken call had used is counted, as an estimate');
  assert.equal(d.kif.cost_estimated, true);
});

test('a bad ending after the first byte is reported in the last event and recorded verified 0, saved 0', async () => {
  plays.push(p => { p.text(OPEN); p.text('and then'); p.end('length'); });
  const n = seen.length, d = await drain(await live());
  assert.equal(seen.length, n + 1, 'no second model once a byte is out');
  assert.deepEqual([d.kif.gate.passed, d.kif.gate.late, d.kif.saved_usd], [false, true, 0]);
  assert.match(d.kif.gate.reason, /truncated/);
  assert.equal(d.out.at(-2).kif.gate.passed, false, 'the last event before [DONE]');
  const row = lastRow();
  assert.deepEqual([row.form_ok, row.saved_usd, row.gate_failed], [0, 0, 1]);
});

test('tool calls after live text are sent whole, once complete, even when they turn out bad', async () => {
  plays.push(p => { p.text(OPEN); p.delta(callTool('look', '{"q":')); p.delta({ tool_calls: [{ index: 0, function: { arguments: '"dns"}' } }] }); p.end('tool_calls'); });
  const d = await drain(await live({ tools: TOOLS })), calls = d.out.flatMap(e => e.choices?.[0]?.delta?.tool_calls ?? []);
  assert.deepEqual(calls.map(c => c.function), [{ name: 'look', arguments: '{"q":"dns"}' }], 'one piece, not two');
  assert.equal(d.kif.gate.passed, true);
  assert.deepEqual(JSON.parse(lastRow().tool_trail).called, [{ id: 'c1', name: 'look' }]);
});

test('live text ends at a stop sequence split over two pieces: nothing of it leaks, the provider is dropped, the cost is an estimate', async () => {
  let closed;
  plays.push(async p => { p.res.on('close', () => { closed = true; }); p.text(OPEN + 'Then ST'); await new Promise(r => setTimeout(r, 40)); p.text('OP and more'); await new Promise(r => setTimeout(r, 400)); p.text('too late'); p.end(); });
  const d = await drain(await live({ stop: ['STOP'] })), last = d.out.findLast(e => e.choices?.length).choices[0];
  assert.equal(d.text, OPEN + 'Then ');
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual([last.finish_reason, last.stop_reason, closed], ['stop', 'STOP', true]);
  assert.equal(d.kif.cost_estimated, true);
  assert.ok(lastRow().actual_usd > 0);
  assert.equal(lastRow().tokens_est, null, 'an estimate never teaches the token counter');
});

test('a stream that breaks after its first byte ends in an error event with no [DONE], and is charged and unverified', async () => {
  plays.push(p => { p.text(OPEN); setTimeout(p.cut, 40); });
  const n = seen.length, d = await drain(await live());
  assert.equal(seen.length, n + 1);
  assert.equal(d.out.at(-1).error.code, 'upstream_unavailable');
  const row = lastRow();
  assert.deepEqual([row.form_ok, row.served_model], [0, 'gpt-oss-20b']);
  assert.ok(row.actual_usd > 0);
});

test('a person at the edge of their budget: a bad opening is not swapped for a call they cannot pay, and a broken call counts as its maximum', async () => {
  const pid = personId('st', 'edge');
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(pid, 'st', 'edge', 0.0003, Date.now());
  db.prepare('insert into keys (hash,team,created,person_id) values (?,?,?,?)').run(sha('kif_edge'), 'st', Date.now(), pid);
  plays.push(p => { p.text(REFUSE + OPEN); p.end(); });
  const n = seen.length, d = await drain(await live({ max_tokens: 400 }, {}, 'kif_edge'));
  assert.equal(seen.length, n + 1);
  assert.match(d.text, /^I'm sorry/, 'the only answer there is');
  assert.equal(d.kif.gate.passed, false);
  plays.push(p => { p.text(OPEN); setTimeout(p.cut, 40); });
  await drain(await live({ max_tokens: 400 }, {}, 'kif_edge'));
  assert.ok(lastRow().actual_usd >= 400 * 0.36 / 1e6);
  assert.equal(db.prepare('select count(*) n from reservations where person_id=?').get(pid).n, 0);
});

test('a live answer is cached, and replayed whole under its Idempotency-Key', async () => {
  plays.push(p => { p.text(OPEN); p.end(); });
  const hd = { 'idempotency-key': 'live-1', 'x-kif-data-version': 'v1' }, a = await drain(await live({}, hd)), n = seen.length;
  const b = await drain(await live({}, hd)), c = await drain(await live({}, { 'x-kif-data-version': 'v1' }));
  assert.deepEqual([a.mode, b.mode, c.mode], ['live', 'buffered', 'buffered']);
  assert.deepEqual([b.text, c.text, c.kif.cache.hit], [OPEN, OPEN, true]);
  assert.equal(seen.length, n);
});

test('a client that hangs up in the middle does not hurt the gateway, and the row is still written', async () => {
  const rows = db.prepare('select count(*) n from requests').get().n, ac = new AbortController();
  plays.push(async p => { p.text(OPEN); await new Promise(r => setTimeout(r, 150)); p.text('more'); p.end(); });
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', signal: ac.signal, headers: { authorization: 'Bearer kif_chat_stream', 'content-type': 'application/json' }, body: JSON.stringify({ model: PINNED, stream: true, messages: [{ role: 'user', content: 'x' }] }) });
  assert.equal(r.status, 200);
  ac.abort();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(db.prepare('select count(*) n from requests').get().n, rows + 1);
  assert.equal((await fetch(base + '/health')).status, 200);
});

test('a quiet stream says it is alive, the OpenAI SDK still reads the answer, and a failure after that travels as an event', async t => {
  process.env.KIF_KEEPALIVE_MS = '50';
  const slow = ms => new Promise(r => setTimeout(r, ms));
  try {
    plays.push(async p => { await slow(260); p.text('All fine.'); p.end(); });
    const d = await drain(await live()), alive = d.out.filter(e => e.comment === ': keep-alive').length;
    assert.ok(alive >= 3, `${alive} keep-alives`);
    assert.equal(d.text, 'All fine.');
    assert.match(d.kif.stream, /^buffered:/);
    plays.push(...Array(9).fill(async p => { await slow(130); p.res.writeHead(400, { 'content-type': 'application/json' }); p.res.end('{"error":{"message":"SECRET","param":"x"}}'); }));
    const r = await live(), bad = await drain(r);
    plays.length = 0;
    assert.equal(r.status, 200);
    assert.equal(bad.out.at(-1).error.code, 'invalid_request');
    assert.doesNotMatch(JSON.stringify(bad.out), /SECRET/);
    const OpenAI = await import('openai').then(m => m.default, () => null);
    if (!OpenAI) return t.skip('openai is not installed');
    plays.push(async p => { await slow(260); p.text(OPEN); await slow(200); p.text('End.'); p.end(); });
    const c = new OpenAI({ baseURL: base + '/v1', apiKey: 'kif_chat_stream', maxRetries: 0 });
    const f = await c.chat.completions.stream({ model: PINNED, messages: [{ role: 'user', content: 'x' }] }).finalChatCompletion();
    assert.equal(f.choices[0].message.content, OPEN + 'End.');
  } finally { delete process.env.KIF_KEEPALIVE_MS; }
});
