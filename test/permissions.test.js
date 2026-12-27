// Per-person permission on retrieved documents: at request time the gateway resolves which source owns each named
// source and asks it whether this person may read it. Docs and Sheets are synced through their real adapters against
// the local Google stand-in; S3 through its fixture, owned by the s3 adapter. A name with no owner is denied.
import { bodies, close, chat, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HEADER_PREFIX } from '../src/brand.js';
import { ENV, doc, sheet, close as closeGoogle } from './google-standin.js';
const { syncSource } = await import('../src/sync.js');
const { ingest, load, claim } = await import('../src/ingest.js');
const { personId } = await import('../src/ledger.js');
const { ownerOf, readable } = await import('../src/sources.js');
test.after(() => { close(); closeGoogle(); });

// keys: alice and bob in acme, a team key of acme with no person, and a key of another team
const key = (team, person) => {
  const k = 'kif_perm_' + crypto.randomBytes(8).toString('hex'), pid = person && personId(team, person);
  if (pid) db.prepare('insert or ignore into people (id, team, person, monthly_cap_usd, created) values (?,?,?,null,?)').run(pid, team, person, Date.now());
  db.prepare('insert into keys (hash, team, created, person_id) values (?,?,?,?)').run(crypto.createHash('sha256').update(k).digest('hex'), team, Date.now(), pid ?? null);
  return k;
};
const ALICE = key('acme', 'alice'), BOB = key('acme', 'bob'), ACME = key('acme'), OTHER = key('globex');

// what a request naming `sources` got back, and what reached the model
const ask = async (k, sources, q) => {
  const r = await chat({ messages: [{ role: 'user', content: q }] }, { [HEADER_PREFIX + 'sources']: sources }, k);
  assert.equal(r.status, 200);
  return { used: JSON.parse(r.headers.get(HEADER_PREFIX + 'sources-used') || '[]').map(u => u.source), sent: bodies.at(-1).messages.map(m => m.content).join('\n') };
};

const RETURNS = 'How many days do I have to return unused items?';
doc('doc-returns', 'Returns policy', 'rev-1', 'Example Outfitters accepts returns of unused items within 14 days of delivery.');
sheet('sheet-hours', 'Store hours', [['Store', 'Weekday hours'], ['Harbourtown', '9:00 to 18:00']]);
await syncSource({ name: 'policy-docs', type: 'gdocs', documents: ['doc-returns'], access: { people: [{ team: 'acme', person: 'alice' }] } }, { env: ENV });
await syncSource({ name: 'store-hours', type: 'gsheets', spreadsheets: [{ id: 'sheet-hours', range: 'Hours' }], access: { teams: ['acme'] } }, { env: ENV });
const S3_FX = fileURLToPath(new URL('./fixtures/ingest/s3.json', import.meta.url));
ingest('kb-bucket', load({ name: 'kb-bucket', type: 's3', fixture: S3_FX, access: { people: [{ team: 'acme', person: 'bob' }] } }));

const KEPT = ['files_list', 'file_read', 'file_write', 'memory_list', 'memory_add', 'skills_list', 'skill_get', 'skill_put', 'kept_delete', 'connections_list', 'settings_get', 'settings_explain'];
test('each source name resolves to the adapter that owns it', async () => {
  assert.deepEqual(await Promise.all(['policy-docs', 'store-hours', 'kb-bucket'].map(async n => (await ownerOf(n)).type)), ['gdocs', 'gsheets', 's3']);
  assert.equal(await ownerOf('no-such-source'), null);
});

test('Google Docs: a person on the access list retrieves the document; anyone else gets nothing from it', async () => {
  const yes = await ask(ALICE, 'policy-docs', RETURNS);
  assert.deepEqual(yes.used, ['policy-docs']);
  assert.match(yes.sent, /within 14 days/);
  for (const k of [BOB, ACME, OTHER]) {
    const no = await ask(k, 'policy-docs', RETURNS);
    assert.deepEqual(no.used, []);
    assert.doesNotMatch(no.sent, /14 days/, 'the denied text never reaches the model');
  }
});

