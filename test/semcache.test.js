process.env.KIF_DB = ':memory:';
process.env.KIF_EMBED_URL = 'off'; // deterministic: built-in hashing embedder, no network
process.env.KIF_SEM_MIN = '0.82'; // matching by meaning is opt-in
import test from 'node:test';
import assert from 'node:assert/strict';
const { cacheable, cacheKey, lookup, store } = await import('../src/semcache.js');

const req = q => ({ messages: [{ role: 'system', content: 'support bot' }, { role: 'user', content: q }] });
const q = 'What is your refund policy for annual plans?';
const k = cacheKey(req(q), 'v1', 'team-a');
await store(k, q, { model: 'm', choices: [{ message: { content: 'prorated' } }] }, 'v1', 1000);

test('exact hit', async () => assert.equal((await lookup(k, q, 2000)).kind, 'exact'));

test('reworded question hits semantically', async () => {
  const h = await lookup(k, "What's the refund policy on annual plans?", 2000);
  assert.equal(h?.kind, 'semantic');
  assert.ok(h.score >= 0.82);
});

test('unrelated and near-but-different questions miss', async () => {
  assert.equal(await lookup(k, 'How long does shipping to Canada take?', 2000), null);
  assert.equal(await lookup(k, 'What is your refund policy for monthly plans?', 2000), null);
  const o = cacheKey(req('x'), 'v1', 'team-a');
  await store(o, 'Has order 12 shipped yet?', { model: 'm', choices: [] }, 'v1', 1000);
  assert.equal(await lookup(o, 'Has order 45 shipped yet?', 2000), null); // numbers differ: never a semantic hit
});

test('different data version or team misses', async () => {
  assert.notEqual(cacheKey(req(q), 'v2', 'team-a'), k);
  assert.notEqual(cacheKey(req(q), 'v1', 'team-b'), k);
  assert.equal(await lookup(cacheKey(req(q), 'v2', 'team-a'), q, 2000), null);
  assert.equal(await lookup(cacheKey(req(q), 'v1', 'team-b'), q, 2000), null);
});

test('entry older than 7 days misses', async () => {
  assert.equal(await lookup(k, q, 1000 + 7 * 24 * 3600 * 1000 + 1), null);
});

test('no data version means no cache', () => {
  assert.equal(cacheable(req(q), {}), false);
  assert.equal(cacheable(req(q), { dataVersion: 'v1' }), true);
});

test('without KIF_SEM_MIN only the same words hit, and the pairs table says why', async () => {
  delete process.env.KIF_SEM_MIN;
  try {
    assert.equal(await lookup(k, "What's the refund policy on annual plans?", 2000), null);
    assert.equal((await lookup(k, q, 2000)).kind, 'exact');
  } finally { process.env.KIF_SEM_MIN = '0.82'; }
  const { pairsTable } = await import('../scripts/eval.mjs');
  const rows = (await pairsTable()).split('\n\n')[0].match(/\| 0\.\d\d \| \d+ of 100 \| \d+ of 100 \|/g);
  assert.equal(rows.length, 18);
  assert.ok(rows.every(r => Number(/\| (\d+) of/.exec(r)[1]) > 1), 'no limit gets the built-in embedder to 1% wrong');
});
