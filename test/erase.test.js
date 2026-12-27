// Items 117 and 118: everything stored about a person or an organisation can be taken out as one JSON, and deleted so that
// it is nowhere in the database file, while the ledger's amounts and the other organisation stay as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fakeUpstream, startGateway } from './spawn.js';

const ADMIN = { 'x-admin-key': 'adm' };
async function stack() {
  const dir = mkdtempSync(join(tmpdir(), 'kif-erase-')), file = join(dir, 'l.db');
  const up = await fakeUpstream(b => 'answer about ' + b.messages.at(-1).content); // the answer repeats the question, so its marker is in the answer too
  const env = { KIF_DB: file, KIF_ADMIN_KEY: 'adm', FAKE_UPSTREAM_URL: up.url, KIF_SECRET_KEY: 'a test secret' };
  const start = n => startGateway({ env, log: join(dir, 'log' + n) });
  const gws = [await start(0)];
  const call = async (method, path, headers, body, gw = gws[0]) => { const r = await fetch(gw.url + path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json() }; };
  return { dir, file, gws, start, call,
    holds: word => readdirSync(dir).filter(f => f.startsWith('l.db') && readFileSync(join(dir, f)).includes(word)),
    read: f => { const db = new DatabaseSync(file, { readOnly: true }); db.exec('pragma busy_timeout = 5000'); try { return f(db); } finally { db.close(); } },
    end: async () => { for (const g of gws) if (g.child.exitCode == null && g.child.signalCode == null) await g.stop('SIGKILL'); up.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const bearer = k => ({ authorization: 'Bearer ' + k });
const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await f()) return; await new Promise(r => setTimeout(r, 20)); } assert.fail('waited too long'); };

// One person leaves their word in every place that can hold text.
async function fill(s, key, word, who) {
  const h = bearer(key), q = { model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: 'please ' + word }] };
  const a = await fetch(s.gws[0].url + '/v1/chat/completions', { method: 'POST', body: JSON.stringify(q), headers: { ...h, 'content-type': 'application/json', 'x-kif-data-version': 'v1', 'idempotency-key': 'job-' + word, 'x-kif-tags': `ticket=${word},job=${word}`, 'x-correlation-id': 'cid-' + word } });
  assert.equal(a.status, 200); await a.text();
  for (const [m, p, b] of [['PUT', '/api/chats/chat-' + who, { messages: q.messages, title: word }], ['POST', '/api/chat/files', { chat: 'chat-' + who, name: word + '.txt', data: Buffer.from('file ' + word).toString('base64') }],
    ['POST', '/v1/feedback', { request_id: 'cid-' + word, good: true }], ['POST', '/v1/usage/jobs', { job: word, status: 'done' }], ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'make_pdf', arguments: { text: word, title: word } } }],
    ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'file_write', arguments: { name: word, text: word } } }], ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_add', arguments: { text: word } } }]]) { const r = await s.call(m, p, h, b); assert.equal(r.status, 200, `${m} ${p} ${JSON.stringify(r.body)}`); }
}
async function people(s) {
  for (const [t, ps] of [['TEAMONE', ['AdaMARK', 'BobMARK']], ['TEAMTWO', ['CamMARK']]]) {
    await s.call('POST', '/api/orgs', ADMIN, { name: t, monthly_cap_usd: 50 });
    for (const p of ps) s[p] = (await s.call('POST', `/api/orgs/${t}/members`, ADMIN, { person: p, monthly_cap_usd: 5 })).body.key;
    await s.call('POST', `/api/orgs/${t}/invites`, ADMIN, { person: 'Invited' + t });
    assert.equal((await s.call('PUT', `/api/orgs/${t}/provider-keys/groq`, ADMIN, { key: 'provider-key-' + t })).status, 200);
  }
  await fill(s, s.AdaMARK, 'adaWORD', 'ada'); await fill(s, s.BobMARK, 'bobWORD', 'bob'); await fill(s, s.CamMARK, 'camWORD', 'cam');
}
const team = t => db => db.prepare('select r.id, r.actual_usd, r.tokens_in, r.served_model from requests r where team = (select team from chats where id=?) order by id').all(t);
const totals = db => db.prepare('select count(*) n, sum(actual_usd) usd, sum(tokens_in) tin from requests').get();