test('Google Sheets: every key of a listed team retrieves the rows; another team gets nothing', async () => {
  for (const k of [ALICE, BOB, ACME]) assert.deepEqual((await ask(k, 'store-hours', 'When does the Harbourtown store open on weekdays?')).used, ['store-hours']);
  const no = await ask(OTHER, 'store-hours', 'When does the Harbourtown store open on weekdays?');
  assert.deepEqual(no.used, []);
  assert.doesNotMatch(no.sent, /9:00 to 18:00/);
});

test('S3: only the listed person retrieves the object', async () => {
  const Q = 'Do gift cards expire?';
  assert.deepEqual((await ask(BOB, 'kb-bucket', Q)).used, ['kb-bucket']);
  for (const k of [ALICE, ACME, OTHER]) {
    const no = await ask(k, 'kb-bucket', Q);
    assert.deepEqual(no.used, []);
    assert.doesNotMatch(no.sent, /never expire/);
  }
});

test('"*" searches only the sources this person may read', async () => {
  const a = await ask(ALICE, '*', 'Do gift cards expire? How many days to return unused items?');
  assert.ok(!a.used.includes('kb-bucket'));
  assert.doesNotMatch(a.sent, /never expire/);
  const o = await ask(OTHER, '*', 'Do gift cards expire? How many days to return unused items?');
  assert.deepEqual(o.used.filter(s => ['policy-docs', 'store-hours', 'kb-bucket'].includes(s)), []);
});

test('deny by default: documents whose source name resolves to no owner are never retrieved', async () => {
  // ingested with no sync and no fixture load: nothing records an owner
  ingest('orphan-notes', [{ ext_id: 'n1', title: 'Gift card note', content: 'Orphan note: gift cards can be refunded in cash.' }]);
  // an owner row naming a type no adapter in this gateway handles
  claim('ghost-wiki', 'wiki-nobody-installed', null);
  ingest('ghost-wiki', [{ ext_id: 'g1', title: 'Ghost', content: 'Ghost wiki: gift cards can be refunded in cash.' }]);
  for (const name of ['orphan-notes', 'ghost-wiki']) {
    assert.equal((await ownerOf(name))?.allowed?.(name, { team: 'acme', person: 'alice' }) ?? false, false, name);
    for (const k of [ALICE, BOB, ACME, OTHER]) {
      const r = await ask(k, name, 'Can gift cards be refunded in cash?');
      assert.deepEqual(r.used, [], `${name} denied`);
      assert.doesNotMatch(r.sent, /Orphan note|Ghost wiki/);
    }
  }
  assert.deepEqual(await readable(['orphan-notes', 'ghost-wiki', 'policy-docs'], { team: 'acme', person: 'alice' }), ['policy-docs']);
});

test('a source config with a malformed access list is refused before anything is fetched', async () => {
  await assert.rejects(syncSource({ name: 'bad', type: 'gdocs', documents: ['doc-returns'], access: { people: ['alice'] } }, { env: ENV }), /"access" must be/);
  assert.equal(await ownerOf('bad'), null);
});

test('removing a person from the access list takes effect on the next sync', async () => {
  await syncSource({ name: 'policy-docs', type: 'gdocs', documents: ['doc-returns'], access: { people: [{ team: 'acme', person: 'bob' }] } }, { env: ENV });
  assert.deepEqual((await ask(ALICE, 'policy-docs', RETURNS)).used, []);
  assert.deepEqual((await ask(BOB, 'policy-docs', RETURNS)).used, ['policy-docs']);
});

test('no access list: a synced source is closed to everyone until a list is set', async () => {
  await syncSource({ name: 'unlisted-docs', type: 'gdocs', documents: ['doc-returns'] }, { env: ENV });
  assert.equal((await ownerOf('unlisted-docs')).type, 'gdocs', 'the owner is known');
  for (const k of [ALICE, BOB, ACME, OTHER]) {
    const r = await ask(k, 'unlisted-docs', RETURNS);
    assert.deepEqual(r.used, []);
    assert.doesNotMatch(r.sent, /Example Outfitters accepts returns/);
  }
  await syncSource({ name: 'unlisted-docs', type: 'gdocs', documents: ['doc-returns'], access: { teams: ['acme'] } }, { env: ENV });
  assert.deepEqual((await ask(ACME, 'unlisted-docs', RETURNS)).used, ['unlisted-docs']);
});

