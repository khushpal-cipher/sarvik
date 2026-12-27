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

// ---- item 95: sessions ----
test('one session is one line with its calls, tokens and cost added up; another person\'s sessions are not in it', async () => {
  const key = issueKey({ team: 'ses', personId: person('ses', 'cy') }).key, other = issueKey({ team: 'ses', personId: person('ses', 'di') }).key, pid = personId('ses', 'cy');
  row('ses', key, { person_id: pid, session_id: 's_a', ts: Date.now() - 5000 }); row('ses', key, { person_id: pid, session_id: 's_b' });
  row('ses', key, { person_id: pid, session_id: 's_a', served_model: 'qwen3.8-27b', actual_usd: 0.004, correct_checked: 1 }); row('ses', other, { person_id: personId('ses', 'di'), session_id: 's_c' });
  const { body } = await get('/v1/usage/sessions', key), [a, b] = body.data;
  assert.deepEqual(body.data.map(s => [s.session, s.calls, s.cost_usd, s.tokens_in, s.person]), [['s_a', 2, 0.005, 200, 'cy'], ['s_b', 1, 0.001, 100, 'cy']]);
  assert.deepEqual([a.models.sort(), a.not_checked_usd, a.saved_usd, b.saved_usd], [['gpt-oss-20b', 'qwen3.8-27b'], 0.001, 0.006, 0]);
  assert.ok(Date.parse(a.last) - Date.parse(a.first) >= 4000);
  const p1 = (await get('/v1/usage/sessions?limit=1', key)).body, p2 = (await get('/v1/usage/sessions?limit=1&before=' + p1.next, key)).body;
  assert.deepEqual([p1.data[0].session, p2.data[0].session, p2.next], ['s_a', 's_b', null]);
});

// ---- item 141: own usage, broken down ----
test('own usage is broken down by model, day and tag, and every breakdown adds up to the total', async () => {
  const key = issueKey({ team: 'sum' }).key;
  row('sum', key, { tags: { task: 'code', team: 'x=y' } }); row('sum', key, { served_model: 'qwen3.8-27b', actual_usd: 0.003, ts: Date.UTC(2026, 10, 30, 23) }); row('sum', key, { served_model: null, form_ok: 0, actual_usd: 0, baseline_usd: 0 });
  const { body } = await get('/v1/usage', key);
  assert.deepEqual([body.totals.calls, body.totals.cost_usd, body.totals.not_checked_usd, body.totals.saved_usd, body.totals.failed, body.totals.list_price_models], [3, 0.004, 0.004, 0, 1, ['claude-sonnet-5-5']]);
  for (const g of ['by_model', 'by_day', 'by_endpoint']) assert.ok(Math.abs(body[g].reduce((s, x) => s + x.cost_usd, 0) - 0.004) < 1e-9, g);
  assert.equal(body.by_day.at(-1).day, '2026-11-30', 'days are UTC');
  assert.deepEqual(body.by_tag.map(t => t.tag).sort(), ['task=code', 'team=x=y']);
  assert.equal((await get('/v1/usage?since=2026-12-01', key)).body.totals.calls, 2);
  const none = (await get('/v1/usage', issueKey({ team: 'sum' }).key)).body;
  assert.deepEqual([none.totals.calls, none.totals.cost_usd, none.by_model], [0, 0, []]);
});

// ---- items 142 and 219: one call, looked up later by its request id ----
test('a request id says later why that model was chosen, what was tried and what each try cost, to its own team only', async () => {
  const sent = await chat({ messages: [{ role: 'user', content: 'Give me JSON please' }], response_format: { type: 'json_object' } }, { 'x-correlation-id': 'ticket-4711' }, K.ben);
  assert.equal(sent.status, 200);
  const { body } = await get('/v1/usage/calls/ticket-4711', K.ben);
  assert.deepEqual([body.request_id, body.same_request_id, body.request.kind, body.escalations], ['ticket-4711', 1, 'json', 1]);
  assert.deepEqual(body.tried.map(t => t.passed), [false, true], 'the first model gave broken JSON, the next one passed');
  assert.equal(body.model_calls.length, 2);
  assert.ok(Math.abs(body.model_calls.reduce((s, c) => s + c.usd, 0) - body.cost_usd) < 1e-9, 'the tries add up to the cost');
  assert.match(body.explained[0], /^The task was read as "json" \(from the request itself\)/);
  assert.equal((await get('/v1/usage/calls/ticket-4711?scope=team', K.redLead)).body.sources, undefined, 'a colleague sees no document titles');
  for (const k of [K.ana, K.blue, K.blueLead]) assert.equal((await get('/v1/usage/calls/ticket-4711', k)).status, 404);
  assert.equal((await get('/v1/usage/calls/ticket-4711?scope=team', K.blueLead)).status, 404);
  const named = await chat({ model: 'kif/gpt-oss-120b', messages: [{ role: 'user', content: 'hi' }] }, {}, K.ben);
  assert.match((await get('/v1/usage/calls/' + named.headers.get('x-request-id'), K.ben)).body.explained[0], /asked for gpt-oss-120b by name/);
});

