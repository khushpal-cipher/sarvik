import { base, close, db, KEY, lastRow } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const { personId } = await import('../src/ledger.js');
test.after(close);

const rpc = (msg, headers = {}, key = KEY) => fetch(base + '/mcp', { method: 'POST',
  headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
  body: typeof msg === 'string' ? msg : JSON.stringify(msg) });
const call = (name, args, headers, key) => rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } }, headers, key);

const KEPT = ['files_list', 'file_read', 'file_write', 'memory_list', 'memory_add', 'skills_list', 'skill_get', 'skill_put', 'kept_delete', 'connections_list', 'settings_get', 'settings_explain'];
test('MCP over HTTP: initialize, a 202 notification, and tools/list without the admin key leaves out the whole-ledger tools', async () => {
  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(init.status, 200);
  assert.match(init.headers.get('content-type'), /application\/json/);
  const j = await init.json();
  assert.equal(j.id, 1);
  assert.equal(j.result.protocolVersion, '2025-06-18');
  const note = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(note.status, 202);
  assert.equal(await note.text(), '');
  const list = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.deepEqual(list.result.tools.map(t => t.name), ['ask', 'make_pdf', 'make_slides', 'read_pdf', ...KEPT, 'whoami', 'call_usage', 'why_model', 'usage_summary']);
  const admin = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { 'x-admin-key': 'admin-secret' })).json();
  assert.deepEqual(admin.result.tools.map(t => t.name), ['ask', 'make_pdf', 'make_slides', 'read_pdf', ...KEPT, 'whoami', 'call_usage', 'why_model', 'usage_summary', 'status', 'cost_by_tag']);
});

test('MCP over HTTP: ask goes through the pipeline under the caller\'s key and lands in the ledger as door mcp', async () => {
  const r = await (await call('ask', { prompt: 'Say REPLY_mcphttp please' })).json();
  assert.equal(r.result.content[0].text, 'Here it is: mcphttp');
  assert.match(r.result.content[1].text, /^kif: \{/);
  const row = lastRow();
  assert.equal(row.endpoint, 'mcp');
  assert.equal(row.key_id != null && row.key_id !== 'mcp', true, 'recorded under the caller\'s key, not the stdio team');
});

test('MCP over HTTP: the ledger tools need the admin key; with it, status answers', async () => {
  const no = await (await call('status', {})).json();
  assert.equal(no.error.code, -32602);
  assert.match(no.error.message, /needs the admin key/);
  const yes = await (await call('status', {}, { 'x-admin-key': 'admin-secret' })).json();
  assert.match(yes.result.content[0].text, /req/);
});

test('MCP over HTTP: no key, a bad key, a foreign browser origin, a batch and bad JSON are refused', async () => {
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, {}, 'kif_nope')).status, 401);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'http://localhost:3000' })).status, 200);
  const batch = await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
  assert.equal(batch.status, 400);
  assert.equal((await batch.json()).error.code, -32600);
  const junk = await rpc('{not json');
  assert.equal(junk.status, 400);
  assert.equal((await junk.json()).error.code, -32700);
  const get = await fetch(base + '/mcp', { headers: { authorization: 'Bearer ' + KEY } });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
});

test('MCP over HTTP: ask respects a person\'s strict budget: a call the budget cannot cover never runs', async () => {
  const pid = personId('mcpteam', 'bo');
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(pid, 'mcpteam', 'bo', 1e-9, Date.now());
  db.prepare('insert into keys (hash,team,created,person_id) values (?,?,?,?)').run(crypto.createHash('sha256').update('kif_bo_mcp').digest('hex'), 'mcpteam', Date.now(), pid);
  const before = db.prepare('select count(*) n from requests').get().n;
  const r = await (await call('ask', { prompt: 'Say REPLY_never' }, {}, 'kif_bo_mcp')).json();
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /^quota_exceeded: monthly budget of \$1e-9 for bo/);
  assert.equal(db.prepare('select count(*) n from requests').get().n, before, 'no model call, no ledger row');
  assert.equal(db.prepare('select count(*) n from reservations where person_id=?').get(pid).n, 0, 'no hold left behind');
});

test('stdio MCP still works without a key', async () => {
  const { handle } = await import('../src/mcp.js');
  const l = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(l.result.tools.map(t => t.name), ['ask', 'make_pdf', 'make_slides', 'read_pdf', ...KEPT, 'whoami', 'call_usage', 'why_model', 'usage_summary', 'status', 'cost_by_tag']);
});

test('an ask over stdio is in the ledger as mcp too', async () => {
  const { handle } = await import('../src/mcp.js');
  const r = await handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'ask', arguments: { prompt: 'Say REPLY_stdio please' } } });
  assert.match(JSON.stringify(r), /stdio/);
  const row = lastRow();
  assert.deepEqual([row.endpoint, row.key_id], ['mcp', 'mcp']);
});
