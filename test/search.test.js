// Items 121 and 122: web search over MCP and with x-kif-tools: web, against stand-ins of both providers.
import { base, bodies, script, chat, close, db, KEY } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { issueKey } from '../src/orgs.js';

const seen = []; let reply = null;
const server = http.createServer((req, res) => { let raw = ''; req.on('data', d => raw += d); req.on('end', () => {
  seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw && JSON.parse(raw) });
  const [status, body, headers] = reply ?? [200, req.method === 'POST' ? { query: 'q', results: [{ title: 'Node 24', url: 'https://nodejs.org', content: 'Node 24 is out', score: 1, published_date: '2026-01-02' }], usage: { credits: 1 } }
    : { web: { results: [{ title: 'Node 24', url: 'https://nodejs.org', description: 'Node 24 is out', page_age: '2026-01-02' }] } }];
  res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body));
}); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
test.after(() => { server.closeAllConnections(); server.close(); return close(); });
const rpc = async (method, params, key = KEY) => (await (await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
const find = (args, key) => rpc('tools/call', { name: 'web_search', arguments: args }, key), last = () => db.prepare('select * from requests order by id desc limit 1').get();
const Q = text => ({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: text }] });
const NODE = { title: 'Node 24', url: 'https://nodejs.org', text: 'Node 24 is out', date: '2026-01-02' };

test('without a key search is not offered, and asking for it says why', async () => {
  assert.ok(!(await rpc('tools/list')).tools.some(t => t.name === 'web_search'));
  const r = await find({ query: 'x' }); assert.ok(r.isError); assert.match(r.content[0].text, /KIF_SEARCH_KEY is not set/);
  const c = await chat(Q('x'), { 'x-kif-tools': 'web' }); assert.equal(c.status, 400); assert.match((await c.json()).error.message, /web search is not set up/);
  Object.assign(process.env, { KIF_SEARCH_KEY: 'search-secret', KIF_SEARCH_URL: `http://127.0.0.1:${server.address().port}/s` });
  assert.ok((await rpc('tools/list')).tools.some(t => t.name === 'web_search'));
});

test('a search over MCP is one ledger row without the words searched for, and both providers give the same shape', async () => {
  for (const name of ['tavily', 'brave']) {
    process.env.KIF_SEARCH = name;
    const r = await find({ query: 'node release words', limit: 3, since: 'week' }), s = seen.at(-1), row = last();
    assert.deepEqual(JSON.parse(r.content[0].text), { results: [NODE], cost_usd: 0 });
    if (name === 'tavily') { assert.equal(s.headers.authorization, 'Bearer search-secret'); assert.deepEqual(s.body, { query: 'node release words', max_results: 3, search_depth: 'basic', include_published_date: true, time_range: 'week' }); }
    else { assert.equal(s.headers['x-subscription-token'], 'search-secret'); assert.equal(s.url, '/s?q=node+release+words&count=3&text_decorations=false&freshness=pw'); }
    assert.deepEqual([row.requested_model, row.served_model, row.actual_usd, row.endpoint, row.form_ok], ['web_search', 'search/' + name, 0, 'mcp', 1]);
    assert.doesNotMatch(JSON.stringify(row), /release words|search-secret/);
  }
  process.env.KIF_SEARCH = 'tavily';
});

test('with x-kif-tools: web the model searches while it answers, and a price is counted', async () => {
  process.env.KIF_SEARCH_USD = '0.005';
  const n = bodies.length;
  script.push({ body: { choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'web_search', arguments: '{"query":"node"}' } }] } }], usage: { prompt_tokens: 100, completion_tokens: 10 } } });
  const r = await chat(Q('Is Node 24 out?'), { 'x-kif-tools': 'web' }), j = await r.json(), rows = db.prepare('select * from requests order by id desc limit 3').all();
  assert.deepEqual(j.kif.tools_run.map(t => [t.name, t.ok]), [['web_search', true]]);
  assert.deepEqual(JSON.parse(bodies[n + 1].messages.at(-1).content).results, [NODE]);
  assert.equal(rows[1].served_model, 'search/tavily'); assert.equal(rows[1].actual_usd, 0.005);
  assert.equal(new Set(rows.map(x => x.correlation_id)).size, 1); assert.equal(new Set(rows.map(x => x.session_id)).size, 1);
  assert.ok(Math.abs(j.kif.cost_usd - rows.reduce((s, x) => s + x.actual_usd, 0)) < 1e-9);
  const poor = issueKey({ team: 'web', cap: 0.004 }), k = seen.length, no = await find({ query: 'x' }, poor.key ?? poor);
  assert.ok(no.isError); assert.match(no.content[0].text, /monthly limit of this key/); assert.equal(seen.length, k, 'nothing was sent');
  assert.equal(db.prepare('select count(*) n from reservations').get().n, 0); delete process.env.KIF_SEARCH_USD;
});

test('a provider that refuses, redirects or sends nonsense is a plain error without its words, and a failed row', async () => {
  for (const [r, re] of [[[401, { detail: { error: 'SECRET words' } }], /refused the key of this gateway/], [[432, {}], /no searches left/], [[429, {}], /busy/], [[500, {}], /answered 500/], [[200, { nope: 1 }], /could not be read/], [[302, {}, { location: 'http://127.0.0.1:1/' }], /could not be reached/]]) {
    reply = r; const x = await find({ query: 'x' }); assert.ok(x.isError); assert.match(x.content[0].text, re); assert.doesNotMatch(x.content[0].text, /SECRET|search-secret/);
    assert.deepEqual([last().served_model, last().form_ok, last().actual_usd], [null, 0, 0]);
  }
  reply = null; const n = seen.length;
  for (const a of [{ query: ' ' }, { query: 'x'.repeat(401) }, { query: 'x', limit: 11 }, { query: 'x', since: 'constructor' }]) assert.ok((await find(a)).isError);
  process.env.KIF_OFFLINE = '1'; assert.match((await find({ query: 'x' })).content[0].text, /KIF_OFFLINE/); delete process.env.KIF_OFFLINE;
  assert.equal(seen.length, n, 'nothing was sent');
});
