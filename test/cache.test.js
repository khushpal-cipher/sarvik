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

test('a key with the exact cache: the same call hits without a data version, and says so; anything else misses', async () => {
  const { startGateway, fakeUpstream } = await import('./spawn.js'), { mkdtempSync, rmSync } = await import('node:fs'), { join } = await import('node:path');
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'kif-exact-')), up = await fakeUpstream();
  const gw = await startGateway({ env: { KIF_DB: join(dir, 'l.db'), KIF_ADMIN_KEY: 'adm', FAKE_UPSTREAM_URL: up.url }, log: join(dir, 'log') });
  const post = (path, headers, body) => fetch(gw.url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const key = async (team, extra) => (await (await post('/api/keys', { 'x-admin-key': 'adm' }, { team, ...extra })).json()).key;
  const base = { model: 'kif/gpt-oss-20b', max_tokens: 50, messages: [{ role: 'user', content: 'sort this ticket' }] };
  const ask = async (k, extra = {}) => { const r = await post('/v1/chat/completions', { authorization: 'Bearer ' + k }, { ...base, ...extra }); return [r.headers.get('x-kif-cache'), await r.json()]; };
  try {
    const on = await key('t', { cache: 'exact' }), mate = await key('t', { cache: 'exact' }), off = await key('t'), other = await key('u', { cache: 'exact' });
    assert.equal((await ask(on))[0], 'miss');
    const [hit, body] = await ask(on, { temperature: undefined, stream: false });
    assert.equal(hit, 'hit');
    assert.deepEqual([body.kif.cache.hit, body.kif.cache.kind, body.kif.cost_usd], [true, 'exact', 0]);
    assert.equal((await ask(mate))[0], 'hit', 'the same team');
    for (const [what, k, extra] of [['no opt-in', off], ['another team', other], ['another limit', on, { max_tokens: 51 }], ['another model', on, { model: 'kif/gpt-oss-120b' }],
      ['temperature', on, { temperature: 0.7 }], ['tools', on, { tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object', properties: {} } } }] }]])
      for (let i = 0; i < (extra?.temperature || extra?.tools || k === off ? 2 : 1); i++) assert.equal((await ask(k, extra))[0], 'miss', what);
    assert.equal((await ask(on, { temperature: 0 }))[0], 'miss', 'temperature 0 is another call than none');
    assert.equal((await ask(on, { temperature: 0 }))[0], 'hit');
    for (const bad of [{ cache: 'all' }, { cache: 'exact', no_store: true }]) assert.equal((await post('/api/keys', { 'x-admin-key': 'adm' }, { team: 't', ...bad })).status, 400);
  } finally { await gw.stop('SIGKILL'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});
