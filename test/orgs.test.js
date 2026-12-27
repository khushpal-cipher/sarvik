process.env.KIF_DB = ':memory:';
process.env.KIF_ADMIN_KEY = 'admin-secret';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
import { KEY_PREFIX } from '../src/brand.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Organisations: a cap on the sum of the members, a budget per member, both enforced at request time.
// Stand-in upstream: 100 tokens in, 50 out, so each gpt-oss-20b answer is $0.000035 at list price.
// SLOW answers after 300 ms (to hold requests in flight); FAIL_ME answers 500 on every call; BAD_JSON answers
// prose to a JSON request, so the JSON gate fails and the ladder escalates. calls[] counts calls per model.
const calls = [];
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => setTimeout(() => {
    calls.push(JSON.parse(raw).model);
    if (raw.includes('FAIL_ME')) { res.statusCode = 500; return res.end('{}'); }
    res.setHeader('content-type', 'application/json');
    const content = raw.includes('BAD_JSON') ? 'Sure! Here is the answer, not as JSON.' : 'A perfectly fine answer about the topic.';
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'gpt-oss-20b',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  }, raw.includes('SLOW') ? 300 : 0));
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;
process.env.KIF_BACKOFF_MS = '1';

const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { personId, reserve, release } = await import('../src/ledger.js');
const { callMax, holdTtlMs } = await import('../src/pipeline.js');
const { config } = await import('../src/upstream.js');
const price = id => config().models.find(m => m.id === id).price;
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.close(); upstream.close(); });

const sha = k => crypto.createHash('sha256').update(k).digest('hex');
const person = (team, name, cap) => {
  const id = personId(team, name);
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(id, team, name, cap, Date.now());
  return id;
};
const key = (k, team, pid = null) => db.prepare('insert into keys (hash,team,created,person_id) values (?,?,?,?)').run(sha(k), team, Date.now(), pid);
// Same text length for every n below 10, so every request has the same worst-case cost.
const body = (text, json) => ({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: text }], max_tokens: 50,
  ...(json && { response_format: { type: 'json_object' } }) });
const ask = (k, text, json) => fetch(base + '/v1/chat/completions', { method: 'POST',
  headers: { authorization: 'Bearer ' + k, 'content-type': 'application/json' }, body: JSON.stringify(body(text, json)) });
const most = (text, model = 'gpt-oss-20b', json) => callMax(price(model), body(text, json));
const holds = () => db.prepare('select count(*) n from reservations').get().n;
const ONE = 0.000035; // one stand-in answer at gpt-oss-20b list price
const admin = (path, b, k = 'admin-secret') => fetch(base + path, { method: b ? 'POST' : 'GET',
  headers: { 'x-admin-key': k, 'content-type': 'application/json' }, ...(b && { body: JSON.stringify(b) }) });
const json = async r => ({ status: r.status, ...(await r.json()) });
const ledger = team => db.prepare('select p.person, count(r.id) n, coalesce(sum(r.actual_usd),0) s from people p left join requests r on r.person_id=p.id where p.team=? group by p.id order by p.person').all(team);

test('create an organisation, add members with budgets: admin only, each new member gets a key once', async () => {
  assert.equal((await admin('/api/orgs', { name: 'globex', monthly_cap_usd: 1 }, 'wrong')).status, 401);
  const o = await json(await admin('/api/orgs', { name: 'globex', monthly_cap_usd: 1 }));
  assert.deepEqual([o.status, o.name, o.monthly_cap_usd, o.spent_usd, o.members], [200, 'globex', 1, 0, []]);
  const m = await json(await admin('/api/orgs/globex/members', { person: 'hana', monthly_cap_usd: 0.5 }));
  assert.equal(m.status, 200);
  assert.ok(m.key.startsWith(KEY_PREFIX) && m.key.length > 40);
  assert.equal(db.prepare('select count(*) n from keys where hash=?').get(sha(m.key)).n, 1, 'stored by hash');
  const again = await json(await admin('/api/orgs/globex/members', { person: 'hana', monthly_cap_usd: 0.25 }));
  assert.equal(again.key, null, 'changing a budget issues no second key');
  assert.equal(again.monthly_cap_usd, 0.25);
  assert.equal((await admin('/api/orgs/nobody/members', { person: 'x' })).status, 404);
  assert.equal((await admin('/api/orgs', { name: 'globex', monthly_cap_usd: -1 })).status, 400);
  assert.equal((await admin('/api/orgs', { name: '../x' })).status, 400);
  const list = await json(await admin('/api/orgs'));
  assert.deepEqual(list.data, [{ name: 'globex', monthly_cap_usd: 1, spent_usd: 0, members: 1 }]);
});

