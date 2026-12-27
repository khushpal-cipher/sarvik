process.env.KIF_DB = ':memory:';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
process.env.KIF_EMBED_URL = 'off';
process.env.KIF_ADMIN_KEY = 'admin-secret';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

// Stand-in upstream. It reports prompt_tokens as chars/4 of what it actually received, so "after" is what reached
// it. It answers from the refund line if that line reached it; EMPTY_ON_20B makes gpt-oss-20b answer empty (gate
// fails, the ladder climbs); EMPTY_ALL makes every model answer empty.
const seen = [];
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => {
    const b = JSON.parse(raw), text = b.messages.map(m => m.content ?? '').join('\n');
    seen.push({ model: b.model, chars: text.length, text });
    const empty = raw.includes('EMPTY_ALL') || (raw.includes('EMPTY_ON_20B') && b.model === 'gpt-oss-20b');
    const content = empty ? '' : /refund window is 30 days/.test(text) ? 'The refund window for order KIF-12 is 30 days from delivery.' : 'I do not know.';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: Math.ceil(text.length / 4), completion_tokens: 20 } }));
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.close(); upstream.close(); });
const KEY = 'kif_compress_test';
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'comp', Date.now());

const LONG = JSON.parse(readFileSync(new URL('./fixtures/compress/long-chat.json', import.meta.url))).messages;
const withLast = text => [...LONG.slice(0, -1), { role: 'user', content: text }];
const ask = (messages, headers = {}, extra = {}) => fetch(base + '/v1/chat/completions', { method: 'POST',
  headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages, ...extra }) });
const ON = { 'x-kif-compress': '1', 'x-kif-data-version': 'kb-1' };
const ON2 = { ...ON, 'x-kif-data-version': 'kb-2' }; // a key the uncompressed run did not cache
const lastRow = () => db.prepare('select * from requests order by id desc limit 1').get();

test('off unless asked: a long chat with no compress header goes up whole and has no compression row', async () => {
  const r = await ask(LONG, { 'x-kif-data-version': 'kb-1' });
  assert.equal(r.status, 200);
  assert.equal(seen.at(-1).chars, LONG.reduce((n, m) => n + m.content.length, 0) + LONG.length - 1);
  assert.equal(lastRow().compression, null);
});

test('asked, but freshness not proven or an agent/tool call: never compressed, and the reason is logged', async () => {
  await ask(withLast('Refund window for KIF-12, please?'), { 'x-kif-compress': '1' });
  assert.equal(JSON.parse(lastRow().features).compress.skipped, 'freshness not proven (no x-kif-data-version)');
  assert.equal(lastRow().compression, null);
  await ask(withLast('Refund window for KIF-12? Use a tool.'), ON, { tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] });
  assert.equal(JSON.parse(lastRow().features).compress.skipped, 'agent or tool call');
  assert.equal(lastRow().compression, null);
});

test('compressed: fewer tokens reach the model, the gate passes, and the row shows before, after, saving and net', async () => {
  const r = await ask(LONG, ON2), j = await r.json();
  assert.equal(r.status, 200);
  assert.match(j.choices[0].message.content, /30 days/, 'the relevant passage survived');
  const c = JSON.parse(lastRow().compression);
  assert.equal(c.after_tokens, Math.ceil(seen.at(-1).chars / 4), 'after is what the provider counted');
  assert.ok(c.before_tokens_est > c.after_tokens * 1.5, `before ${c.before_tokens_est} vs after ${c.after_tokens}`);
  assert.deepEqual([c.gate, c.escalations, c.outcome], ['pass', 0, 'saved']);
  assert.ok(c.saved_usd_est > 0);
  assert.equal(c.net_usd, c.saved_usd_est);
  // priced at the model that ran: dropped tokens times gpt-oss-20b's input price
  assert.equal(c.saved_usd_est, Math.round(c.dropped_tokens_est * 0.17 / 1e6 * 1e8) / 1e8);
  assert.deepEqual(j.kif.compression, c);
});

test('a compression whose first answer fails its gate is charged the failed rung, and shows as a loss if that outweighs it', async () => {
  const r = await ask(withLast('EMPTY_ON_20B What is the refund window for order KIF-12?'), ON);
  assert.equal(r.status, 200);
  const c = JSON.parse(lastRow().compression);
  assert.equal(c.escalations, 1);
  assert.ok(c.failed_rungs_usd > 0);
  assert.equal(c.net_usd, Math.round((c.saved_usd_est - c.failed_rungs_usd) * 1e8) / 1e8);
  assert.equal(c.outcome, c.net_usd > 0 ? 'saved' : 'loss');
});

test('a compressed request that ends failing its gate is a loss of its whole cost', async () => {
  await ask(withLast('EMPTY_ALL What is the refund window for order KIF-12?'), ON);
  const row = lastRow(), c = JSON.parse(row.compression);
  assert.deepEqual([c.gate, c.outcome], ['fail', 'loss']);
  assert.equal(c.net_usd, -row.actual_usd);
});

test('the dashboard reports three levers; routing and cache make up total saved, compression stands apart', async () => {
  await ask(LONG, ON2); // the same compressed request again: a cache hit, which is the cache lever, not compression
  assert.equal(lastRow().cache_hit, 1);
  assert.equal(lastRow().compression, null);
  const s = await (await fetch(base + '/api/stats', { headers: { 'x-admin-key': 'admin-secret' } })).json();
  const L = s.levers;
  assert.ok(Math.abs(L.routing_usd + L.cache_usd - s.totals.saved_usd) < 1e-9, 'routing + cache = total saved');
  assert.equal(L.compression.requests, 3);
  assert.equal(L.compression.losses, s.compressed.filter(r => JSON.parse(r.compression).outcome === 'loss').length);
  const net = s.compressed.reduce((n, r) => n + JSON.parse(r.compression).net_usd, 0);
  assert.ok(Math.abs(L.compression.net_usd_est - net) < 1e-8);
});
