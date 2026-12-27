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
const { personId } = await import('../src/ledger.js');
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
// the hold for one call: the worst case of that request at that model's price
const most = (text, model = 'gpt-oss-20b', json) => callMax(price(model), body(text, json));
const holds = pid => db.prepare('select count(*) n from reservations where person_id=?').get(pid).n;
const spent = pid => db.prepare('select coalesce(sum(actual_usd),0) s from requests where person_id=?').get(pid).s;
const ONE = 0.000035; // one stand-in answer at gpt-oss-20b list price

test('the hold is a true upper bound: it covers what a request actually costs', () => {
  const m = most('Question 1');
  assert.ok(m >= ONE, `hold ${m} must cover an actual ${ONE}`);
  assert.throws(() => callMax(price('gpt-oss-20b'), { messages: [] }), /max_tokens/);
});

test("a person's budget covers all their keys, and never ends above the limit", async () => {
  const ana = person('acme', 'ana', most('Question 1') + ONE); // room for the worst case after exactly one real answer
  key('kif_ana_laptop', 'acme', ana); key('kif_ana_ci', 'acme', ana);
  assert.equal((await ask('kif_ana_laptop', 'Question 1')).status, 200);
  assert.equal((await ask('kif_ana_ci', 'Question 2')).status, 200);
  const r = await ask('kif_ana_ci', 'Question 3');
  assert.equal(r.status, 429);
  const e = (await r.json()).error;
  assert.equal(e.code, 'quota_exceeded');
  assert.match(e.message, /for ana: the call to gpt-oss-20b could cost up to \$[\d.]+, and \$[\d.]+ is left/);
  assert.ok(spent(ana) <= most('Question 1') + ONE, 'spend stays within the limit');
  assert.equal(holds(ana), 0, 'every hold settled');
});

test('two requests at the same moment, when only one fits: exactly one passes', async () => {
  const cy = person('acme', 'cy', most('SLOW 1') * 1.5);
  key('kif_cy', 'acme', cy);
  const [a, b] = await Promise.all([ask('kif_cy', 'SLOW 1'), ask('kif_cy', 'SLOW 2')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 429]);
  assert.equal(db.prepare('select count(*) n from requests where person_id=?').get(cy).n, 1, 'one ledger row');
  assert.equal(holds(cy), 0);
});

test('the hold exists while the request runs, and is released when it succeeds or fails', async () => {
  const dee = person('acme', 'dee', 1);
  key('kif_dee', 'acme', dee);
  const running = ask('kif_dee', 'SLOW 3');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(holds(dee), 1, 'held while in flight');
  assert.equal((await running).status, 200);
  assert.equal(holds(dee), 0, 'released on success');
  const f = await ask('kif_dee', 'FAIL_ME 1');
  assert.equal(f.status, 502);
  assert.equal(holds(dee), 0, 'released on failure');
  assert.equal(spent(dee), ONE, 'the failed request cost nothing');
});

test('a hold left by a crash still counts until it expires, then stops counting and is cleared', async () => {
  const eve = person('acme', 'eve', most('Question 4') * 1.5);
  key('kif_eve', 'acme', eve);
  const ins = db.prepare('insert into reservations (person_id, amount_usd, created) values (?,?,?)');
  ins.run(eve, most('Question 4'), Date.now()); // a request that reserved and then the process died
  assert.equal((await ask('kif_eve', 'Question 4')).status, 429, 'a fresh orphan hold still blocks: never overspend');
  db.prepare('update reservations set created=? where person_id=?').run(Date.now() - holdTtlMs() - 1, eve);
  assert.equal((await ask('kif_eve', 'Question 5')).status, 200, 'an expired orphan no longer counts');
  assert.equal(holds(eve), 0, 'and was cleared');
});

test('a person with no limit, and a key with no person, take no hold and are not limited', async () => {
  const ben = person('acme', 'ben', null);
  key('kif_ben', 'acme', ben); key('kif_shared', 'acme');
  const running = ask('kif_ben', 'SLOW 4');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(db.prepare('select count(*) n from reservations').get().n, 0);
  assert.equal((await running).status, 200);
  for (let i = 0; i < 3; i++) assert.equal((await ask('kif_ben', 'Question ' + i)).status, 200);
  assert.equal((await ask('kif_shared', 'Question 9')).status, 200);
});

test('two processes on one ledger file cannot both take the same budget', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-race-')), file = join(dir, 'l.db'), script = join(dir, 'race.mjs');
  writeFileSync(script, `
    const { reserve } = await import(${JSON.stringify('file://' + resolve('src/ledger.js'))});
    while (Date.now() < ${Date.now() + 600}); // both begin at the same moment, however long each took to start
    // ~2 ms of other work per try, so the two processes really interleave
    let n = 0; for (let i = 0; i < 150; i++) { for (let j = 0; j < 2e6; j++); if (reserve('p_race', 100, 1, 6e5).id) n++; }
    console.log(n);`);
  const run = () => new Promise((ok, no) => { let out = '';
    const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script], { env: { ...process.env, KIF_DB: file } });
    c.stdout.on('data', d => out += d); c.on('exit', code => code ? no(new Error('exit ' + code)) : ok(Number(out))); });
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a + b, 100, `budget of 100 holds, ${a} + ${b} taken`);
  assert.ok(a > 0 && b > 0, `both processes took some (${a}, ${b}), so they really ran together`);
});