test("a member's own budget still holds inside an organisation", async () => {
  await admin('/api/orgs', { name: 'initech', monthly_cap_usd: 1 });
  const { key: k } = await json(await admin('/api/orgs/initech/members', { person: 'ira', monthly_cap_usd: most('Question 1') + ONE }));
  assert.equal((await ask(k, 'Question 1')).status, 200);
  assert.equal((await ask(k, 'Question 2')).status, 200);
  const r = await ask(k, 'Question 3');
  assert.equal(r.status, 429);
  assert.match((await r.json()).error.message, /for ira: the call to gpt-oss-20b could cost up to/);
});

test("the organisation cap is on the sum of its members: when it is used up, every member is refused", async () => {
  await admin('/api/orgs', { name: 'umbrella', monthly_cap_usd: most('Question 1') + ONE }); // one worst case after one real answer
  const { key: a } = await json(await admin('/api/orgs/umbrella/members', { person: 'ada', monthly_cap_usd: 1 }));
  const { key: b } = await json(await admin('/api/orgs/umbrella/members', { person: 'bo' })); // no budget of their own
  assert.equal((await ask(a, 'Question 1')).status, 200);
  assert.equal((await ask(b, 'Question 2')).status, 200);
  const n = calls.length, r = await ask(b, 'Question 3');
  assert.equal(r.status, 429);
  const e = (await r.json()).error;
  assert.equal(e.code, 'quota_exceeded');
  assert.match(e.message, /organisation umbrella/);
  assert.equal(calls.length, n, 'refused before any upstream call');
  const total = ledger('umbrella').reduce((s, m) => s + m.s, 0);
  assert.ok(total <= most('Question 1') + ONE, 'the sum stays within the organisation cap');
  // once the spend reaches the cap, the next request is refused before any hold
  await admin('/api/orgs', { name: 'umbrella', monthly_cap_usd: total });
  assert.match((await (await ask(a, 'Question 4')).json()).error.message, /monthly budget of \$[\d.]+ reached for the organisation umbrella/);
  assert.equal(holds(), 0, 'every hold settled');
});

test('members asking at the same moment: exactly as many pass as the organisation cap holds', async () => {
  await admin('/api/orgs', { name: 'hooli', monthly_cap_usd: most('SLOW 1') * 3.5 });
  const keys = [];
  for (const p of ['kai', 'lu', 'mo']) keys.push((await json(await admin('/api/orgs/hooli/members', { person: p }))).key);
  const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(i => ask(keys[i % 3], 'SLOW ' + i)));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 200, 200, 429, 429, 429]);
  assert.equal(ledger('hooli').reduce((s, m) => s + m.n, 0), 3, 'three ledger rows');
  assert.equal(holds(), 0);
});

test("each member's spend is read from the ledger", async () => {
  const o = await json(await admin('/api/orgs/umbrella'));
  const l = ledger('umbrella');
  assert.deepEqual(o.members.map(m => [m.person, m.requests, m.spent_usd]), l.map(m => [m.person, m.n, m.s]));
  assert.equal(o.spent_usd, +l.reduce((s, m) => s + m.s, 0).toFixed(8));
  assert.equal(o.members.find(m => m.person === 'bo').monthly_cap_usd, null);
});

