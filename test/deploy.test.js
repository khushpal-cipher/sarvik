// Item 215: the backup command, and the files the container image gets. The image itself needs Docker, so it is not built here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startGateway, fakeUpstream } from './spawn.js';
import { backup } from '../scripts/backup.mjs';

const root = new URL('..', import.meta.url).pathname, KEY = 'kif_deploy_test_key';
const addKey = file => { const db = new DatabaseSync(file); db.prepare('insert into keys (hash, team, created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'team', Date.now()); db.close(); };
const ask = (url, content) => fetch(url + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content }] }) }).then(async r => { await r.text(); return r.status; });
const totals = file => { const db = new DatabaseSync(file, { readOnly: true }); db.exec('pragma busy_timeout = 5000'); try { return db.prepare('select count(*) n, max(id) last, sum(actual_usd) usd from requests').get(); } finally { db.close(); } };

test('backup while the gateway writes: whole, private, equal to the ledger at one moment, and a gateway starts on it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-backup-')), live = join(dir, 'ledger.db'), copy = join(dir, 'copy.db');
  const up = await fakeUpstream(), env = { KIF_DB: live, FAKE_UPSTREAM_URL: up.url, KIF_RPM: '0' };
  let gw = await startGateway({ env, log: join(dir, 'log') });
  try {
    addKey(live);
    for (let i = 0; i < 5; i++) assert.equal(await ask(gw.url, 'before ' + i), 200);
    let busy = true;
    const writers = Promise.all([0, 1, 2, 3].map(async w => { const out = []; for (let i = 0; busy; i++) out.push(await ask(gw.url, `during ${w} ${i}`)); return out; }));
    await new Promise(r => setTimeout(r, 150));
    const said = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/backup.mjs', copy], { cwd: root, env: { PATH: process.env.PATH, KIF_DB: live }, encoding: 'utf8' });
    await new Promise(r => setTimeout(r, 150));
    busy = false;
    assert.ok((await writers).flat().every(s => s === 200), 'no request failed because of the backup');
    const c = totals(copy), db = new DatabaseSync(live, { readOnly: true }); db.exec('pragma busy_timeout = 5000');
    const then = db.prepare('select count(*) n, max(id) last, sum(actual_usd) usd from requests where id<=?').get(c.last);
    db.close();
    assert.deepEqual(c, then, 'the copy is the ledger as it was at one moment');
    assert.ok(c.n > 5 && totals(live).n > c.n, 'there were writes before and after that moment');
    assert.match(said, new RegExp(`${c.n} requests`));
    assert.equal(statSync(copy).mode & 0o777, 0o600);
    await gw.stop('SIGTERM');
    gw = await startGateway({ env: { ...env, KIF_DB: copy }, log: join(dir, 'log2') });
    assert.equal(await ask(gw.url, 'after the restore'), 200, 'the restored key still works');
    assert.equal(totals(copy).n, c.n + 1);
  } finally { await gw.stop('SIGTERM'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('backup never overwrites a file and never makes up a ledger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-backup-')), a = join(dir, 'a.db'), b = join(dir, 'b.db');
  try {
    assert.throws(() => backup(a, b), /no ledger at/);
    assert.ok(!existsSync(a) && !existsSync(b));
    new DatabaseSync(a).exec('create table requests (id integer, actual_usd real)');
    backup(a, b);
    const was = readFileSync(b);
    assert.throws(() => backup(a, b), /exists already/);
    assert.deepEqual(readFileSync(b), was);
    const cli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/backup.mjs', b], { cwd: root, env: { PATH: process.env.PATH, KIF_DB: a }, encoding: 'utf8' });
    assert.equal(cli.status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the files the image gets are enough to start, make a key, answer and back up; private files are not among them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-image-')), app = join(dir, 'app'), data = join(dir, 'ledger.db');
  const lines = readFileSync(join(root, '.dockerignore'), 'utf8').split('\n').filter(l => l && !l.startsWith('#'));
  assert.equal(lines[0], '*', 'everything is left out first');
  const allowed = lines.filter(l => l.startsWith('!')).map(l => l.slice(1));
  assert.ok(allowed.every(f => /^(src|public|scripts|package(-lock)?\.json|models\.json|task-policy\.json|router-weights\.json|BENCH\.md|EVAL\.md|cli\/dist\/\*\.whl)$/.test(f)), 'a new entry in the allowlist needs a look');
  for (const f of allowed) if (existsSync(join(root, f))) cpSync(join(root, f), join(app, f), { recursive: true });
  symlinkSync(join(root, 'node_modules'), join(app, 'node_modules'));
  const docker = readFileSync(join(root, 'Dockerfile'), 'utf8');
  assert.deepEqual(JSON.parse(/^CMD (.+)$/m.exec(docker)[1]), ['node', '--disable-warning=ExperimentalWarning', 'src/server.js'], 'the command startGateway runs');
  const up = await fakeUpstream(), env = { KIF_DB: data, FAKE_UPSTREAM_URL: up.url, NODE_ENV: 'production', HOST: '0.0.0.0' };
  const gw = await startGateway({ cwd: app, env, log: join(dir, 'log') });
  const run = (...a) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...a], { cwd: app, env: { PATH: process.env.PATH, KIF_DB: data }, encoding: 'utf8' }).trim();
  try {
    const key = run('scripts/keys.js', 'create', 'team');
    const r = await fetch(gw.url + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }) });
    assert.equal(r.status, 200);
    for (const page of ['/', '/docs', '/benchmark', '/dashboard']) assert.equal((await fetch(gw.url + page)).status, 200, page);
    assert.match(run('scripts/backup.mjs', join(dir, 'b.db')), /1 requests/);
  } finally { await gw.stop('SIGTERM'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});
