// Concurrency: identical requests share one upstream call (no stampede, nobody billed twice);
// different requests each get their own call and their own correct ledger row.
import { base, chat, close, addKey, bodies, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

test.after(close);
const rows = prefix => db.prepare("select * from requests where correlation_id like ? order by id").all(prefix + '%');

test('25 simultaneous identical requests: one upstream call, 25 x 200 with one answer, 1 priced row + 24 cache hits', async () => {
  const key = addKey('kif_conc_same', 'conc');
  const before = bodies.length;
  const q = { model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: 'SLEEP_300 REPLY_shared-answer What is the SLA?' }] };
  const res = await Promise.all(Array.from({ length: 25 }, (_, i) =>
    chat(q, { 'x-kif-data-version': 'kb-1', 'x-correlation-id': `same-${i}` }, key)));
  assert.deepEqual(res.map(r => r.status), Array(25).fill(200));
  const answers = new Set(await Promise.all(res.map(async r => (await r.json()).choices[0].message.content)));
  assert.deepEqual([...answers], ['Here it is: shared-answer']);
  assert.equal(bodies.length - before, 1, 'exactly one upstream call');
  const r = rows('same-');
  assert.equal(r.length, 25);
  assert.equal(r.filter(x => !x.cache_hit && x.actual_usd > 0).length, 1, 'one priced upstream row');
  assert.equal(r.filter(x => x.cache_hit && x.actual_usd === 0).length, 24, '24 cache hits at $0');
});

test('25 simultaneous different requests: 25 upstream calls, 25 correct rows, no interleaving', async () => {
  const key = addKey('kif_conc_diff', 'conc2');
  const before = bodies.length;
  const res = await Promise.all(Array.from({ length: 25 }, (_, i) => chat({ model: 'kif/gpt-oss-20b',
    messages: [{ role: 'user', content: `SLEEP_${50 + (i % 5) * 40} REPLY_answer-${i} question ${i}` }] },
    { 'x-kif-data-version': 'kb-1', 'x-correlation-id': `diff-${i}` }, key)));
  const got = await Promise.all(res.map(r => r.json()));
  got.forEach((b, i) => {
    assert.equal(b.choices[0].message.content, `Here it is: answer-${i}`, `response ${i} got its own answer`);
    assert.equal(b.kif.correlation_id, `diff-${i}`);
  });
  assert.equal(bodies.length - before, 25);
  const r = rows('diff-');
  assert.equal(r.length, 25);
  assert.deepEqual(new Set(r.map(x => x.correlation_id)), new Set(got.map((_, i) => `diff-${i}`)));
  assert.ok(r.every(x => !x.cache_hit && x.actual_usd > 0 && x.tokens_in === 100 && x.tokens_out === 50), 'every row whole and priced');
});

// ---- item 43: calls running at the same moment, per key ----
const gate = async (n, f) => { process.env.KIF_CONCURRENCY = n; try { return await f(); } finally { delete process.env.KIF_CONCURRENCY; } };
const slow = (key, text = 'SLEEP_400 slow', extra = {}) => chat({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: text }], ...extra }, {}, key);

test('limit 2, three calls at once: one 429 with Retry-After 1, no model call for it, and the next call works', () => gate('2', async () => {
  const key = addKey('kif_conc_cap', 'cap2'), other = addKey('kif_conc_cap_other', 'cap2'), before = bodies.length;
  const [rs, free] = await Promise.all([Promise.all([1, 2, 3].map(i => slow(key, `SLEEP_400 slow ${i}`))), slow(other, 'SLEEP_400 another key')]);
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 200, 429]);
  const no = rs.find(r => r.status === 429);
  assert.equal(no.headers.get('retry-after'), '1');
  const e = (await no.json()).error;
  assert.equal(e.code, 'too_many_concurrent');
  assert.match(e.message, /2 calls/);
  assert.equal(free.status, 200, 'another key has its own count');
  assert.equal(bodies.length - before, 3, 'the refused call reached no model');
  for (const r of rs) if (r.status === 200) await r.text();
  assert.equal((await slow(key, 'fourth')).status, 200);
}));