test('a person: the count changes nothing, the wrong name changes nothing, then their word is nowhere and the amounts stay', async () => {
  const s = await stack();
  try {
    await people(s);
    // Ada also wrote in a chat Bob started, and an open source names her
    await s.call('PUT', '/api/chats/chat-bob', bearer(s.AdaMARK), { messages: [{ role: 'user', content: 'please bobWORD' }], title: 'bobWORD' });
    const db = new DatabaseSync(s.file); db.prepare('insert into sources (name, type, access, updated) values (?,?,?,1)').run('kb', 's3', JSON.stringify({ people: [{ team: 'TEAMONE', person: 'AdaMARK' }, { team: 'TEAMONE', person: 'BobMARK' }] })); db.close();
    const before = s.read(totals), bobs = s.read(d => JSON.stringify(d.prepare("select * from chats where id<>'chat-ada'").all()));

    const dry = await s.call('DELETE', '/v1/me/data', bearer(s.AdaMARK));
    assert.equal(dry.status, 200);
    const { dry_run, deleted, ledger_rows_kept_without_names, not_covered } = dry.body;
    assert.deepEqual([dry_run, ledger_rows_kept_without_names], [true, 1]);
    assert.deepEqual(deleted, { chats: 1, documents: 1, sources: 1, answers: 1, idempotency: 1, feedback: 1, jobs: 1, made: 1, kept: 2, mcp_servers: 0, rate: deleted.rate, invites: 0, people: 1, keys: 1, access_lists: 1 });
    assert.deepEqual(not_covered, { chats_started_by_others: 1, chats_without_a_name: 0, files_without_a_name: 0, answers_without_a_name: 0 });
    assert.equal((await s.call('DELETE', '/v1/me/data', bearer(s.AdaMARK), { confirm: 'BobMARK' })).status, 400);
    assert.deepEqual([s.holds('adaWORD').length > 0, s.holds('AdaMARK').length > 0], [true, true], 'nothing is gone yet, and the check can see it');

    const done = await s.call('DELETE', '/v1/me/data', bearer(s.AdaMARK), { confirm: 'AdaMARK' });
    assert.deepEqual([done.status, done.body.dry_run, done.body.deleted], [200, false, deleted]);
    assert.equal((await s.call('GET', '/v1/me', bearer(s.AdaMARK))).status, 401, 'the key is gone too');
    await s.gws[0].stop('SIGTERM');
    assert.deepEqual(['adaWORD', 'AdaMARK', Buffer.from('adaWORD').toString('base64')].map(s.holds), [[], [], []], 'not in any table, not in the raw file');
    assert.deepEqual(s.read(totals), before, 'the bills still add up');
    assert.equal(s.read(d => JSON.stringify(d.prepare('select * from chats').all())), bobs, 'the other chats are as they were');
    assert.ok(s.holds('bobWORD').length && s.holds('camWORD').length);
    assert.equal(s.read(d => d.prepare("select access from sources where name='kb'").get().access), '{"people":[{"team":"TEAMONE","person":"BobMARK"}]}');
  } finally { await s.end(); }
});

test('an organisation: all of it goes, the other one is untouched, and its spend is still in the totals', async () => {
  const s = await stack();
  try {
    await people(s);
    const others = d => JSON.stringify([...['chats', 'documents', 'answers', 'idempotency', 'feedback', 'made', 'kept', 'keys', 'people', 'orgs', 'invites', 'provider_keys', 'requests']].map(t => d.prepare(`select * from ${t}`).all().filter(r => JSON.stringify(r).match(/camWORD|CamMARK|TEAMTWO/))));
    const before = s.read(totals), two = s.read(others), rows = s.read(team('chat-ada'));
    assert.equal((await s.call('DELETE', '/api/orgs/TEAMONE/data', bearer(s.AdaMARK), { confirm: 'TEAMONE' })).status, 403);
    const dry = (await s.call('DELETE', '/api/orgs/TEAMONE/data', ADMIN)).body;
    assert.deepEqual([dry.deleted.chats, dry.deleted.keys, dry.deleted.people, dry.deleted.invites, dry.deleted.provider_keys, dry.deleted.orgs, dry.ledger_rows_kept_without_names], [2, 2, 2, 1, 1, 1, 2]);
    assert.equal((await s.call('DELETE', '/api/orgs/TEAMONE/data', ADMIN, { confirm: 'TEAMONE' })).status, 200);
    assert.equal((await s.call('DELETE', '/api/orgs/TEAMONE/data', ADMIN)).status, 200, 'its bare ledger rows are still there to count');
    await s.gws[0].stop('SIGTERM');
    for (const w of ['adaWORD', 'bobWORD', 'AdaMARK', 'BobMARK', 'TEAMONE']) assert.deepEqual(s.holds(w), [], w);
    assert.deepEqual(s.read(totals), before);
    assert.deepEqual(s.read(d => rows.map(r => ({ ...d.prepare('select id, actual_usd, tokens_in, served_model from requests where id=?').get(r.id) }))), rows.map(r => ({ ...r })));
    assert.equal(s.read(others), two);
  } finally { await s.end(); }
});

test('calls still running when the key is erased, in two processes, write nothing back', async () => {
  const s = await stack();
  try {
    await people(s);
    s.gws.push(await s.start(1));
    const ask = (gw, i) => fetch(gw.url + '/v1/chat/completions', { method: 'POST', headers: { ...bearer(s.AdaMARK), 'content-type': 'application/json', 'x-kif-data-version': 'v2', 'idempotency-key': 'late' + i, 'x-kif-tags': 'ticket=lateWORD' },
      body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: `SLEEP_900 lateWORD ${i}` }] }) }).then(async r => { await r.text(); return r.status; });
    const late = s.gws.map(ask);
    await until(() => s.read(d => d.prepare('select count(*) n from idempotency where result is null').get().n === 2));
    assert.equal((await s.call('DELETE', '/api/orgs/TEAMONE/members/AdaMARK/data', ADMIN, { confirm: 'AdaMARK' })).status, 200);
    assert.deepEqual(await Promise.all(late), [200, 200], 'the caller still gets the answer that was paid for');
    const rows = s.read(d => d.prepare('select person_id, key_id, tags, correlation_id, actual_usd from requests order by id desc limit 2').all());
    for (const r of rows) assert.deepEqual([r.person_id, r.key_id, r.tags, r.correlation_id, r.actual_usd > 0], [null, null, '{}', null, true]);
    for (const g of s.gws) await g.stop('SIGTERM');
    assert.deepEqual(['lateWORD', 'adaWORD', 'AdaMARK'].map(s.holds), [[], [], []]);
  } finally { await s.end(); }
});