test('the dashboard stats list each person with budget, spend this month and request count from the ledger', async () => {
  const s = await (await fetch(base + '/api/stats', { headers: { 'x-admin-key': 'admin-secret' } })).json();
  const by = Object.fromEntries(s.people.map(p => [p.person, p]));
  assert.equal(by.ana.requests, 2);
  assert.equal(by.ana.spent_usd, 2 * ONE);
  assert.equal(by.ben.monthly_cap_usd, null);
  assert.equal(by.ben.requests, 4);
});

test('keys.js creates a person key and sets a budget', () => {
  const env = { ...process.env, KIF_DB: join(mkdtempSync(join(tmpdir(), 'kif-people-')), 'k.db') };
  const run = (...a) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/keys.js', ...a], { env, encoding: 'utf8' }).trim();
  assert.match(run('create', 'acme', '--person', 'cy'), new RegExp(`^${KEY_PREFIX}[\\w-]{43}$`), 'new keys carry the new prefix');
  assert.equal(run('budget', 'acme', 'cy', '12.5'), 'cy in acme: $12.5 a month');
  assert.equal(run('budget', 'acme', 'cy', 'none'), 'cy in acme: no monthly budget');
  assert.throws(() => execFileSync(process.execPath, ['scripts/keys.js', 'budget', 'acme', 'cy', '-3'], { env, stdio: 'pipe' }));
});

test('the hold is priced at the model the request starts on, not the dearest model', async () => {
  // room for one call at gpt-oss-20b, but far less than one call at qwen3.8-27b (the dearest), let alone three rungs
  const cap = most('Question 6') * 1.2;
  assert.ok(cap < most('Question 6', 'qwen3.8-27b'));
  const fay = person('acme', 'fay', cap);
  key('kif_fay', 'acme', fay);
  assert.equal((await ask('kif_fay', 'Question 6')).status, 200);
  assert.equal(holds(fay), 0);
});

test('an escalation step holds its own cost before it runs; one the budget cannot cover never happens', async () => {
  // enough for the first rung (gpt-oss-20b) but not the next (qwen3.8-27b)
  const gus = person('acme', 'gus', most('BAD_JSON 1', 'gpt-oss-20b', true) * 1.5);
  key('kif_gus', 'acme', gus);
  calls.length = 0;
  const r = await ask('kif_gus', 'BAD_JSON 1', true), j = await r.json();
  assert.equal(r.status, 200, 'the answer it has is returned, marked as failing its gate');
  assert.deepEqual(calls, ['gpt-oss-20b'], 'qwen3.8-27b was never called');
  assert.equal(j.kif.gate.passed, false);
  assert.match(j.kif.rule, /escalation to qwen3.8-27b stopped: monthly budget/);
  assert.ok(spent(gus) <= most('BAD_JSON 1', 'gpt-oss-20b', true) * 1.5);
  assert.equal(holds(gus), 0);
});

test('with room, escalation runs, each step holding while the request is in flight', async () => {
  const hal = person('acme', 'hal', 1);
  key('kif_hal', 'acme', hal);
  calls.length = 0;
  const running = ask('kif_hal', 'BAD_JSON SLOW 2', true);
  await new Promise(r => setTimeout(r, 450)); // first rung answered (300 ms), second in flight
  assert.equal(holds(hal), 2, 'one hold per step taken so far');
  const j = await (await running).json();
  assert.ok(calls.length >= 2 && calls[1] === 'qwen3.8-27b', 'escalated to the next tier: ' + calls);
  assert.equal(holds(hal), 0, 'all released once the ledger row is written');
  assert.ok(j.kif.cost_usd > 0);
});

test('two escalating requests at the same moment never take the budget past its limit', async () => {
  const cap = most('BAD_JSON SLOW 3', 'gpt-oss-20b', true) * 2 + most('BAD_JSON SLOW 3', 'qwen3.8-27b', true) * 1.5;
  const ivy = person('acme', 'ivy', cap);
  key('kif_ivy', 'acme', ivy);
  const rs = await Promise.all([1, 2, 3].map(n => ask('kif_ivy', 'BAD_JSON SLOW ' + n, true)));
  assert.ok(rs.some(r => r.status === 200));
  assert.ok(spent(ivy) <= cap, `spent ${spent(ivy)} within ${cap}`);
  assert.equal(holds(ivy), 0);
});