test('the slot comes back after an error, a stream, and a client that hung up; /mcp shares the count', () => gate('1', async () => {
  const key = addKey('kif_conc_slot', 'cap1');
  assert.equal((await chat({ messages: [] }, {}, key)).status, 400);
  assert.equal((await slow(key, 'ERROR_500_ALL')).status, 502);
  assert.match(await (await slow(key, 'streamed', { stream: true })).text(), /\[DONE\]/);
  const ac = new AbortController();
  const left = fetch(base + '/v1/chat/completions', { method: 'POST', signal: ac.signal, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: 'SLEEP_3000 leaves early' }] }) }).catch(e => e);
  await new Promise(r => setTimeout(r, 150));
  assert.equal((await slow(key, 'while it runs')).status, 429);
  const mcp = await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
  assert.equal(mcp.status, 429);
  ac.abort(); await left;
  await new Promise(r => setTimeout(r, 100)); // well before the 3 s answer
  assert.equal((await slow(key, 'after the hang-up')).status, 200);
}));

// ---- items 195, 51, 203, 204: money limits, with real calls at the same moment against two gateway processes ----
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startGateway, fakeUpstream } from './spawn.js';

const sha = k => crypto.createHash('sha256').update(k).digest('hex');
const { callMax, holdTtlMs } = await import('../src/pipeline.js');
const PRICE = (await import('../src/upstream.js')).config().models.find(m => m.id === 'gpt-oss-20b').price;
const COST = 100 * PRICE.in / 1e6 + 1000 * PRICE.out / 1e6; // one greedy gpt-oss-20b answer of 1,000 tokens
const HOLD = (text, max_tokens = 1000) => callMax(PRICE, { model: 'kif/gpt-oss-20b', max_tokens, messages: [{ role: 'user', content: text }] });
async function pair(f, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kif-money-')), up = await fakeUpstream(undefined, { greedy: true });
  const e = { KIF_DB: join(dir, 'l.db'), FAKE_UPSTREAM_URL: up.url, KIF_ADMIN_KEY: 'adm', ...env };
  const gws = [await startGateway({ env: e, log: join(dir, 'a') }), await startGateway({ env: e, log: join(dir, 'b') })];
  const file = new DatabaseSync(e.KIF_DB);
  file.exec('pragma busy_timeout = 5000');
  const send = (gw, key, text, body = {}) => fetch(gw.url + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', max_tokens: 1000, messages: [{ role: 'user', content: text }], ...body }) })
    .then(async r => ({ status: r.status, headers: r.headers, ...await r.json() }), () => ({ status: 'dead' }));
  const newKey = (k, team, { cap = null, person = null } = {}) => file.prepare('insert into keys (hash, team, created, monthly_cap_usd, person_id) values (?,?,?,?,?)').run(sha(k), team, Date.now(), cap, person);
  const spent = (where = '1=1') => file.prepare(`select coalesce(sum(actual_usd),0) s, count(*) n from requests where ${where}`).get();
  try { await f({ gws, file, up, send, newKey, spent }); }
  finally { file.close(); for (const g of gws) if (g.child.exitCode == null && g.child.signalCode == null) await g.stop('SIGKILL'); up.close(); rmSync(dir, { recursive: true, force: true }); }
}
const count = rs => Object.fromEntries([...new Set(rs.map(r => r.status))].sort().map(s => [s, rs.filter(r => r.status === s).length]));

test('a key with a cap of $0.001: 20 calls at once over two processes stay under it, and the refused ones reach no provider', () => pair(async ({ gws, up, send, newKey, spent }) => {
  newKey('kif_cap_a', 'capped', { cap: 0.001 });
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => send(gws[i % 2], 'kif_cap_a', `SLEEP_400 n${10 + i}`)));
  const fit = Math.floor(0.001 / HOLD('SLEEP_400 n10'));
  assert.ok(fit >= 2 && 20 * COST > 0.007, 'twenty of these would cost seven times the cap');
  assert.deepEqual(count(rs), { 200: fit, 429: 20 - fit });
  assert.equal(up.calls, fit, 'no provider call for a refused one');
  assert.ok(spent().s <= 0.001 && spent().n === fit, `spent ${spent().s}`);
  const no = rs.find(r => r.status === 429);
  assert.equal(no.error.code, 'quota_exceeded');
  assert.match(no.error.message, /monthly cap of \$0\.001 for this key: the call to gpt-oss-20b could cost up to \$[\d.]+, and \$[\d.]+ is left/);
  assert.equal(no.headers.get('retry-after'), '5', 'the money is only held by running calls: ask again soon');
  const later = await send(gws[0], 'kif_cap_a', 'too big', { max_tokens: 2700 });
  assert.equal(later.status, 429);
  assert.ok(Number(later.headers.get('retry-after')) > 5, 'nothing is running: not before next month');
}));