test('reserve checks the person and the organisation in one go, and says which one refused', () => {
  const pid = person('acme-org', 'zed', 1);
  db.prepare('insert into orgs (team, monthly_cap_usd, created) values (?,?,?)').run('acme-org', 0.5, Date.now());
  const h = reserve(pid, 1, 0.4, 6e5, Date.now(), { team: 'acme-org', cap: 0.5 });
  assert.ok(h.id);
  const no = reserve(pid, 1, 0.4, 6e5, Date.now(), { team: 'acme-org', cap: 0.5 });
  assert.equal(no.scope, 'org'); assert.ok(Math.abs(no.left - 0.1) < 1e-12);
  assert.equal(reserve(pid, 0.3, 0.4, 6e5, Date.now(), { team: 'acme-org', cap: 5 }).scope, 'person');
  assert.equal(reserve(pid, null, 0.4, 6e5).left, undefined, 'no caps at all: always held');
  release(h.id);
});

test('the page loads with the name and asks for the admin key', async () => {
  const html = await (await fetch(base + '/orgs')).text();
  assert.match(html, /<h1>.*organisations<\/h1>/);
  assert.match(html, /id="key" type="password"/);
});

// ---- item 202: remove a person ----
test('a removed member: all their keys fail, others work, the total stays, and the same name again is a new person', async () => {
  const { issueKey } = await import('../src/orgs.js');
  await admin('/api/orgs', { name: 'leavers', monthly_cap_usd: 1 });
  const { key: a } = await json(await admin('/api/orgs/leavers/members', { person: 'ann lee', monthly_cap_usd: 0.5 })), { key: b } = await json(await admin('/api/orgs/leavers/members', { person: 'bob' }));
  const a2 = issueKey({ team: 'leavers', personId: personId('leavers', 'ann lee') }).key;
  for (const k of [a, a2, b]) assert.equal((await ask(k, 'Question 1')).status, 200);
  const before = await json(await admin('/api/orgs/leavers'));
  assert.equal(before.members.find(m => m.person === 'ann lee').keys.length, 2);
  const del = (who, k = 'admin-secret') => fetch(base + '/api/orgs/leavers/members/' + encodeURIComponent(who), { method: 'DELETE', headers: { 'x-admin-key': k } });
  assert.equal((await del('ann lee', 'wrong')).status, 401);
  assert.equal((await del('nobody')).status, 404);
  const gone = await json(await del('ann lee'));
  assert.deepEqual([gone.status, gone.person, gone.keys_revoked], [200, 'ann lee', 2]);
  for (const k of [a, a2]) { const r = await ask(k, 'Question 2'); assert.deepEqual([r.status, (await r.json()).error.code], [401, 'key_revoked']); }
  assert.equal((await ask(b, 'SLOW 9')).status, 200);
  const after = await json(await admin('/api/orgs/leavers'));
  assert.deepEqual(after.members.map(m => m.person), ['bob']);
  assert.ok(Math.abs(after.spent_usd - before.spent_usd - ONE) < 1e-12, 'the total keeps the spend of the person who left');
  assert.ok(Math.abs(after.removed_spent_usd - 2 * ONE) < 1e-12);
  const again = await json(await admin('/api/orgs/leavers/members', { person: 'ann lee' }));
  assert.ok(again.key, 'a new person gets a new key');
  assert.deepEqual([again.requests, again.spent_usd], [0, 0]);
  assert.equal((await ask(again.key, 'Question 3')).status, 200);
  assert.equal((await ask(a, 'Question 3')).status, 401, 'the old key stays dead');
  assert.equal((await del('ann lee')).status, 200, 'and can be removed again');
});