// ---- item 197: revoke a key ----
test('a revoked key: works, is revoked, then 401 key_revoked on every door and MCP; the running call finishes and the spend stays', async () => {
  const { issueKey, listKeys } = await import('../src/orgs.js');
  const k = issueKey({ team: 'revo' }), other = issueKey({ team: 'revo' });
  assert.ok(k.key.startsWith(k.prefix) && k.prefix.length < 20, 'the prefix is a short start of the key');
  assert.equal((await ask(k.key, 'Question 1')).status, 200);
  const running = ask(k.key, 'SLOW 1');
  await new Promise(r => setTimeout(r, 100));
  const admin = (path, key = 'admin-secret') => fetch(base + path, { method: 'POST', headers: { 'x-admin-key': key, 'content-type': 'application/json' }, body: '{}' });
  assert.equal((await admin(`/api/keys/${k.prefix}/revoke`, 'wrong')).status, 401);
  assert.equal((await admin('/api/keys/none_such/revoke')).status, 404);
  const r = await admin(`/api/keys/${k.prefix}/revoke`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).prefix, k.prefix);
  assert.equal((await running).status, 200, 'a call already running finishes');
  const hd = { authorization: 'Bearer ' + k.key, 'content-type': 'application/json' }, post = (path, b) => fetch(base + path, { method: 'POST', headers: hd, body: JSON.stringify(b) });
  const n = calls.length, m = [{ role: 'user', content: 'hi' }];
  for (const x of [await post('/v1/chat/completions', { messages: m }), await post('/v1/messages', { max_tokens: 5, messages: m }), await post('/v1/responses', { input: 'hi' }),
    await post('/v1/messages/count_tokens', { messages: m }), await fetch(base + '/v1/models', { headers: hd }), await fetch(base + '/v1/models/gpt-oss-20b', { headers: hd }), await fetch(base + '/api/chats', { headers: hd })]) {
    assert.equal(x.status, 401, x.url);
    assert.equal((await x.json()).error.code, 'key_revoked', x.url);
  }
  const mcp = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' });
  assert.equal(mcp.status, 401);
  assert.match((await mcp.json()).error.message, /revoked/);
  assert.equal(calls.length, n, 'no upstream call');
  assert.equal(db.prepare('select count(*) n from requests where key_id=?').get(sha(k.key).slice(0, 8)).n, 2, 'its spend history is unchanged');
  assert.equal((await ask(other.key, 'Question 2')).status, 200, "the team's other key still works");
  const rows = listKeys('revo');
  assert.deepEqual(rows.map(x => !!x.revoked), [true, false]);
  assert.ok(rows.every(x => !('hash' in x)));
});

test('keys.js lists and revokes, by prefix or, for a key made before prefixes were kept, by its id', () => {
  const env = { ...process.env, KIF_DB: join(mkdtempSync(join(tmpdir(), 'kif-keys-')), 'k.db') };
  const run = (...a) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/keys.js', ...a], { env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const k = run('create', 'acme', '--person', 'cy'), id = sha(k).slice(0, 8);
  assert.match(run('list'), new RegExp(`${id}.*acme.*cy.*active`));
  assert.ok(!run('list').includes(k), 'the list never shows a whole key');
  assert.match(run('revoke', id), /revoked/);
  assert.match(run('list', 'acme'), /revoked/);
  assert.throws(() => run('revoke', 'nope'));
});

// ---- item 199: a key reads its own limits ----
const meOf = async k => (await fetch(base + '/v1/me', { headers: { authorization: 'Bearer ' + k } })).json();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is ${b}`);

test('GET /v1/me: left is the cap minus what is spent and what is held, and no other key shows in it', async () => {
  const mia = person('acme', 'mia', 0.5), noa = person('acme', 'noa', 0.123);
  key('kif_mia', 'acme', mia); key('kif_noa', 'acme', noa);
  db.prepare('update keys set monthly_cap_usd=0.01 where hash=?').run(sha('kif_mia'));
  db.prepare('update keys set monthly_cap_usd=0.077 where hash=?').run(sha('kif_noa'));
  const r = await ask('kif_mia', 'Question 1');
  near(Number(r.headers.get('x-kif-cap-left-usd')), 0.01 - ONE);
  const running = ask('kif_mia', 'SLOW 1');
  await new Promise(r => setTimeout(r, 150));
  const m = await meOf('kif_mia'), p = m.person_budget;
  assert.ok(p.held_usd > 0, 'the running call is held');
  near(p.held_usd, most('SLOW 1'));
  near(p.left_usd, 0.5 - ONE - p.held_usd);
  near(m.key.left_usd, 0.01 - m.key.spent_usd - m.key.held_usd);
  near(m.key.spent_usd, ONE);
  assert.match(m.resets_at, /-01T00:00:00\.000Z$/);
  assert.doesNotMatch(JSON.stringify(m), /0\.123|0\.077|noa/, "another person's and another key's limits are not in it");
  assert.equal(m.organisation, undefined, 'the organisation needs usage:team');
  assert.equal((await running).status, 200);
  assert.equal((await meOf('kif_mia')).person_budget.held_usd, 0);
  const free = await meOf('kif_shared');
  assert.deepEqual([free.key.monthly_cap_usd, free.key.left_usd, free.person_budget], [null, null, undefined], 'no cap: nothing is left to count');
  assert.equal((await ask('kif_shared', 'Question 1')).headers.get('x-kif-cap-left-usd'), null);
});