// ---- items 140 to 143: the same over MCP ----
test('MCP: whoami, call_usage, why_model and usage_summary answer under the caller\'s own rights', async () => {
  const tool = async (key, name, args = {}) => { const r = await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const { result, error } = await r.json(); return error ?? (result.isError ? { refused: result.content[0].text } : JSON.parse(result.content[0].text)); };
  const w = await tool(K.ben, 'whoami');
  assert.deepEqual([w.team, w.person, w.scopes], ['red', 'ben', ['chat', 'usage:own']]);
  assert.ok(w.person_budget.spent_usd > 0);
  const chatOnly = issueKey({ team: 'red', scopes: 'chat' }).key, c = await tool(chatOnly, 'whoami');
  assert.deepEqual([c.team, c.scopes, c.key], ['red', ['chat'], undefined], 'no spend without usage:own');
  assert.match((await tool(chatOnly, 'usage_summary')).message, /usage:own/);
  const http = (await get('/v1/usage', K.ben)).body;
  assert.deepEqual((await tool(K.ben, 'usage_summary')).totals, http.totals);
  const own = await tool(K.ben, 'call_usage', { limit: 2 });
  assert.deepEqual([own.data.length, own.data.every(x => x.person === 'ben')], [2, true]);
  assert.equal((await tool(K.ben, 'why_model', { request_id: 'ticket-4711' })).tried.length, 2);
  assert.match((await tool(K.ana, 'why_model', { request_id: 'ticket-4711' })).refused, /no call with the request id/);
  assert.match((await tool(K.ben, 'usage_summary', { scope: 'team' })).refused, /usage:team/);
  assert.ok((await tool(K.redLead, 'usage_summary', { scope: 'team' })).totals.calls > http.totals.calls);
});

// ---- items 97, 91, 93, 92: by one tag ----
test('cost per workflow: each value with its calls, sessions and cost per session, and what had no such tag', async () => {
  const key = issueKey({ team: 'wf' }).key, wf = workflow => ({ tags: { workflow } });
  row('wf', key, { ...wf('nightly'), session_id: 's_1' }); row('wf', key, { ...wf('nightly'), session_id: 's_1' }); row('wf', key, { ...wf('nightly'), session_id: 's_2' });
  row('wf', key, wf('triage')); row('wf', key);
  const { body } = await get('/v1/usage/tags/workflow', key);
  assert.deepEqual(body.data.map(w => [w.value, w.calls, w.sessions, w.cost_usd, w.cost_per_session_usd]), [['nightly', 3, 2, 0.003, 0.0015], ['triage', 1, 0, 0.001, null]]);
  assert.deepEqual(body.without_this_tag, { calls: 1, cost_usd: 0.001 });
  row('wf', key, { tags: { feature: 'EPIC-1' } });
  assert.deepEqual((await get('/v1/usage/tags/feature', key)).body.data.map(f => [f.value, f.cost_usd]), [['EPIC-1', 0.001]]);
});

test('cost per pull request: calls on the branch from before it was opened count, shared branches and other repositories never mix', async () => {
  const key = issueKey({ team: 'prs' }).key, t = (repo, branch, pr) => row('prs', key, { tags: { repo, branch, ...(pr && { pr }) } });
  t('a/x', 'feat', null); t('a/x', 'feat', null); t('a/x', 'feat', '7'); // two calls before the pull request existed
  t('a/y', 'feat', null);                                                // the same branch name in another repository
  t('a/y', 'other', '7');                                                // the same number in another repository
  t('a/x', 'main', '5'); t('a/x', 'main', null);                         // main carries many pull requests: nothing is guessed
  t('a/x', 'twice', '8'); t('a/x', 'twice', '9'); t('a/x', 'twice', null); // one branch, two pull requests: not guessed either
  const { body } = await get('/v1/usage/tags/pr', key);
  const of = (repo, v) => { const r = body.data.find(x => x.repo === repo && x.value === v); return [r.calls, r.calls_before_it_was_opened]; };
  assert.deepEqual([of('a/x', '7'), of('a/y', '7'), of('a/x', '5'), of('a/x', '8'), of('a/x', '9')], [[3, 2], [1, 0], [1, 0], [1, 0], [1, 0]]);
  assert.equal(body.without_this_tag.calls, 3);
  // another team's pull request with the same names changes nothing here
  row('blue', K.blue, { tags: { repo: 'a/y', branch: 'feat', pr: '99' } });
  assert.deepEqual((await get('/v1/usage/tags/pr', key)).body, body);
});

