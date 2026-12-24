// Restart safety: SIGKILL the gateway in the middle of a request, restart it on the same file database, and check
// the database opens cleanly, no half-written row exists, totals still add up, and new requests succeed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startGateway, fakeUpstream } from './spawn.js';

const KEY = 'kif_restart_test_key';
const REQUIRED = ['ts', 'tier_path', 'served_model', 'tokens_in', 'tokens_out', 'actual_usd', 'route_reason', 'correlation_id'];

test('SIGKILL mid-request, restart: clean DB, no half row, totals work, new request succeeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-restart-')), dbPath = join(dir, 'ledger.db'), log = join(dir, 'log');
  const seed = new DatabaseSync(dbPath);
  seed.exec('create table if not exists keys (hash text primary key, team text not null, created integer not null)');
  seed.prepare('insert into keys values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'team', Date.now());
  seed.close();
  const up = await fakeUpstream();
  const env = { KIF_DB: dbPath, FAKE_UPSTREAM_URL: up.url, KIF_ADMIN_KEY: 'restart-admin' };
  const ask = (url, content, h = {}) => fetch(url + '/v1/chat/completions', { method: 'POST',
    headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...h },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content }] }) });

  let gw = await startGateway({ env, log });
  assert.equal((await ask(gw.url, 'before the crash', { 'x-correlation-id': 'before' })).status, 200);
  const pending = ask(gw.url, 'SLEEP_3000 slow one', { 'x-correlation-id': 'killed', 'idempotency-key': 'crash-key' }).catch(e => e);
  const t0 = Date.now();
  while (up.calls < 2 && Date.now() - t0 < 2000) await new Promise(r => setTimeout(r, 20)); // the slow call reached the upstream
  assert.equal(up.calls, 2, 'the slow request was in flight');
  await gw.stop('SIGKILL');
  assert.ok((await pending) instanceof Error, 'the in-flight request died with the process');

  // the database opens as it is: no repair, integrity ok, no half-written row
  const db = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok');
  const rows = db.prepare('select * from requests').all();
  assert.deepEqual(rows.map(r => r.correlation_id), ['before'], 'only the finished request is in the ledger');
  for (const r of rows) for (const c of REQUIRED) assert.notEqual(r[c], null, `column ${c} is filled`);
  const t = db.prepare('select count(*) n, sum(actual_usd) usd from requests').get();
  assert.equal(t.n, 1);
  assert.ok(t.usd > 0, 'the totals query works');
  db.close();

  gw = await startGateway({ env, log });
  try {
    const r = await ask(gw.url, 'after the restart', { 'x-correlation-id': 'after' });
    assert.equal(r.status, 200);
    const again = await ask(gw.url, 'SLEEP_10 slow one', { 'idempotency-key': 'crash-key' });
    assert.equal(again.status, 200, "the killed request's Idempotency-Key is free again, not stuck at 409");
    const stats = await (await fetch(gw.url + '/api/stats', { headers: { 'x-admin-key': 'restart-admin' } })).json();
    assert.equal(stats.totals.requests, 3);
  } finally { await gw.stop('SIGTERM'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});

// ---- item 41: the rate limit is in the database ----
test('rate limit: used up, SIGKILL, restart, still 429; and two processes on one file share the count', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-rpm-')), dbPath = join(dir, 'ledger.db');
  const up = await fakeUpstream(), env = { KIF_DB: dbPath, FAKE_UPSTREAM_URL: up.url, KIF_RPM: '10' };
  let a = await startGateway({ env, log: join(dir, 'a') }), b;
  const db = new DatabaseSync(dbPath);
  for (const k of [KEY, KEY + '2']) db.prepare('insert into keys (hash, team, created) values (?,?,?)').run(crypto.createHash('sha256').update(k).digest('hex'), 'team-' + k, Date.now());
  const ask = (gw, k, i) => fetch(gw.url + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + k, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: 'q' + i }] }) }).then(async r => { await r.text(); return r; });
  try {
    for (let i = 0; i < 10; i++) assert.equal((await ask(a, KEY, i)).status, 200);
    assert.equal((await ask(a, KEY, 10)).status, 429);
    await a.stop('SIGKILL');
    a = await startGateway({ env, log: join(dir, 'a') });
    const r = await ask(a, KEY, 11);
    assert.equal(r.status, 429, 'a restart does not clear the count');
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    b = await startGateway({ env, log: join(dir, 'b') });
    const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => ask(i % 2 ? a : b, KEY + '2', i)));
    assert.equal(rs.filter(x => x.status === 200).length, 10, 'thirty calls at once over two processes: ten pass, not twenty');
  } finally { db.close(); await a.stop('SIGTERM'); await b?.stop('SIGTERM'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the minute change does not double the limit, and waiting as long as told is enough', async () => {
  process.env.KIF_DB = ':memory:';
  const { take } = await import('../src/limits.js');
  const M = 60_000, start = 1000 * M;
  const many = (id, at, n) => Array.from({ length: n }, () => take([{ id, max: 10 }], at)).filter(w => !w).length;
  assert.equal(many('k', start + M - 1000, 10), 10, 'ten in the last second of a minute');
  assert.equal(many('k', start + M + 1000, 10), 0, 'none a second into the next one');
  const { wait } = take([{ id: 'k', max: 10 }], start + M + 1000);
  assert.ok(take([{ id: 'k', max: 10 }], start + M + 1000 + (wait - 1) * 1000), 'a second early is still too early');
  assert.equal(take([{ id: 'k', max: 10 }], start + M + 1000 + wait * 1000), null, 'then it passes');
  assert.equal(many('k2', start, 10), 10);
  const full = take([{ id: 'k2', max: 10 }], start + 1000);
  assert.equal(take([{ id: 'k2', max: 10 }], start + 1000 + full.wait * 1000), null, 'also when this minute is the full one');
  assert.equal(many('k3', start, 25), 10);
  assert.equal(many('k3', start + 2 * M, 25), 10, 'two minutes later it is a clean start');
});
