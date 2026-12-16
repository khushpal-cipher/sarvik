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
