// Cache isolation: the cache key includes the customer (team). B never gets A's stored answer, exact or semantic,
// in the semantic cache (sem_cache) or the older exact/near cache table (cache).
import { chat, close, addKey, bodies, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.KIF_SEM_MIN = '0.82'; // matching by meaning is opt-in; read at each call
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

// ---- item 211: an organisation's own provider keys ----
import http from 'node:http';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startGateway } from './spawn.js';

test("team A's provider key goes out on team A's calls only, and is in no answer, no error, no log and no file", async () => {
  // a provider that records who called, and refuses in words that quote the key back
  const seen = [];
  const srv = http.createServer((req, res) => { let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
    seen.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    if (raw.includes('REFUSE')) { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${req.headers.authorization}`, code: 'invalid_api_key' } })); }
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, choices: [{ index: 0, message: { role: 'assistant', content: 'fine answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
  }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'kif-byok-')), A_KEY = 'nvapi-team-a-private-key-1234567890', texts = [];
  const env = { KIF_DB: join(dir, 'l.db'), KIF_ADMIN_KEY: 'adm', KIF_KEYLESS: '0', NVIDIA_API_KEY: 'server-key', NVIDIA_BASE_URL: `http://127.0.0.1:${srv.address().port}`, KIF_SECRET_KEY: 'a long random secret for this test' };
  let gw = await startGateway({ env, log: join(dir, 'log') });
  const call = async (method, path, headers, body) => { const r = await fetch(gw.url + path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body && { body: JSON.stringify(body) }) });
    const t = await r.text(); texts.push(t, JSON.stringify([...r.headers])); return { status: r.status, ...JSON.parse(t) }; };
  const adm = { 'x-admin-key': 'adm' }, ask = (k, content) => call('POST', '/v1/chat/completions', { authorization: 'Bearer ' + k }, { model: 'kif/laguna-xs-2.1', messages: [{ role: 'user', content }] });
  const stop = () => gw.stop('SIGKILL');
  try {
    const keys = {};
    for (const t of ['team-a', 'team-b']) { await call('POST', '/api/orgs', adm, { name: t }); keys[t] = (await call('POST', '/api/keys', adm, { team: t })).key; }
    const put = (t, p, key, h = adm) => call('PUT', `/api/orgs/${t}/provider-keys/${p}`, h, { key });
    assert.equal((await put('team-a', 'nvidia', A_KEY, { authorization: 'Bearer ' + keys['team-a'] })).status, 403, 'admin only');
    const saved = await put('team-a', 'nvidia', A_KEY);
    assert.deepEqual([saved.status, saved.provider], [200, 'nvidia']);
    assert.equal((await put('team-a', 'nobody', A_KEY)).status, 400);
    assert.equal((await put('team-a', 'cloudflare', A_KEY)).status, 400, 'its address holds the account, so a key alone is not enough');
    assert.equal((await put('team-a', 'nvidia', 'two\nlines-of-key')).status, 400);
    assert.deepEqual((await call('GET', '/api/orgs/team-a', adm)).provider_keys.map(k => Object.keys(k).sort().join()), ['created,provider']);

    // both teams at the same moment
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => ask(keys[i % 2 ? 'team-a' : 'team-b'], 'hello ' + i)));
    assert.ok(rs.every(r => r.status === 200));
    assert.deepEqual([seen.filter(x => x === 'Bearer ' + A_KEY).length, seen.filter(x => x === 'Bearer server-key').length], [10, 10]);
    seen.length = 0;
    assert.equal((await ask(keys['team-b'], 'only b')).status, 200);
    assert.deepEqual(seen, ['Bearer server-key']);
    assert.notEqual((await ask(keys['team-a'], 'REFUSE')).status, 200);

    // moved to another team's row, or read with another secret, it does not open; the server's own key does not step in
    const db = new DatabaseSync(env.KIF_DB);
    const row = db.prepare('select sealed from provider_keys').get();
    db.prepare('insert into provider_keys (team, provider, sealed, created) values (?,?,?,?)').run('team-b', 'nvidia', row.sealed, 1);
    db.close(); seen.length = 0;
    assert.equal((await ask(keys['team-b'], 'copied row')).status, 503);
    assert.deepEqual(seen, []);
    for (const secret of ['another secret', undefined]) {
      await stop();
      gw = await startGateway({ env: { ...env, KIF_SECRET_KEY: secret }, log: join(dir, 'log') });
      assert.equal((await ask(keys['team-a'], 'cannot open')).status, 503);
      if (!secret) assert.match((await put('team-a', 'nvidia', A_KEY)).error.message, /KIF_SECRET_KEY is not set/);
    }
    assert.deepEqual(seen, []);
    assert.equal((await call('DELETE', '/api/orgs/team-a/provider-keys/nvidia', adm)).status, 200);
    assert.equal((await ask(keys['team-a'], 'back to the server key')).status, 200);
    assert.deepEqual(seen, ['Bearer server-key']);

    for (const t of texts) assert.ok(!t.includes(A_KEY) && !t.includes('server-key"'), 'no answer or error has a provider key: ' + t.slice(0, 200));
    for (const f of readdirSync(dir)) assert.ok(!readFileSync(join(dir, f)).includes(A_KEY), `${f} does not have it`);
  } finally { await stop(); srv.close(); rmSync(dir, { recursive: true, force: true }); }
});