// ---- item 201: an invite link ----
test('an invite: the invited person gets their own key, once; used, expired and withdrawn links answer 410', async () => {
  await admin('/api/orgs', { name: 'inviters', monthly_cap_usd: 1 });
  const invite = async (person, x = {}) => json(await admin('/api/orgs/inviters/invites', { person, ...x }));
  const join = async link => json(await fetch(base + '/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: link.split('#')[1] }) }));
  assert.equal((await admin('/api/orgs/inviters/invites', { person: 'ida' }, 'wrong')).status, 401);
  const i = await invite('ida', { monthly_cap_usd: 0.5 });
  assert.equal(i.status, 200);
  assert.match(i.path, /^\/join#[\w-]{43}$/);
  assert.equal(i.key, undefined, 'the admin gets a link, not a key');
  assert.ok(Math.abs(i.expires - Date.now() - 7 * 864e5) < 5000, 'seven days');
  const token = i.path.split('#')[1];
  assert.equal(JSON.stringify(db.prepare('select * from invites').all()).includes(token), false, 'only its hash is stored');
  assert.deepEqual((await json(await admin('/api/orgs/inviters'))).invites.map(x => [x.id, x.person]), [[i.id, 'ida']]);

  assert.equal((await fetch(base + '/join')).status, 200, 'opening the page uses nothing up');
  // the same link twice at the same moment: one key
  const both = await Promise.all([join(i.path), join(i.path)]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 410]);
  const got = both.find(r => r.status === 200);
  assert.equal((await ask(got.key, 'Question 1')).status, 200);
  const o = await json(await admin('/api/orgs/inviters'));
  assert.deepEqual(o.members.map(m => [m.person, m.monthly_cap_usd, m.keys.length]), [['ida', 0.5, 1]]);
  assert.deepEqual(o.invites, []);
  assert.equal(JSON.stringify(o).includes(got.key), false, 'the admin never sees the key');
  const used = await join(i.path);
  assert.deepEqual([used.status, used.error.code], [410, 'invite_used']);

  const old = await invite('jo');
  db.prepare('update invites set expires=? where person=?').run(Date.now() - 1, 'jo');
  const late = await join(old.path);
  assert.deepEqual([late.status, late.error.code], [410, 'invite_expired']);

  const w = await invite('kim');
  const del = (id, k = 'admin-secret') => fetch(base + '/api/orgs/inviters/invites/' + id, { method: 'DELETE', headers: { 'x-admin-key': k } });
  assert.equal((await del(w.id, 'wrong')).status, 401);
  assert.equal((await del(w.id)).status, 200);
  const gone = await join(w.path);
  assert.deepEqual([gone.status, gone.error.code], [410, 'invite_withdrawn']);
  assert.equal((await join('/join#' + 'x'.repeat(43))).status, 404);
  assert.equal((await invite('ida')).status, 409, 'a name that is already a member');
  assert.equal((await del(i.id)).status, 404, 'a used invite cannot be withdrawn');
});

// ---- item 42: a rate limit for the whole workspace ----
test('two keys of one team share 10 a minute, sent at once; another team is not affected; the message names the workspace', async () => {
  key('kif_rl_a', 'shared-rate'); key('kif_rl_b', 'shared-rate'); key('kif_rl_c', 'other-rate');
  process.env.KIF_TEAM_RPM = '10';
  try {
    const n = calls.length;
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => ask(i % 2 ? 'kif_rl_a' : 'kif_rl_b', 'Question ' + i)));
    assert.equal(rs.filter(r => r.status === 200).length, 10);
    assert.equal(calls.length - n, 10, 'the refused ones reached no model');
    const no = rs.find(r => r.status === 429), e = (await no.json()).error;
    assert.equal(e.code, 'rate_limited');
    assert.match(e.message, /10 requests a minute for the workspace shared-rate/);
    assert.ok(Number(no.headers.get('retry-after')) >= 1);
    assert.equal((await ask('kif_rl_c', 'Question 1')).status, 200);
    process.env.KIF_RPM = '3'; // the stricter one answers
    for (let i = 0; i < 2; i++) assert.equal((await ask('kif_rl_c', 'Question 2')).status, 200);
    assert.match((await (await ask('kif_rl_c', 'Question 3')).json()).error.message, /3 requests a minute for this key/);
  } finally { delete process.env.KIF_TEAM_RPM; delete process.env.KIF_RPM; }
});
test('without a setting the workspace limit is 600 a minute: of 700 calls from two keys, 100 at a time, 600 pass', async () => {
  key('kif_rl_600a', 'six-hundred'); key('kif_rl_600b', 'six-hundred');
  process.env.KIF_CONCURRENCY = '0';
  const left = 60_000 - Date.now() % 60_000;
  if (left < 3000) await new Promise(r => setTimeout(r, left)); // all of it inside one minute, so the number is exact
  try {
    const list = k => fetch(base + '/api/chats', { headers: { authorization: 'Bearer ' + k } }).then(async r => { await r.text(); return r.status; });
    const rs = []; // a hundred at a time: more new connections at once than the system's queue takes
    for (let j = 0; j < 7; j++) rs.push(...await Promise.all(Array.from({ length: 100 }, (_, i) => list(i % 2 ? 'kif_rl_600a' : 'kif_rl_600b'))));
    assert.deepEqual([rs.filter(s => s === 200).length, rs.filter(s => s === 429).length], [600, 100]);
  } finally { delete process.env.KIF_CONCURRENCY; }
});

