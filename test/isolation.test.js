// Cache isolation: the cache key includes the customer (team). B never gets A's stored answer, exact or semantic,
// in the semantic cache (sem_cache) or the older exact/near cache table (cache).
import { chat, close, addKey, bodies, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheKey, lookup as oldLookup, store as oldStore } from '../src/cache.js';

test.after(close);
const A = addKey('kif_iso_a', 'customer-a'), B = addKey('kif_iso_b', 'customer-b');
const q = text => ({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: text }] });
const H = { 'x-kif-data-version': 'kb-iso' };
const Q1 = 'How do I get a refund for my annual plan?', Q2 = 'How do I get refunds for my annual plan?';

test('sem_cache: A caches; identical and similar questions from B are misses and never see A\'s answer', async () => {
  await chat(q(Q1), H, A);
  // mark A's stored answer, so any leak to B is visible
  db.prepare("update sem_cache set response = json_set(response, '$.choices[0].message.content', 'A-ONLY-ANSWER') where last_user=?").run(Q1);
  const a = await (await chat(q(Q1), H, A)).json();
  assert.equal(a.kif.cache.hit, true);
  assert.equal(a.choices[0].message.content, 'A-ONLY-ANSWER', 'A is served from its own cache');
  const aSem = await (await chat(q(Q2), H, A)).json();
  assert.deepEqual([aSem.kif.cache.hit, aSem.kif.cache.kind], [true, 'semantic'], 'the semantic path works for A');

  for (const [i, text] of [Q1, Q2].entries()) { // a fresh customer B per question, so B's own cache cannot answer
    const before = bodies.length;
    const b = await (await chat(q(text), H, i ? addKey('kif_iso_b2', 'customer-b2') : B)).json();
    assert.equal(b.kif.cache.hit, false, `B: "${text}" is a miss`);
    assert.notEqual(b.choices[0].message.content, 'A-ONLY-ANSWER');
    assert.equal(bodies.length, before + 1, 'B went to the model');
  }
});

test('the older cache table: a different team is a different key, exact and near lookups both miss', () => {
  const body = q(Q1);
  const ka = cacheKey(body, 'kb-iso', 'customer-a'), kb = cacheKey(body, 'kb-iso', 'customer-b');
  assert.notEqual(ka, kb);
  oldStore(ka, Q1, { secret: 'A-ONLY-ANSWER' }, 'kb-iso');
  assert.equal(oldLookup(ka, Q1).kind, 'exact');
  assert.equal(oldLookup(kb, Q1), null, 'exact: miss for B');
  assert.equal(oldLookup(kb, Q2), null, 'near: miss for B');
  assert.equal(cacheKey(body, 'kb-iso', null) === ka, false, 'no team is not a wildcard');
});
