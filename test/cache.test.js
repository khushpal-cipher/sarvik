process.env.KIF_DB = ':memory:';
import test from 'node:test';
import assert from 'node:assert/strict';
const { cacheable, cacheKey, lookup, store, lastUser } = await import('../src/semcache.js');

const req = (q, extra = {}) => ({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: q }], ...extra });

test('freshness rule: needs data version and no tools', () => {
  assert.equal(cacheable(req('hi'), {}), false);
  assert.equal(cacheable(req('hi'), { dataVersion: 'v1' }), true);
  assert.equal(cacheable(req('hi', { tools: [{}] }), { dataVersion: 'v1' }), false);
});

test('exact hit; another wording, another version, another team and an old answer miss', async () => {
  const q = 'what is your refund policy for annual plans bought last month';
  const k = cacheKey(req(q), 'v1');
  await store(k, q, { model: 'm', choices: [] }, 'v1', 1000);
  assert.equal((await lookup(k, q, 2000)).kind, 'exact');
  assert.equal(await lookup(k, q + ' please', 2000), null);
  assert.equal(await lookup(k, 'completely different question about shipping times and costs', 2000), null);
  assert.notEqual(cacheKey(req(q), 'v2'), k);
  assert.notEqual(cacheKey(req(q), 'v1', 'team-a'), cacheKey(req(q), 'v1', 'team-b')); // no cross-tenant hits
  assert.equal(await lookup(k, q, 1000 + 8 * 24 * 3600 * 1000), null);
  assert.equal(lastUser(req(q)), q);
});