// ---- item 198: what a key may do ----
const { routes } = await import('../src/server.js');
const { issueKey } = await import('../src/orgs.js');
const { base, KEY } = await import('./helpers.js');
const call = (method, path, headers, body) => fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(method !== 'GET' && method !== 'DELETE' && { body: JSON.stringify(body ?? {}) }) });
const Q = { model: 'kif/gpt-oss-20b', max_tokens: 20, messages: [{ role: 'user', content: 'hello' }] };
db.prepare('insert into orgs (team, monthly_cap_usd, created) values (?,?,?)').run('rights', 5, Date.now());
const WHO = Object.fromEntries(['chat', 'usage:own', 'usage:team', 'admin'].map(s => [s, issueKey({ team: 'rights', scopes: s }).key]));
WHO.old = KEY; // made before rights existed: chat and usage:own
WHO.revoked = issueKey({ team: 'rights', scopes: 'chat,usage:own,usage:team,admin' }).key;
db.prepare('update keys set revoked=1 where hash=?').run(crypto.createHash('sha256').update(WHO.revoked).digest('hex'));
const open = Array(8).fill(200), chatOnly = ok => [401, ok, 403, 403, 403, ok, 401, 401], anyKey = ok => [401, ok, ok, ok, ok, ok, 401, 401], adminOnly = ok => [401, 403, 403, 403, ok, 403, 401, ok];
const usageAny = [401, 403, 200, 200, 200, 200, 401, 200];
//                                          who asks: [nobody, chat, usage:own, usage:team, admin, old key, revoked key, KIF_ADMIN_KEY]
const TABLE = {
  ...Object.fromEntries(['/health', '/', '/models', '/setup', '/benchmark', '/privacy', '/dashboard', '/usage', '/chat', '/orgs', '/join', '/device', '/install.sh', '/agent-setup', '/docs', '/api/config', '/api/settings', '/api/connectors/github/status', '/api/connectors/jira/status'].map(p => ['GET ' + p, { expect: open }])),
  'GET /docs/*': { path: '/docs/models', expect: open }, 'GET /assets/*': { path: '/assets/site.css', expect: open },
  'POST /v1/chat/completions': { body: Q, expect: chatOnly(200) }, 'POST /v1/messages': { body: Q, expect: chatOnly(200) },
  'POST /v1/responses': { body: { model: 'kif/gpt-oss-20b', input: 'hello' }, expect: chatOnly(200) }, 'POST /responses': { body: { model: 'kif/gpt-oss-20b', input: 'hello' }, expect: chatOnly(200) },
  'POST /v1/messages/count_tokens': { body: Q, expect: anyKey(200) },
  'GET /v1/models': { expect: anyKey(200) }, 'GET /v1/models/*': { path: '/v1/models/kif%2Fauto', expect: anyKey(200) },
  'GET /v1/me': { expect: [401, 403, 200, 200, 200, 200, 401, 401] },
  'GET /v1/documents/*': { path: '/v1/documents/doc_none', expect: anyKey(404) },
  'GET /v1/usage': { expect: usageAny }, 'GET /v1/usage/calls': { expect: usageAny }, 'GET /v1/usage/sessions': { expect: usageAny },
  'GET /v1/usage/reviews': { expect: usageAny }, 'GET /v1/usage/report': { expect: usageAny }, 'GET /v1/usage/tags/*': { path: '/v1/usage/tags/pr', expect: usageAny },
  'GET /v1/usage/live': { path: '/v1/usage/live?seconds=1', expect: usageAny },
  'GET /v1/usage/sessions/*': { path: '/v1/usage/sessions/none', expect: usageAny.map(s => s === 200 ? 404 : s) }, 'POST /v1/usage/jobs': { body: {}, expect: chatOnly(400) },
  'GET /v1/usage/calls/*': { path: '/v1/usage/calls/no-such-call', expect: usageAny.map(s => s === 200 ? 404 : s) },
  // needs chat and usage:own together; the old key has both and belongs to no person
  'GET /v1/me/export': { expect: [401, 403, 403, 403, 403, 409, 401, 401] }, 'DELETE /v1/me/data': { expect: [401, 403, 403, 403, 403, 409, 401, 401] },
  'POST /v1/feedback': { body: {}, expect: chatOnly(400) },
  'POST /api/chat/files': { body: {}, expect: chatOnly(400) },
  'GET /api/mcp-servers': { expect: chatOnly(200) }, 'PUT /api/mcp-servers/*': { path: '/api/mcp-servers/x', body: {}, expect: chatOnly(400) }, 'DELETE /api/mcp-servers/*': { path: '/api/mcp-servers/x', expect: chatOnly(404) },
  'DELETE /api/chat/files/*': { path: '/api/chat/files/upload%2Fnone', expect: chatOnly(404) },
  'GET /v1/scoreboard': { expect: chatOnly(200) }, 'POST /v1/images/generations': { body: { prompt: 'x' }, expect: chatOnly(503) },
  'GET /python/*': { path: '/python/x', expect: Array(8).fill(404) }, 'POST /api/guest': { expect: Array(8).fill(404) },
  'GET /api/kept/*': { path: '/api/kept/skill', expect: chatOnly(200) }, 'PUT /api/kept/*': { path: '/api/kept/skill/x', body: {}, expect: chatOnly(400) }, 'DELETE /api/kept/*': { path: '/api/kept/skill/x', expect: chatOnly(404) },
  'GET /api/chats': { expect: chatOnly(200) }, 'POST /api/chats/import': { body: {}, expect: chatOnly(400) }, 'GET /api/chats/*': { path: '/api/chats/no-such-chat', expect: chatOnly(404) }, 'PUT /api/chats/*': { path: '/api/chats/x', body: {}, expect: chatOnly(400) },
  'GET /api/stats': { expect: adminOnly(200) }, 'GET /api/orgs': { expect: adminOnly(200) }, 'POST /api/orgs': { body: { name: '../x' }, expect: adminOnly(400) },
  'GET /api/plans': { expect: adminOnly(200) }, 'POST /api/plans': { body: {}, expect: adminOnly(400) },
  'GET /api/orgs/*': { path: '/api/orgs/rights', expect: [401, 403, 403, 200, 200, 403, 401, 200] },
  'POST /api/orgs/*': { path: '/api/orgs/nobody/members', body: { person: 'x' }, expect: adminOnly(404) },
  'PUT /api/orgs/*': { path: '/api/orgs/nobody/provider-keys/groq', body: { key: 'x' }, expect: adminOnly(404) },
  'DELETE /api/orgs/*': { path: '/api/orgs/nobody/members/x', expect: adminOnly(404) },
  'POST /api/device': { expect: open }, 'POST /api/device/approve': { body: { user_code: 'x' }, expect: anyKey(404) }, 'POST /api/device/token': { body: {}, expect: Array(8).fill(404) },
  'GET /cli/*': { path: '/cli/none.whl', expect: Array(8).fill(404) },
  'GET /api/signin/*': { path: '/api/signin/google', expect: Array(8).fill(404) },
  'POST /api/join': { body: {}, expect: Array(8).fill(404) },
  'POST /api/keys': { body: {}, expect: adminOnly(400) }, 'POST /api/keys/*': { path: '/api/keys/none/revoke', expect: adminOnly(404) },
  'POST /mcp': { body: { jsonrpc: '2.0', id: 1, method: 'ping' }, expect: anyKey(200) }, 'GET /mcp': { expect: Array(8).fill(405) },
};
const ASKERS = [{}, ...['chat', 'usage:own', 'usage:team', 'admin', 'old', 'revoked'].map(n => ({ authorization: 'Bearer ' + WHO[n] })), { 'x-admin-key': 'admin-secret' }];