test('cost per finished job: whoever ran it says how it ended, and the failed ones are part of the price', async () => {
  const key = issueKey({ team: 'job' }).key, job = j => row('job', key, { tags: { job: j } });
  job('a'); job('a'); job('b'); job('c');
  const end = (k, body) => fetch(base + '/v1/usage/jobs', { method: 'POST', headers: { authorization: 'Bearer ' + k, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await get('/v1/usage/tags/job', key)).body.jobs.cost_per_finished_job_usd, null, 'none is finished, so there is no price');
  assert.equal((await end(key, { job: 'a', status: 'done' })).status, 200); assert.equal((await end(key, { job: 'b', status: 'failed' })).status, 200);
  assert.deepEqual([(await end(key, { job: 'zz', status: 'done' })).status, (await end(key, { job: 'a', status: 'maybe' })).status, (await end(K.blue, { job: 'a', status: 'failed' })).status], [404, 400, 404]);
  const { body } = await get('/v1/usage/tags/job', key);
  assert.deepEqual(body.jobs, { done: 1, failed: 1, open: 1, cost_usd: 0.004, cost_of_done_usd: 0.002, cost_per_finished_job_usd: 0.004 });
  assert.deepEqual(Object.fromEntries(body.data.map(j => [j.value, j.status])), { a: 'done', b: 'failed', c: 'open' });
});

// ---- item 96: a team, per person ----
test('usage:team sees its organisation per person without the admin key; an admin sees every organisation by name', async () => {
  const eva = person('lab', 'eva'), k = issueKey({ team: 'lab', personId: eva }).key, bot = issueKey({ team: 'lab' }).key, lead = issueKey({ team: 'lab', scopes: 'usage:team' }).key;
  row('lab', k, { person_id: eva, actual_usd: 0.005 }); row('lab', bot);
  const { body } = await get('/v1/usage?scope=team', lead);
  assert.deepEqual(body.by_person.map(p => [p.person, p.key_id, p.cost_usd]), [['eva', null, 0.005], [null, idOf(bot), 0.001]]);
  assert.equal(body.by_team, undefined);
  assert.equal((await get('/v1/usage', k)).body.by_person, undefined, 'an own view names nobody else');
  const all = (await get('/v1/usage')).body;
  assert.deepEqual(all.by_team.filter(t => ['lab', 'ses'].includes(t.team)).map(t => [t.team, t.cost_usd]).sort(), [['lab', 0.006], ['ses', 0.007]]);
});

// ---- items 99 and 100: one run, step by step, and what stands out ----
test('an agent run is one session: its steps in order, each tool call tied to the step that brought the result, the cost adding up', async () => {
  const key = issueKey({ team: 'run' }).key, tools = [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object', properties: {} } } }], user = { role: 'user', content: 'Weather in Berlin please' };
  const turn = messages => chat({ model: 'kif/gpt-oss-20b', messages, tools }, {}, key);
  assert.equal((await turn([user])).status, 200);
  const call = { id: 'call_x', type: 'function', function: { name: 'get_weather', arguments: '{}' } };
  db.prepare("update requests set tool_trail=? where team=?").run(JSON.stringify({ offered: ['get_weather'], called: [{ id: 'call_x', name: 'get_weather' }], results: [] }), teamId('run'));
  assert.equal((await turn([user, { role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'call_x', content: '21 degrees' }])).status, 200);
  const list = (await get('/v1/usage/sessions', key)).body.data;
  assert.deepEqual([list.length, list[0].calls], [1, 2], 'two calls of one task are one session');
  const { body } = await get('/v1/usage/sessions/' + list[0].session, key);
  assert.deepEqual(body.steps.map(s => [s.step, s.tools_called, s.tool_results]), [[1, [{ id: 'call_x', name: 'get_weather', result_in_step: 2 }], []], [2, [], [{ id: 'call_x', name: 'get_weather' }]]]);
  assert.equal(body.cost_usd, list[0].cost_usd);
  assert.ok(body.steps.every(s => s.starts_after_seconds >= 0));
  assert.doesNotMatch(JSON.stringify(body), /21 degrees|Berlin/);
  assert.equal((await get('/v1/usage/sessions/' + list[0].session, K.blue)).status, 404, 'another team cannot open it');
  assert.equal((await get('/v1/usage/sessions/' + list[0].session + '?scope=team', K.blueLead)).status, 404);
});

test('a review names what stands out and what it cost, says nothing about a clean run, and calls no model', async () => {
  const key = issueKey({ team: 'rev' }).key, one = '[{"model":"m","usd":0.001}]', at = x => ({ session_id: 's_bad', attempts: one, ...x });
  row('rev', key, at({ tokens_in: 1000 })); row('rev', key, at({ served_model: null, form_ok: 0, gate_failed: 1, actual_usd: 0.002 }));
  row('rev', key, at({ tokens_in: 9000, actual_usd: 0.02, attempts: '[{"model":"a","usd":0.015},{"model":"b","usd":0.005}]', tool_trail: '{"offered":["t"],"called":[{"id":"1","name":"t"}],"results":[]}' }));
  row('rev', key, { session_id: 's_ok', correct_checked: 1, attempts: one });
  row('rev', key, { session_id: 's_raw', form_ok: 0, gates: '{"gate":"off"}', attempts: one, tier_path: '[{"ok":true}]', correct_checked: 0, actual_usd: 0.0001 });
  const before = db.prepare('select count(*) n from requests').get().n, { body } = await get('/v1/usage/reviews', key), of = id => body.data.find(s => s.session === id).review;
  assert.deepEqual(Object.fromEntries(of('s_bad').map(f => [f.kind, f.cost_usd ?? null])), { failed: 0.002, extra_model_calls: 0.015, growing_context: null, one_expensive_call: 0.02, no_tool_result: null, not_checked: 0.023 });
  assert.deepEqual(of('s_ok'), []);
  assert.deepEqual(of('s_raw').map(f => f.kind), ['not_checked'], 'an unchecked raw stream did not fail');
  assert.equal(body.data[0].session, 's_bad', 'the most expensive first');
  assert.equal(db.prepare('select count(*) n from requests').get().n, before);
});

// ---- item 98: live ----
test('the live view sends each finished call of its scope once, resumes after the last id seen, and stops when the key is revoked', async () => {
  const key = issueKey({ team: 'live' }).key, open = async (headers = {}, q = '') => { const r = await fetch(base + '/v1/usage/live' + q, { headers: { authorization: 'Bearer ' + key, ...headers } }); assert.equal(r.status, 200); return r; };
  const s = await open(), ids = t => [...t.matchAll(/"request_id":"([^"]+)"/g)].map(m => m[1]);
  const a = row('live', key); row('blue', K.blue); const b = row('live', key);
  await new Promise(r => setTimeout(r, 700));
  db.prepare('update keys set revoked=1 where substr(hash,1,8)=?').run(idOf(key));
  const text = await s.text(); // the stream ends by itself
  assert.deepEqual(ids(text), [a, b], 'no row of another team');
  db.prepare('update keys set revoked=null where substr(hash,1,8)=?').run(idOf(key));
  const first = /^id: (\d+)/m.exec(text)[1];
  assert.deepEqual(ids(await (await open({ 'last-event-id': first }, '?seconds=1')).text()), [b]);
  const five = await Promise.all(Array.from({ length: 5 }, () => open({}, '?seconds=1')));
  assert.equal((await get('/v1/usage/live', key)).status, 429);
  await Promise.all(five.map(r => r.text()));
  assert.equal((await get('/v1/usage/live?scope=team', key)).status, 403);
});

// ---- item 101: the month ----
test('the monthly report: only that month, next to the one before, and a CSV whose parts add up and that runs no formula', async () => {
  const pid = person('mon', '=cmd()'), key = issueKey({ team: 'mon', personId: pid }).key, lead = issueKey({ team: 'mon', scopes: 'usage:team' }).key, on = (m, d, x) => row('mon', key, { person_id: pid, ts: Date.UTC(2026, m - 1, d), ...x });
  on(9, 30, { actual_usd: 0.007 }); on(10, 1, { tags: { workflow: 'w,1' } }); on(10, 31, { served_model: 'qwen3.8-27b', actual_usd: 0.002 }); on(11, 1);
  const { body } = await get('/v1/usage/report?month=2026-10&scope=team', lead);
  assert.deepEqual([body.month, body.totals.calls, body.totals.cost_usd, body.month_before], ['2026-10', 2, 0.003, { month: '2026-09', calls: 1, cost_usd: 0.007 }]);
  assert.deepEqual([body.by_workflow[0].value, body.by_person[0].person], ['w,1', '=cmd()']);
  const r = await fetch(base + '/v1/usage/report?month=2026-10&scope=team&format=csv', { headers: { authorization: 'Bearer ' + lead } }), csv = await r.text();
  assert.match(r.headers.get('content-type'), /text\/csv/);
  const lines = csv.trim().split('\r\n'), money = p => lines.filter(l => l.startsWith(`2026-10,${p},`)).reduce((n, l) => n + Number(l.split(',').at(-5)), 0);
  assert.ok(lines.some(l => l.startsWith("2026-10,person,'=cmd(),")), 'the name is text, not a formula');
  assert.ok(lines.some(l => l.startsWith('2026-10,tag,"workflow=w,1",')));
  for (const p of ['total', 'person', 'model', 'day']) assert.ok(Math.abs(money(p) - 0.003) < 1e-9, p);
  assert.equal((await get('/v1/usage/report?month=2026-13', key)).status, 400);
});
