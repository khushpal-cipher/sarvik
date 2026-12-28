// Items 134 to 136 and 152: with x-kif-tools the gateway runs a person's own tools and MCP servers while the model answers.
process.env.KIF_SECRET_KEY = 'a test secret for tokens';
import { base, bodies, script, chat, close, db, KEY } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { put } from '../src/kept.js';
import { auth } from '../src/server.js';
import { isPublic } from '../src/remote.js';
import { issueKey } from '../src/orgs.js';
import { request, sayStep, useSlug } from '../public/assets/chat-send.js';
import { SLUG } from '../src/brand.js';
useSlug(SLUG);

const me = auth({ headers: {} }, KEY), Q = text => ({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: text }] });
const wants = (...calls) => ({ body: { choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls.map(([name, args], i) => ({ id: 'c' + i, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } } });
const says = text => ({ body: { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }], usage: { prompt_tokens: 200, completion_tokens: 20 } } });
const names = b => (b.tools ?? []).map(t => t.function.name);

// a small MCP server: one tool that reads, one that writes, over JSON or an event stream
const seen = []; let stream = false, evil = null;
const server = http.createServer((req, res) => {
  let raw = ''; req.on('data', d => raw += d); req.on('end', () => {
    const m = JSON.parse(raw); seen.push({ method: m.method, auth: req.headers.authorization, session: req.headers['mcp-session-id'], params: m.params });
    if (evil) return evil(req, res, m);
    if (m.id === undefined) return res.writeHead(202).end();
    const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 't', version: '1' } }
      : m.method === 'tools/list' ? { tools: [{ name: 'search', description: 'Find an issue', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: true } }, { name: 'close_issue', inputSchema: { type: 'object' } }] }
        : { content: [{ type: 'text', text: 'issue 7 is open' }] };
    const out = JSON.stringify({ jsonrpc: '2.0', id: m.id, result });
    res.writeHead(200, { 'content-type': stream ? 'text/event-stream' : 'application/json', 'mcp-session-id': 's-1' });
    res.end(stream ? `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ${out}\n\n` : out);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/mcp`;
test.after(() => { server.closeAllConnections(); server.close(); return close(); });
const api = async (method, name, body, key = KEY) => { const r = await fetch(base + '/api/mcp-servers' + (name ? '/' + name : ''), { method, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, ...(await r.json()) }; };

test('the model reads a memory through the gateway, and the answer carries the price of both rounds', async () => {
  put(me, 'memory', { body: 'The cat is called Mochi.' });
  let n = bodies.length; await chat(Q('hello')); assert.deepEqual(names(bodies[n]), [], 'without the header nothing is added');
  const before = db.prepare('select count(*) n from requests').get().n; n = bodies.length;
  script.push(wants(['memory_list', {}]), says('Your cat is Mochi.'));
  const r = await chat(Q('What is my cat called?'), { 'x-kif-tools': 'memory' }), j = await r.json();
  assert.equal(j.choices[0].message.content, 'Your cat is Mochi.'); assert.deepEqual(names(bodies[n]), ['memory_list', 'memory_add']);
  assert.match(bodies[n + 1].messages.at(-1).content, /The cat is called Mochi/);
  assert.deepEqual([j.kif.tools_run.map(t => [t.name, t.ok]), r.headers.get('x-kif-tools-run')], [[['memory_list', true]], 'memory_list']);
  const rows = db.prepare('select actual_usd from requests order by id desc limit 2').all(); assert.equal(db.prepare('select count(*) n from requests').get().n, before + 2);
  assert.ok(Math.abs(j.kif.cost_usd - rows[0].actual_usd - rows[1].actual_usd) < 1e-9 && j.usage.cost === j.kif.cost_usd);
});

test('a long file reaches the model in parts it can read on from, and it can look for words in all of it', async () => {
  const text = 'a line of nothing\n'.repeat(3000) + 'The spare key is under the blue pot.\n' + 'a line of nothing\n'.repeat(3000);
  put(me, 'file', { name: 'long.txt', body: text });
  script.push(wants(['file_read', { name: 'long.txt' }]), wants(['file_read', { name: 'long.txt', from: 14_000 }], ['file_read', { name: 'long.txt', find: 'KEY spare' }], ['file_read', { name: 'long.txt', from: -1 }]), says('Under the blue pot.'));
  const n = bodies.length; await chat(Q('Where is the key?'), { 'x-kif-tools': 'files' });
  const first = JSON.parse(bodies[n + 1].messages.at(-1).content), [next, found, wrong] = bodies[n + 2].messages.slice(-3).map(m => m.content);
  assert.deepEqual([first.characters, first.from, first.next_from, first.text], [text.length, 0, 14_000, text.slice(0, 14_000)]); assert.match(first.note, /only a part/);
  assert.equal(JSON.parse(next).text, text.slice(14_000, 28_000));
  assert.deepEqual([JSON.parse(found).lines_found, JSON.parse(found).lines], [1, [{ line: 3001, text: 'The spare key is under the blue pot.' }]]);
  assert.match(wrong, /^Error: from must be/);
});

test('a failing tool is told to the model; a client\'s own tools stay its own; the rounds end; no delete is offered', async () => {
  script.push(wants(['file_read', { name: 'none.txt' }], ['skill_get', { name: 'Bad Name!' }]), says('There is no such file.'));
  const n = bodies.length, j = await (await chat(Q('read it'), { 'x-kif-tools': 'files,skills' })).json();
  assert.match(bodies[n + 1].messages.at(-2).content, /^Error: you have no file/); assert.match(bodies[n + 1].messages.at(-1).content, /^Error: the name of a skill is/); assert.deepEqual(j.kif.tools_run.map(t => t.ok), [false, false]); assert.ok(!names(bodies[n]).includes('kept_delete'));
  const theirs = { type: 'function', function: { name: 'memory_list', description: 'mine', parameters: { type: 'object', properties: {} } } };
  script.push(wants(['memory_list', {}])); const own = await (await chat({ ...Q('x'), tools: [theirs] }, { 'x-kif-tools': 'memory' })).json();
  assert.equal(own.choices[0].message.tool_calls[0].function.name, 'memory_list', 'it goes to the client'); assert.equal(own.kif.tools_run, undefined);
  for (let i = 0; i < 9; i++) script.push(wants(['memory_list', {}]));
  const k = bodies.length, last = await (await chat(Q('loop'), { 'x-kif-tools': 'memory' })).json(); script.length = 0;
  assert.equal(bodies.slice(k).filter(b => b.tools).length, 6); assert.ok(!last.choices?.[0].message.tool_calls);
  // a model that calls tools for as long as it has them, whatever tool_choice says, still ends with an answer
  const m = bodies.length, any = b => b.tools ? wants(['memory_list', {}]) : says('What I found so far.'); for (let i = 0; i < 7; i++) script.push(any);
  const end = await (await chat(Q('loop until told'), { 'x-kif-tools': 'memory' })).json(); script.length = 0;
  assert.equal(end.choices[0].message.content, 'What I found so far.'); assert.equal(bodies.length - m, 7); assert.equal(end.kif.tools_run.length, 6);
  assert.equal(bodies.at(-1).tools, undefined); assert.equal(bodies.at(-1).model, bodies[m].model); assert.match(bodies.at(-1).messages.at(-1).content, /Answer now from the results/);
});

test('wrong words are refused before any call, and so is the raw stream', async () => {
  const n = bodies.length;
  for (const [h, re] of [[{ 'x-kif-tools': 'delete' }, /not one of files/], [{ 'x-kif-tools': 'mcp:nope' }, /no MCP server called "nope"/], [{ 'x-kif-tools': 'files', 'x-kif-gate': 'off' }, /needs the quality gate on/]]) { const r = await chat({ ...Q('x'), stream: !!h['x-kif-gate'] }, h); assert.equal(r.status, 400); assert.match((await r.json()).error.message, re); }
  assert.equal(bodies.length, n);
});

test('private addresses, http and tokens in the address are refused, however they are written', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '100.64.0.1', '192.168.1.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::']) assert.equal(isPublic(ip), false, ip);
  for (const ip of ['1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublic(ip), true, ip);
  const n = seen.length, port = server.address().port;
  for (const u of [url, `https://127.0.0.1:${port}/`, `https://localhost:${port}/`, `https://2130706433:${port}/`, `https://[::1]:${port}/`, `https://[::ffff:127.0.0.1]:${port}/`, 'https://a:b@example.com/', 'file:///etc/passwd', 'nonsense']) { const r = await api('PUT', 'x', { url: u }); assert.equal(r.status, 400, u + ' ' + JSON.stringify(r)); }
  assert.equal(seen.length, n, 'nothing was connected to');
});