test('the export holds what the delete would remove, no secret, no one else, and can be put into an empty database', async () => {
  const s = await stack();
  try {
    await people(s);
    const mine = (await s.call('GET', '/v1/me/export', bearer(s.AdaMARK))).body, all = (await s.call('GET', '/api/orgs/TEAMONE/export', ADMIN)).body;
    const text = JSON.stringify(mine);
    for (const w of ['please adaWORD', 'answer about please adaWORD', 'file adaWORD', 'adaWORD.txt', 'AdaMARK']) assert.ok(text.includes(w), w);
    assert.doesNotMatch(text, /bobWORD|camWORD|BobMARK|CamMARK|TEAMTWO/);
    assert.ok(JSON.stringify(all).includes('bobWORD'));
    assert.doesNotMatch(JSON.stringify(all), /camWORD|CamMARK|TEAMTWO/);
    const secrets = s.read(d => [...d.prepare('select hash v from keys').all(), ...d.prepare('select hash v from invites').all(), ...d.prepare('select sealed v from provider_keys').all()].map(r => r.v));
    for (const v of [...secrets, s.AdaMARK, s.BobMARK]) assert.ok(!JSON.stringify([mine, all]).includes(v), 'no hash, sealed key or key');
    // a table added later must be named in src/erase.js, or here when it holds nothing about a person
    const known = s.read(d => d.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all().map(t => t.name).filter(t => !['erased', 'processes', 'running', 'plans'].includes(t)));
    assert.deepEqual(Object.keys(all.tables).sort(), known.sort());
    const { deleted, ledger_rows_kept_without_names: kept } = (await s.call('DELETE', '/v1/me/data', bearer(s.AdaMARK))).body;
    for (const [t, rows] of Object.entries(mine.tables)) if (!['requests', 'reservations', 'rate'].includes(t)) assert.equal(rows.length, deleted[t], t);
    assert.equal(mine.tables.requests.length, kept);
    // into an empty database of the same shape: what the export left out is filled with a stand-in
    const empty = new DatabaseSync(':memory:');
    for (const { sql } of s.read(d => d.prepare("select sql from sqlite_master where type='table' and name not like 'sqlite_%'").all())) empty.exec(sql);
    for (const [t, rows] of Object.entries(all.tables)) {
      const cols = empty.prepare(`pragma table_info(${t})`).all();
      rows.forEach((r, i) => empty.prepare(`insert into ${t} (${cols.map(c => c.name)}) values (${cols.map(() => '?')})`).run(...cols.map(c => c.name in r ? (r[c.name] !== null && typeof r[c.name] === 'object' ? JSON.stringify(r[c.name]) : r[c.name]) : c.notnull || c.pk ? 'left out ' + i : null)));
      assert.equal(empty.prepare(`select count(*) n from ${t}`).get().n, rows.length, t);
    }
    assert.deepEqual({ ...empty.prepare('select title, messages from chats where id=?').get('chat-ada') }, s.read(d => ({ ...d.prepare('select title, messages from chats where id=?').get('chat-ada') })));
  } finally { await s.end(); }
});

test('two people of one name are told apart by id; a name nobody has is a 404', async () => {
  const s = await stack();
  try {
    await people(s);
    await s.call('DELETE', '/api/orgs/TEAMONE/members/AdaMARK', ADMIN);
    await s.call('POST', '/api/orgs/TEAMONE/members', ADMIN, { person: 'AdaMARK' });
    const two = await s.call('DELETE', '/api/orgs/TEAMONE/members/AdaMARK/data', ADMIN, { confirm: 'AdaMARK' });
    assert.equal(two.status, 409);
    const [, old] = /(p_\w+) \(removed\)/.exec(two.body.error.message);
    assert.equal((await s.call('DELETE', `/api/orgs/TEAMONE/members/${old}/data`, ADMIN, { confirm: 'AdaMARK' })).body.deleted.chats, 1);
    assert.equal(s.read(d => d.prepare("select count(*) n from people where person='AdaMARK'").get().n), 1, 'the new one stays');
    assert.equal((await s.call('DELETE', '/api/orgs/TEAMONE/members/Nobody/data', ADMIN)).status, 404);
    assert.equal((await s.call('GET', '/api/orgs/NOTEAM/export', ADMIN)).status, 404);
  } finally { await s.end(); }
});