test('no max_tokens in the request: a key with a cap gets one, so its worst case is known', () => pair(async ({ gws, up, send, newKey, spent, file }) => {
  newKey('kif_cap_b', 'capped', { cap: 0.0035 });
  const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(i => send(gws[i % 2], 'kif_cap_b', `SLEEP_300 n${i}`, { max_tokens: undefined })));
  assert.deepEqual(count(rs), { 200: 2, 429: 4 });
  assert.equal(up.calls, 2);
  assert.ok(spent().s <= 0.0035);
  assert.equal(file.prepare('select count(*) n from reservations').get().n, 0);
}));

test('a person and an organisation, 40 calls over two processes, one killed half way: neither limit is passed, and the held money comes back', () => pair(async ({ gws, up, send, newKey, spent, file }) => {
  const [a, b] = gws, H = HOLD('SLEEP_1500 w10'), ORG = COST * 8.2 + H * 11, PERSON = COST * 4.2 + H * 3; // room for 8 finished calls and 11 running ones
  file.prepare('insert into orgs (team, monthly_cap_usd, created) values (?,?,?)').run('crash', ORG, Date.now());
  file.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run('p_crash', 'crash', 'pat', PERSON, Date.now());
  newKey('kif_pat', 'crash', { person: 'p_crash' }); newKey('kif_service', 'crash');
  const one = (i, ms) => send(gws[i % 2], i % 4 < 2 ? 'kif_pat' : 'kif_service', `SLEEP_${ms} w${10 + i}`);
  const wave = (n, ms, at = 0) => Array.from({ length: n }, (_, i) => one(at + i, ms));
  const first = await Promise.all(wave(8, 100)); // some finished spend first
  assert.deepEqual(count(first), { 200: 8 });
  const early = [10, 11, 14, 15].map(i => one(i, 1500)); // two on each process get in for certain, however busy the machine is
  await new Promise(r => setTimeout(r, 200));
  const second = Promise.all([...early, ...Array.from({ length: 32 }, (_, i) => 8 + i).filter(i => ![10, 11, 14, 15].includes(i)).map(i => one(i, 1500))]);
  await new Promise(r => setTimeout(r, 700)); // every one of them is now running or refused
  await b.stop('SIGKILL');
  const rs = await second, c = count(rs);
  assert.ok(c.dead > 0 && c[200] > 0 && c[429] > 0, `some of each: ${JSON.stringify(c)}`);
  assert.ok(up.calls * COST <= ORG, `all the provider calls together, the killed ones too, cost ${up.calls * COST} of ${ORG}`);
  assert.ok(spent("person_id='p_crash'").s <= PERSON);
  assert.equal(up.calls, 19, 'and as many went through as fit');

  const me = async k => (await fetch(a.url + '/v1/me', { headers: { authorization: 'Bearer ' + k } })).json();
  assert.ok(file.prepare('select count(*) n from reservations').get().n > 0, 'the killed calls still hold their money');
  assert.equal((await send(a, 'kif_service', 'before the holds expire')).status, 429);
  file.prepare('update reservations set created = created - ?').run(holdTtlMs() + 1000); // the time passes
  assert.equal((await me('kif_pat')).person_budget.held_usd, 0);
  assert.equal((await send(a, 'kif_service', 'after')).status, 200, 'the money is free again');
  assert.equal(file.prepare('select count(*) n from reservations').get().n, 0);
}));
