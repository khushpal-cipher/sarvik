// Reading the ledger back (src/usage.js): who sees which rows, and what each view says about them.
import { base, chat, close, db, addKey } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { issueKey } from '../src/orgs.js';
const { record, personId, teamId } = await import('../src/ledger.js');
test.after(close);

const person = (team, name) => { const id = personId(team, name); db.prepare('insert or ignore into people (id, team, person, monthly_cap_usd, created) values (?,?,?,null,?)').run(id, team, name, 1); return id; };
const idOf = k => crypto.createHash('sha256').update(k).digest('hex').slice(0, 8);
const ANA = person('red', 'ana'), BEN = person('red', 'ben');
const K = { ana: issueKey({ team: 'red', personId: ANA }).key, ana2: issueKey({ team: 'red', personId: ANA }).key, ben: issueKey({ team: 'red', personId: BEN }).key,
  redLead: issueKey({ team: 'red', scopes: 'usage:team' }).key, redBot: issueKey({ team: 'red' }).key, blue: addKey('kif_blue', 'blue'), blueLead: issueKey({ team: 'blue', scopes: 'usage:team' }).key };
const get = async (path, key) => { const r = await fetch(base + path, { headers: key ? { authorization: 'Bearer ' + key } : { 'x-admin-key': 'admin-secret' } }); return { status: r.status, body: await r.json() }; };
// one ledger row as the pipeline writes it
let n = 0;
const row = (team, key, x = {}) => { const { ts, tags = {}, ...rest } = x, id = `call-${++n}`;
  record({ team: teamId(team), key_id: idOf(key), tags: JSON.stringify(tags), requested_model: 'kif/auto', baseline_model: 'claude-sonnet-5-5', tier_path: '[]', served_model: 'gpt-oss-20b', gates: '{"gate":"pass"}',
    tokens_in: 100, tokens_out: 50, actual_usd: 0.001, baseline_usd: 0.01, saved_usd: 0, cache_hit: 0, form_ok: 1, correct_checked: 0, escalations: 0, gate_failed: 0, latency_ms: 1500, upstream_ms: 1400,
    features: '{}', route_reason: 'policy:text->gpt-oss-20b', correlation_id: id, endpoint: 'openai', attempts: '[{"model":"gpt-oss-20b","lane":"groq","tokens_in":100,"tokens_out":50,"usd":0.001}]', ...rest });
  if (ts) db.prepare('update requests set ts=? where correlation_id=?').run(ts, id);
  return id; };

// ---- item 88: all calls, with your own key ----
test('history goes past 50 calls, page by page, with a person\'s own key and over all their keys', async () => {
  const mine = Array.from({ length: 120 }, (_, i) => row('red', i % 2 ? K.ana : K.ana2, { person_id: ANA }));
  const seen = []; let next = null, pages = 0;
  do { const { status, body } = await get(`/v1/usage/calls${next ? '?before=' + next : ''}`, K.ana); assert.equal(status, 200); seen.push(...body.data.map(c => c.request_id)); next = body.next; pages++; } while (next);
  assert.deepEqual([pages, seen], [3, mine.toReversed()], 'every call once, newest first');
  const { body } = await get('/v1/usage/calls?limit=1', K.ana);
  assert.deepEqual([body.scope, body.data[0].person, body.data[0].model, body.data[0].cost_usd, body.data[0].outcome, body.data[0].seconds], ['own', 'ana', 'gpt-oss-20b', 0.001, 'form checked only', 1.5]);
});

test('no key ever sees a row outside its scope: another person, another team, or the whole ledger', async () => {
  const ben = row('red', K.ben, { person_id: BEN }), bot = row('red', K.redBot), blue = row('blue', K.blue);
  const ids = async (key, q = '') => (await get('/v1/usage/calls?limit=200' + q, key)).body.data?.map(c => c.request_id);
  assert.deepEqual(await ids(K.ben), [ben]);
  assert.deepEqual(await ids(K.redBot), [bot], 'a key of no person sees its own calls only');
  assert.deepEqual(await ids(K.blue), [blue]);
  const red = await ids(K.redLead, '&scope=team');
  assert.ok(red.includes(ben) && red.includes(bot) && red.includes('call-1') && !red.includes(blue));
  assert.deepEqual(await ids(K.blueLead, '&scope=team'), [blue]);
  assert.deepEqual(await ids(K.redLead), [], 'its own calls: it made none');
  const all = await ids(null);
  assert.ok(all.includes(ben) && all.includes(blue));
  assert.deepEqual(await ids(null, '&team=blue'), [blue]);
  // asking for more than the key's right is a 403 that names it; a team name never widens a scope
  for (const [key, q, status] of [[K.ana, '?scope=team', 403], [K.ana, '?scope=all', 403], [K.redLead, '?scope=all', 403], [K.redLead, '?scope=all&team=blue', 403], [K.redLead, '?scope=team&team=blue', 400], [K.ana, '?team=blue', 400], [K.ana, '?scope=x', 400], [null, '?scope=own', 400]])
    assert.equal((await get('/v1/usage/calls' + q, key)).status, status, q);
  // an id that two teams share (a key id is 8 characters of a hash) still stays inside the team
  row('blue', K.redBot);
  assert.deepEqual(await ids(K.redBot), [bot]);
});

test('filters by time, model, session and tag; a wrong one is refused by name', async () => {
  const key = issueKey({ team: 'filters' }).key, old = row('filters', key, { ts: Date.now() - 3 * 864e5, tags: { pr: '7' } }), now = row('filters', key, { served_model: 'qwen3.8-27b', session_id: 's_1', tags: { pr: '8' } });
  const ids = async q => (await get('/v1/usage/calls?' + q, key)).body.data.map(c => c.request_id);
  assert.deepEqual(await ids(''), [now, old]);
  assert.deepEqual([await ids('since=24h'), await ids('until=' + new Date(Date.now() - 864e5).toISOString()), await ids('model=qwen3.8-27b'), await ids('session=s_1'), await ids('tag=pr=7')], [[now], [old], [now], [now], [old]]);
  for (const q of ['since=yesterday', 'limit=0', 'limit=201', 'before=x', 'tag=pr']) { const r = await get('/v1/usage/calls?' + q, key); assert.equal(r.status, 400, q); assert.match(r.body.error.message, new RegExp(q.split('=')[0])); }
});

test('a real call is in the caller\'s history under the x-request-id the answer had, without its text', async () => {
  const r = await chat({ messages: [{ role: 'user', content: 'Say REPLY_secretword please' }] }, {}, K.ben);
  const { body } = await get('/v1/usage/calls?limit=1', K.ben);
  assert.equal(body.data[0].request_id, r.headers.get('x-request-id'));
  assert.doesNotMatch(JSON.stringify(body), /secretword/);
});
