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