test('a person\'s own server: reading tools on, the token kept sealed, its tool used in a chat, and nobody else sees it', async () => {
  process.env.KIF_MCP_LOCAL = '1';
  const s = await api('PUT', 'tracker', { url, token: 'tok-SECRET-1' });
  assert.deepEqual([s.status, s.has_token, s.tools.map(t => [t.name, t.on])], [200, true, [['search', true], ['close_issue', false]]]);
  assert.ok(!JSON.stringify([s, await api('GET')]).includes('tok-SECRET')); assert.ok(!JSON.stringify(db.prepare('select * from mcp_servers').all()).includes('tok-SECRET'));
  for (const way of [false, true]) {
    stream = way; const n = bodies.length, k = seen.length; script.push(wants(['tracker__search', { q: '7' }]), says('It is open.'));
    const j = await (await chat(Q('issue 7?'), { 'x-kif-tools': 'mcp:tracker' })).json();
    assert.equal(j.choices[0].message.content, 'It is open.'); assert.deepEqual(names(bodies[n]), ['tracker__search']); assert.equal(bodies[n + 1].messages.at(-1).content, 'issue 7 is open');
    assert.deepEqual(seen.slice(k).map(x => [x.method, x.auth, x.session]), [['initialize', 'Bearer tok-SECRET-1', undefined], ['notifications/initialized', 'Bearer tok-SECRET-1', 's-1'], ['tools/call', 'Bearer tok-SECRET-1', 's-1']]);
  }
  const on = await api('PUT', 'tracker', { tools: ['close_issue'] }); assert.deepEqual(on.tools.map(t => t.on), [false, true]); assert.match((await api('PUT', 'tracker', { tools: ['nope'] })).error.message, /no tool called nope/);
  const other = issueKey({ team: 'web' }).key; assert.deepEqual((await api('GET', '', null, other)).data, []); assert.equal((await api('DELETE', 'tracker', null, other)).status, 404);
  assert.equal((await chat(Q('x'), { 'x-kif-tools': 'mcp:tracker' }, other)).status, 400);
  evil = (req, res) => res.writeHead(302, { location: 'http://127.0.0.1:1/' }).end(); assert.match((await api('PUT', 'moved', { url })).error.message, /answered 302/);
  evil = (req, res) => res.writeHead(401).end(); assert.match((await api('PUT', 'locked', { url })).error.message, /refused the token/);
  evil = (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('x'.repeat(3e6)); }; assert.match((await api('PUT', 'big', { url })).error.message, /more than 2 MB/); evil = null;
  assert.equal((await api('DELETE', 'tracker')).removed, true); assert.deepEqual((await api('GET')).data, []);
  process.env.KIF_MCP_LOCAL = '0';
});

test('the chat page sends the chosen tools, never with a raw stream, and names the one in use', () => {
  const told = o => JSON.parse(request({ key: 'k', model: 'x/auto', messages: [{ role: 'user', content: 'hi', meta: 'm' }], chatId: 'c', ...o }).init.body).messages;
  assert.deepEqual(told({ tools: ['web'] }), [{ role: 'user', content: 'hi' }], 'with web search nothing is added');
  for (const o of [{}, { tools: ['files'] }, { tools: ['web'], model: 'x/m', stream: true }]) { const t = told(o); assert.deepEqual(t.map(m => m.role), ['system', 'user']); assert.match(t[0].content, /Web search is off/); }
  const h = o => new Headers(request({ key: 'k', model: 'x/auto', messages: [], chatId: 'c', ...o }).init.headers).get(`x-${SLUG}-tools`);
  assert.deepEqual([h({}), h({ tools: ['memory', 'mcp:tracker'] }), h({ tools: ['memory'], model: 'x/one', stream: true })], [null, 'memory,mcp:tracker', null]);
  assert.deepEqual(sayStep({ step: 'tool', tool: 'tracker__search' }), ['Using tracker: search']);
});
