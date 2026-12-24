// Concurrency: identical requests share one upstream call (no stampede, nobody billed twice);
// different requests each get their own call and their own correct ledger row.
import { base, chat, close, addKey, bodies, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

test.after(close);
const rows = prefix => db.prepare("select * from requests where correlation_id like ? order by id").all(prefix + '%');

test('25 simultaneous identical requests: one upstream call, 25 x 200 with one answer, 1 priced row + 24 cache hits', async () => {
  const key = addKey('kif_conc_same', 'conc');
  const before = bodies.length;
  const q = { model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: 'SLEEP_300 REPLY_shared-answer What is the SLA?' }] };
  const res = await Promise.all(Array.from({ length: 25 }, (_, i) =>
    chat(q, { 'x-kif-data-version': 'kb-1', 'x-correlation-id': `same-${i}` }, key)));
  assert.deepEqual(res.map(r => r.status), Array(25).fill(200));
  const answers = new Set(await Promise.all(res.map(async r => (await r.json()).choices[0].message.content)));
  assert.deepEqual([...answers], ['Here it is: shared-answer']);
  assert.equal(bodies.length - before, 1, 'exactly one upstream call');
  const r = rows('same-');
  assert.equal(r.length, 25);
  assert.equal(r.filter(x => !x.cache_hit && x.actual_usd > 0).length, 1, 'one priced upstream row');
  assert.equal(r.filter(x => x.cache_hit && x.actual_usd === 0).length, 24, '24 cache hits at $0');
});

test('25 simultaneous different requests: 25 upstream calls, 25 correct rows, no interleaving', async () => {
  const key = addKey('kif_conc_diff', 'conc2');
  const before = bodies.length;
  const res = await Promise.all(Array.from({ length: 25 }, (_, i) => chat({ model: 'kif/gpt-oss-20b',
    messages: [{ role: 'user', content: `SLEEP_${50 + (i % 5) * 40} REPLY_answer-${i} question ${i}` }] },
    { 'x-kif-data-version': 'kb-1', 'x-correlation-id': `diff-${i}` }, key)));
  const got = await Promise.all(res.map(r => r.json()));
  got.forEach((b, i) => {
    assert.equal(b.choices[0].message.content, `Here it is: answer-${i}`, `response ${i} got its own answer`);
    assert.equal(b.kif.correlation_id, `diff-${i}`);
  });
  assert.equal(bodies.length - before, 25);
  const r = rows('diff-');
  assert.equal(r.length, 25);
  assert.deepEqual(new Set(r.map(x => x.correlation_id)), new Set(got.map((_, i) => `diff-${i}`)));
  assert.ok(r.every(x => !x.cache_hit && x.actual_usd > 0 && x.tokens_in === 100 && x.tokens_out === 50), 'every row whole and priced');
});

// ---- item 43: calls running at the same moment, per key ----
const gate = async (n, f) => { process.env.KIF_CONCURRENCY = n; try { return await f(); } finally { delete process.env.KIF_CONCURRENCY; } };
const slow = (key, text = 'SLEEP_400 slow', extra = {}) => chat({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: text }], ...extra }, {}, key);

test('limit 2, three calls at once: one 429 with Retry-After 1, no model call for it, and the next call works', () => gate('2', async () => {
  const key = addKey('kif_conc_cap', 'cap2'), other = addKey('kif_conc_cap_other', 'cap2'), before = bodies.length;
  const [rs, free] = await Promise.all([Promise.all([1, 2, 3].map(i => slow(key, `SLEEP_400 slow ${i}`))), slow(other, 'SLEEP_400 another key')]);
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 200, 429]);
  const no = rs.find(r => r.status === 429);
  assert.equal(no.headers.get('retry-after'), '1');
  const e = (await no.json()).error;
  assert.equal(e.code, 'too_many_concurrent');
  assert.match(e.message, /2 calls/);
  assert.equal(free.status, 200, 'another key has its own count');
  assert.equal(bodies.length - before, 3, 'the refused call reached no model');
  for (const r of rs) if (r.status === 200) await r.text();
  assert.equal((await slow(key, 'fourth')).status, 200);
}));

test('the slot comes back after an error, a stream, and a client that hung up; /mcp shares the count', () => gate('1', async () => {
  const key = addKey('kif_conc_slot', 'cap1');
  assert.equal((await chat({ messages: [] }, {}, key)).status, 400);
  assert.equal((await slow(key, 'ERROR_500_ALL')).status, 502);
  assert.match(await (await slow(key, 'streamed', { stream: true })).text(), /\[DONE\]/);
  const ac = new AbortController();
  const left = fetch(base + '/v1/chat/completions', { method: 'POST', signal: ac.signal, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: 'SLEEP_3000 leaves early' }] }) }).catch(e => e);
  await new Promise(r => setTimeout(r, 150));
  assert.equal((await slow(key, 'while it runs')).status, 429);
  const mcp = await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
  assert.equal(mcp.status, 429);
  ac.abort(); await left;
  await new Promise(r => setTimeout(r, 100)); // well before the 3 s answer
  assert.equal((await slow(key, 'after the hang-up')).status, 200);
}));
