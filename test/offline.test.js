// KIF_OFFLINE=1: nothing stored (no cache writes), nothing leaves the machine (no external provider), and it says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startGateway, fakeUpstream } from './spawn.js';
import { available } from '../src/upstream.js';

const KEY = 'kif_offline_test_key';
function freshDb(dir) {
  const p = join(dir, 'ledger.db'), db = new DatabaseSync(p);
  db.exec('create table if not exists keys (hash text primary key, team text not null, created integer not null)');
  db.prepare('insert into keys values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'team', Date.now());
  db.close();
  return p;
}
const ask = (url, headers = {}) => fetch(url + '/v1/chat/completions', { method: 'POST',
  headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', 'x-kif-data-version': 'v1', ...headers },
  body: JSON.stringify({ model: 'kif/auto', messages: [{ role: 'user', content: 'What is our refund window?' }] }) });

test('offline refuses every external provider, keys included; only a local one is offered', () => {
  assert.deepEqual(available({ KIF_OFFLINE: '1', GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'k' }, null), []);
  const m = available({ KIF_OFFLINE: '1', GROQ_API_KEY: 'k' }, new Set(['gpt-oss:20b']));
  assert.deepEqual(m.flatMap(x => x.providers.map(p => p.name)), ['ollama']);
});

test('offline with no local provider: a clear 503, no upstream call, /api/config says offline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-off-')), up = await fakeUpstream();
  const gw = await startGateway({ env: { KIF_DB: freshDb(dir), KIF_OFFLINE: '1', FAKE_UPSTREAM_URL: up.url }, log: join(dir, 'log') });
  try {
    const r = await ask(gw.url);
    assert.equal(r.status, 503);
    const e = (await r.json()).error;
    assert.equal(e.code, 'no_provider');
    assert.match(e.message, /offline mode.*local provider/);
    assert.equal(up.calls, 0, 'nothing left the machine');
    const c = await (await fetch(gw.url + '/api/config')).json();
    assert.equal(c.offline, true);
    const s = await (await fetch(gw.url + '/api/settings')).json();
    assert.deepEqual([s.offline, s.cache.enabled, s.keyless], [true, false, false]);
  } finally { await gw.stop('SIGTERM'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('offline with a local provider: answers, but writes no cache and replays nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-off-')), up = await fakeUpstream(), dbPath = freshDb(dir);
  const gw = await startGateway({ env: { KIF_DB: dbPath, KIF_OFFLINE: '1', FAKE_UPSTREAM_URL: up.url, FAKE_UPSTREAM_LOCAL: '1' }, log: join(dir, 'log') });
  try {
    const a = await ask(gw.url, { 'idempotency-key': 'same' }), b = await ask(gw.url, { 'idempotency-key': 'same' });
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal((await b.json()).kif.cache.hit, false, 'the identical repeat is not a cache hit');
    assert.equal(b.headers.get('idempotent-replayed'), null);
    assert.equal(up.calls >= 2, true, 'the identical second request went to the model: no stored answer was used');
  } finally { await gw.stop('SIGTERM'); up.close(); }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const count = t => db.prepare(`select count(*) n from ${t}`).get().n;
  assert.deepEqual([count('sem_cache'), count('cache'), count('idempotency')], [0, 0, 0], 'no prompt or answer stored');
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
