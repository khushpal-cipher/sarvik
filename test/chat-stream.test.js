process.env.KIF_DB = ':memory:';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
process.env.KIF_EMBED_URL = 'off';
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
      if (i && raw.includes('ORDERED')) await until(i);
      res.write(chunk(i ? { content: p } : { role: 'assistant', content: p }));
      if (raw.includes('MID_FAIL') && i === 1) return setTimeout(() => res.destroy(), 50); // let the second delta flush first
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