// ---- item 204: the organisation's cap covers every key of the team ----
test("a key without a person counts toward the organisation's cap and is refused once it is used up", async () => {
  await admin('/api/orgs', { name: 'whole-team', monthly_cap_usd: most('Question 1') + ONE });
  const { key: m } = await json(await admin('/api/orgs/whole-team/members', { person: 'max' }));
  key('kif_no_person', 'whole-team');
  assert.equal((await ask('kif_no_person', 'Question 1')).status, 200);
  assert.equal((await ask(m, 'Question 2')).status, 200);
  const n = calls.length, held = holds();
  for (const k of ['kif_no_person', m]) {
    const r = await ask(k, 'Question 3');
    assert.equal(r.status, 429);
    assert.match((await r.json()).error.message, /organisation whole-team/);
  }
  assert.equal(calls.length, n);
  const o = await json(await admin('/api/orgs/whole-team'));
  assert.ok(Math.abs(o.spent_usd - 2 * ONE) < 1e-12 && Math.abs(o.team_keys_spent_usd - ONE) < 1e-12);
  assert.equal(holds(), held, 'a refused call leaves no hold');
});

// ---- item P6: a host that wipes its database file ----
test('on a host that wipes /tmp no monthly limit can be set, and the settings say why; anywhere else nothing changes', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs'), { startGateway } = await import('./spawn.js');
  const dir = mkdtempSync('/tmp/kif-wiped-');
  const run = async (env, f) => { const gw = await startGateway({ env: { KIF_DB: dir + '/l.db', KIF_ADMIN_KEY: 'adm', ...env }, log: dir + '/log' });
    const post = async (path, body) => { const r = await fetch(gw.url + path, { method: 'POST', headers: { 'x-admin-key': 'adm', 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, (await r.json()).error?.code]; };
    try { await f(post, (await (await fetch(gw.url + '/api/settings')).json()).ledger.temporary); } finally { await gw.stop('SIGTERM'); } };
  try {
    await run({ VERCEL: '1' }, async (post, temporary) => {
      assert.equal(temporary, true);
      assert.deepEqual(await post('/api/orgs', { name: 'w' }), [200, undefined]);
      const { spawnSync } = await import('node:child_process'), cli = (...a) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/keys.js', ...a], { env: { PATH: process.env.PATH, KIF_DB: dir + '/l.db', VERCEL: '1' }, encoding: 'utf8' });
      for (const a of [['create', 'w', '--cap', '5'], ['budget', 'w', 'x', '5']]) { const r = cli(...a); assert.equal(r.status, 1); assert.match(r.stderr, /records are temporary/); }
      assert.equal(cli('create', 'w').status, 0, 'a key without a limit still works');
      for (const [p, b] of [['/api/orgs', { name: 'w' }], ['/api/orgs/w/members', { person: 'x' }], ['/api/orgs/w/invites', { person: 'y' }], ['/api/keys', { team: 'w' }]])
        assert.deepEqual(await post(p, { ...b, monthly_cap_usd: 5 }), [409, 'temporary_records'], p);
    });
    await run({}, async (post, temporary) => { assert.equal(temporary, false); assert.deepEqual(await post('/api/orgs', { name: 'w', monthly_cap_usd: 5 }), [200, undefined]); });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