test('every route by every right: the table covers all routes, and each answers with the expected status', async () => {
  assert.deepEqual(Object.keys(TABLE).sort(), Object.keys(routes).sort(), 'a new route needs a line here');
  for (const [route, { path, body, expect }] of Object.entries(TABLE)) {
    const [method, p] = route.split(' '), got = [];
    for (const h of ASKERS) { const r = await call(method, path ?? p, h, body); await r.text(); got.push(r.status); }
    assert.deepEqual(got, expect, route);
  }
});

test('usage:team opens its own organisation only; an admin key works in x-admin-key too; a refusal names the right', async () => {
  db.prepare('insert into orgs (team, monthly_cap_usd, created) values (?,?,?)').run('rights-b', 5, Date.now());
  const other = await call('GET', '/api/orgs/rights-b', { authorization: 'Bearer ' + WHO['usage:team'] });
  assert.deepEqual([other.status, (await other.json()).error.code], [403, 'permission_denied']);
  assert.equal((await call('GET', '/api/stats', { 'x-admin-key': WHO.admin })).status, 200);
  assert.equal((await call('GET', '/api/stats', { 'x-admin-key': WHO.chat })).status, 403);
  assert.equal((await call('GET', '/api/stats', { 'x-admin-key': 'wrong' })).status, 401);
  const no = await call('POST', '/v1/messages', { authorization: 'Bearer ' + WHO.admin }, Q);
  assert.deepEqual(await no.json(), { type: 'error', error: { type: 'permission_error', message: 'this key does not have the right "chat"', code: 'permission_denied' } });
});

