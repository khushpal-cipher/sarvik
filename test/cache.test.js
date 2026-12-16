process.env.KIF_DB = ':memory:';
import test from 'node:test';
import assert from 'node:assert/strict';
const { cacheable, cacheKey, lookup, store, lastUser } = await import('../src/cache.js');

const req = (q, extra = {}) => ({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: q }], ...extra });

test('freshness rule: needs data version and no tools', () => {
  assert.equal(cacheable(req('hi'), {}), false);
  assert.equal(cacheable(req('hi'), { dataVersion: 'v1' }), true);
  assert.equal(cacheable(req('hi', { tools: [{}] }), { dataVersion: 'v1' }), false);
});

test('exact, near-duplicate hit, different version and ttl miss', () => {
  const q = 'what is your refund policy for annual plans bought last month';
  const k = cacheKey(req(q), 'v1');
  store(k, q, { model: 'm', choices: [] }, 'v1', 1000);
  assert.equal(lookup(k, q, 2000).kind, 'exact');
  const near = q + ' please'; // 10 of 11 trigrams shared -> Jaccard ~0.9
  assert.equal(lookup(k, near, 2000).kind, 'near');
  assert.equal(lookup(k, 'completely different question about shipping times and costs', 2000), null);
  assert.notEqual(cacheKey(req(q), 'v2'), k);
  assert.notEqual(cacheKey(req(q), 'v1', 'team-a'), cacheKey(req(q), 'v1', 'team-b')); // no cross-tenant hits
  assert.equal(lookup(k, q, 1000 + 8 * 24 * 3600 * 1000), null);
  assert.equal(lastUser(req(q)), q);
});
