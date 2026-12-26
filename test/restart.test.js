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

// ---- item 215: two processes on one file ----
test('two processes on one file: one count of running calls, one owner of an Idempotency-Key, one budget; a crash frees what it held', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-two-')), dbPath = join(dir, 'ledger.db');
  const up = await fakeUpstream(undefined, { greedy: true }), env = { KIF_DB: dbPath, FAKE_UPSTREAM_URL: up.url, KIF_CONCURRENCY: '4', KIF_RPM: '0', KIF_TEAM_RPM: '0' };
  const a = await startGateway({ env, log: join(dir, 'a') }), b = await startGateway({ env, log: join(dir, 'b') });
  const db = new DatabaseSync(dbPath); db.exec('pragma busy_timeout = 5000');
  const add = (k, cap = null) => db.prepare('insert into keys (hash, team, created, monthly_cap_usd) values (?,?,?,?)').run(crypto.createHash('sha256').update(k).digest('hex'), 'two', Date.now(), cap);
  add(KEY); add('capped', 0.001);
  const ask = (gw, content, h = {}, key = KEY, extra = {}) => fetch(gw.url + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...h },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content }], ...extra }) }).then(async r => ({ status: r.status, replayed: r.headers.get('idempotent-replayed'), body: await r.json() }));
  const running = n => new Promise((ok, no) => { const end = Date.now() + 3000, t = setInterval(() => { const c = db.prepare('select count(*) n from running').get().n; if (c === n) { clearInterval(t); ok(); } else if (Date.now() > end) { clearInterval(t); no(new Error(`${c} running, not ${n}`)); } }, 10); });
  try {
    const many = await Promise.all(Array.from({ length: 16 }, (_, i) => ask(i % 2 ? a : b, `SLEEP_600 many ${i}`)));
    assert.deepEqual([200, 429].map(s => many.filter(r => r.status === s).length), [4, 12], 'four at once over both, not four each');
    assert.equal(many.find(r => r.status === 429).body.error.code, 'too_many_concurrent');
    await running(0);

    const calls = up.calls, same = await Promise.all([a, b].map(g => ask(g, 'SLEEP_400 once', { 'idempotency-key': 'one' })));
    assert.deepEqual(same.map(r => r.status).sort(), [200, 409], 'the second process sees that the first one is on it');
    assert.equal(up.calls, calls + 1);
    assert.equal((await ask(b, 'SLEEP_400 once', { 'idempotency-key': 'one' })).replayed, 'true');

    // each call may cost 1000 output tokens of a $0.001 cap: what both processes let through together stays under it
    const spent = await Promise.all(Array.from({ length: 12 }, (_, i) => ask(i % 2 ? a : b, `SLEEP_50 spend ${i}`, {}, 'capped', { max_tokens: 1000 })));
    assert.ok(spent.some(r => r.status === 200) && spent.some(r => r.body.error?.code === 'quota_exceeded'), JSON.stringify(spent.map(r => r.status)));
    const { s } = db.prepare("select sum(actual_usd) s from requests where key_id=?").get(crypto.createHash('sha256').update('capped').digest('hex').slice(0, 8));
    assert.ok(s > 0 && s <= 0.001, `spent ${s}`);

    // a dies with four calls running: b does not wait a day, or for ever, for any of them
    await running(0);
    const lost = Array.from({ length: 4 }, (_, i) => ask(a, `SLEEP_5000 lost ${i}`, { 'idempotency-key': 'lost' + i }).catch(e => e));
    await running(4);
    assert.equal((await ask(b, 'no room')).status, 429);
    await a.stop('SIGKILL'); await Promise.all(lost);
    assert.equal((await ask(b, 'room again')).status, 200);
    assert.equal((await ask(b, 'SLEEP_10 lost 0', { 'idempotency-key': 'lost0' })).status, 200);
    await running(0);
  } finally { db.close(); if (a.child.signalCode == null) await a.stop('SIGKILL'); await b.stop('SIGTERM'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a process counts as gone when its number is free, when another process has it now, or after a silent minute', async () => {
  const { alive, ME } = await import('../src/limits.js'), { db } = await import('../src/db.js'), { hostname } = await import('node:os');
  const seen = (id, ago = 0) => { db.prepare('insert or replace into processes values (?,?)').run(id, Date.now() - ago); return alive(id); };
  assert.equal(alive(ME), true);
  assert.equal(alive(null), false, 'a row from before processes were recorded');
  assert.equal(seen(`${hostname()}:${process.pid}:other`), false, 'a container starts again under the same number');
  assert.equal(seen(`${hostname()}:${process.ppid}:x`), true);
  assert.equal(seen(`${hostname()}:${process.ppid}:x`, 61_000), false);
  assert.equal(seen('another-machine:1:x'), true);
  assert.equal(seen('another-machine:1:x', 61_000), false);
});