test('KIF_ADMIN_KEY makes the first admin key; only an admin can make a key; an unknown right is refused', async () => {
  const first = await (await call('POST', '/api/keys', { 'x-admin-key': 'admin-secret' }, { team: 'rights', scopes: ['admin'] })).json();
  assert.deepEqual(first.scopes, ['admin']);
  const second = await call('POST', '/api/keys', { authorization: 'Bearer ' + first.key }, { team: 'rights', scopes: ['chat'], monthly_cap_usd: 1 });
  assert.equal(second.status, 200);
  const k = await second.json();
  assert.equal((await call('POST', '/api/keys', { authorization: 'Bearer ' + k.key }, { team: 'rights', scopes: ['admin'] })).status, 403);
  assert.equal((await call('POST', '/api/keys', { 'x-admin-key': 'admin-secret' }, { team: 'rights', scopes: ['root'] })).status, 400);
});

test('MCP over HTTP offers each key the tools its rights allow, and refuses the others when called', async () => {
  const rpc = async (k, method, params) => (await call('POST', '/mcp', { authorization: 'Bearer ' + k }, { jsonrpc: '2.0', id: 1, method, params })).json();
  const OWN = ['call_usage', 'why_model', 'usage_summary'];
  const tools = async k => (await rpc(k, 'tools/list')).result.tools.map(t => t.name);
  assert.deepEqual(await Promise.all(['chat', 'usage:own', 'usage:team', 'admin', 'old'].map(n => tools(WHO[n]))), [['ask', 'make_pdf', 'make_slides', 'read_pdf', ...KEPT, 'whoami'], ['whoami', ...OWN], ['whoami', ...OWN], ['whoami', ...OWN, 'status', 'cost_by_tag'], ['ask', 'make_pdf', 'make_slides', 'read_pdf', ...KEPT, 'whoami', ...OWN]]);
  assert.match((await rpc(WHO.admin, 'tools/call', { name: 'ask', arguments: { prompt: 'hi' } })).error.message, /right "chat"/);
  assert.match((await rpc(WHO.chat, 'tools/call', { name: 'status', arguments: {} })).error.message, /needs the admin key/);
});

test('export and delete of an organisation or a member need the admin right, usage:team is not enough', async () => {
  for (const [m, p] of [['GET', '/api/orgs/nobody/export'], ['GET', '/api/orgs/nobody/members/x/export'], ['DELETE', '/api/orgs/nobody/data'], ['DELETE', '/api/orgs/nobody/members/x/data']]) {
    const got = [];
    for (const h of ASKERS) { const r = await call(m, p, h); await r.text(); got.push(r.status); }
    assert.deepEqual(got, adminOnly(404), m + ' ' + p);
  }
});
