process.env.KIF_DB = ':memory:';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
process.env.KIF_EMBED_URL = 'off';
import { MODEL_PREFIX as P } from '../src/brand.js';
import { say, OPEN } from './say.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// Stand-in upstream: with tools and no tool result yet, it asks for get_weather; after a tool result it answers
// from that result; otherwise it repeats the user's text. 100 tokens in, 50 out.
const seen = [];
const plays = []; // scripted answers, first in line
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => {
    const b = JSON.parse(raw), last = b.messages.at(-1);
    seen.push(b);
    if (plays.length) return plays.shift()(say(res, b));
    const message = b.tools && last.role !== 'tool'
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'call_w1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Harbourtown"}' } }] }
      : { role: 'assistant', content: last.role === 'tool' ? `It is ${JSON.parse(last.content).sky} in Harbourtown.` : 'You said: ' + JSON.stringify(last.content) };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
      choices: [{ index: 0, message, finish_reason: raw.includes('FILTER_ME') ? 'content_filter' : message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.close(); upstream.close(); });
const KEY = 'kif_responses_test';
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'resp', Date.now());
const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const lastRow = () => db.prepare('select * from requests order by id desc limit 1').get();
const TOOL = { type: 'function', name: 'get_weather', description: 'Weather for a city', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } };

test('a plain Responses request comes back as a Response with usage and cost, and is ledgered as responses', async () => {
  const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', instructions: 'Be brief.', input: 'Hello there' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.object, 'response');
  assert.equal(j.status, 'completed');
  assert.deepEqual(j.output.map(o => o.type), ['message']);
  assert.equal(j.output[0].content[0].text, 'You said: "Hello there"');
  assert.deepEqual([j.usage.input_tokens, j.usage.output_tokens, j.usage.total_tokens], [100, 50, 150]);
  assert.equal(j.usage.cost, 0.000035);
  assert.equal(seen.at(-1).messages[0].role, 'system', 'instructions became the system message');
  const row = lastRow();
  assert.deepEqual([row.endpoint, row.served_model, row.tokens_in, row.tokens_out, row.actual_usd], ['responses', 'gpt-oss-20b', 100, 50, 0.000035]);
});

test('function tools round trip: the model asks for a call, the client sends the result, both turns are in the cost trail', async () => {
  const first = await (await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'Weather in Harbourtown?', tools: [TOOL] })).json();
  const call = first.output.find(o => o.type === 'function_call');
  assert.deepEqual([call.name, call.call_id, call.arguments], ['get_weather', 'call_w1', '{"city":"Harbourtown"}']);
  assert.deepEqual(JSON.parse(lastRow().tool_trail), { offered: ['get_weather'], called: [{ id: 'call_w1', name: 'get_weather' }], results: [] });
  const second = await (await post('/v1/responses', { model: 'kif/gpt-oss-20b', tools: [TOOL], input: [
    { role: 'user', content: 'Weather in Harbourtown?' }, call, { type: 'function_call_output', call_id: 'call_w1', output: '{"sky":"sunny"}' }] })).json();
  assert.equal(second.output[0].content[0].text, 'It is sunny in Harbourtown.');
  const sent = seen.at(-1).messages;
  assert.deepEqual(sent.map(m => m.role), ['user', 'assistant', 'tool'], 'translated to chat completions order');
  assert.deepEqual(JSON.parse(lastRow().tool_trail).results, [{ id: 'call_w1', name: 'get_weather' }]);
});

test('streaming sends the Responses event sequence and ends with the completed response and its usage', async () => {
  const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'Stream me', stream: true });
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  const events = (await r.text()).trim().split('\n\n').map(b => JSON.parse(b.split('\n')[1].slice(6)));
  assert.deepEqual(events.map(e => e.type), ['response.created', 'response.in_progress', 'response.output_item.added', 'response.content_part.added',
    'response.output_text.delta', 'response.output_text.done', 'response.content_part.done', 'response.output_item.done', 'response.completed']);
  assert.deepEqual(events.map(e => e.sequence_number), events.map((_, i) => i));
  assert.equal(events.at(-1).response.usage.total_tokens, 150);
  assert.match(events[0].response.kif_stream, /^buffered:/);
  assert.equal(r.headers.get('x-kif-stream'), 'buffered');
});

test('streamed tool calls arrive as function_call_arguments events', async () => {
  const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'Weather?', tools: [TOOL], stream: true });
  const types = (await r.text()).trim().split('\n\n').map(b => b.split('\n')[0].slice(7));
  assert.ok(types.includes('response.function_call_arguments.delta') && types.includes('response.function_call_arguments.done'));
});

test('what the gateway cannot do is refused plainly with a 400 in the OpenAI error shape, never a 500', async () => {
  const fn = [{ type: 'function', name: 'get_weather', parameters: TOOL.parameters }];
  for (const [body, re] of [
    [{ input: 'hi', previous_response_id: 'resp_1' }, /previous_response_id is not supported/],
    [{ input: 'hi', tools: [{ type: 'web_search' }] }, /hosted tools/],
    [{ input: 'hi', tools: fn, tool_choice: { type: 'allowed_tools', mode: 'auto', tools: [{ type: 'function', name: 'get_weather' }] } }, /allowed_tools" is not supported/],
    [{ input: 'hi', tools: fn, tool_choice: { type: 'file_search' } }, /tool_choice type "file_search" is not supported/],
    [{ input: [{ role: 'user', content: [{ type: 'input_file', file_id: 'f1' }] }] }, /input content type "input_file"/],
    [{ input: [{ role: 'user', content: [{ type: 'input_image', file_id: 'f1' }] }] }, /input_image needs image_url/],
    [{ input: [{ type: 'item_reference', id: 'x' }] }, /item type "item_reference"/]]) {
    const r = await post('/v1/responses', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    const e = (await r.json()).error;
    assert.match(e.message, re);
    assert.equal(e.code, 'invalid_request');
    assert.ok(e.type, 'OpenAI error shape has a type');
  }
});

test('store is accepted but the response says plainly that nothing was stored', async () => {
  const j = await (await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'keep this', store: true })).json();
  assert.equal(j.store, false);
  assert.match(j.kif_notice, /not stored/);
  const off = await (await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'do not keep', store: false })).json();
  assert.equal(off.kif_notice, undefined);
});

test('a content filter stop is incomplete, not completed', async () => {
  const j = await (await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'FILTER_ME' })).json();
  assert.deepEqual([j.status, j.incomplete_details], ['incomplete', { reason: 'content_filter' }]);
});

test('cached_tokens is real: 0 when the model ran, all input on a gateway cache hit, whose ledger row costs nothing', async () => {
  const body = { model: 'kif/gpt-oss-20b', input: 'Cache me please' }, dv = { 'x-kif-data-version': 'v1' };
  const a = await (await post('/v1/responses', body, dv)).json();
  assert.equal(a.usage.input_tokens_details.cached_tokens, 0);
  const b = await (await post('/v1/responses', body, dv)).json();
  assert.equal(b.kif.cache.hit, true);
  assert.equal(b.usage.input_tokens_details.cached_tokens, b.usage.input_tokens);
  const row = lastRow();
  assert.deepEqual([row.cache_hit, row.tokens_in, row.actual_usd, row.endpoint], [1, 0, 0, 'responses']);
});

test('an image passes through as an image_url part, and the request is never cached', async () => {
  const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
  await post('/v1/responses', { model: 'kif/gemma3-4b', input: [{ role: 'user', content: [{ type: 'input_text', text: 'What colour?' },
    { type: 'input_image', image_url: img, detail: 'low' }] }] }, { 'x-kif-data-version': 'v1' });
  assert.deepEqual(seen.at(-1).messages[0].content, [{ type: 'text', text: 'What colour?' }, { type: 'image_url', image_url: { url: img, detail: 'low' } }]);
  assert.equal(lastRow().cache_hit, 0);
});

test('/responses without /v1 is the same door, and no model means the same default as chat completions', async () => {
  const j = await (await post('/responses', { input: 'Default model?' })).json();
  assert.equal(j.model, P + 'auto');
  assert.equal(lastRow().requested_model, P + 'auto');
  const c = await (await post('/v1/chat/completions', { messages: [{ role: 'user', content: 'Default model?' }] })).json();
  assert.equal(c.kif.requested_model, P + 'auto');
});

test('function tools on chat completions: the call and the result are both in the cost trail', async () => {
  const tools = [{ type: 'function', function: { name: 'get_weather', parameters: TOOL.parameters } }];
  const a = await (await post('/v1/chat/completions', { model: 'kif/gpt-oss-20b', tools, messages: [{ role: 'user', content: 'Weather?' }] })).json();
  const asked = a.choices[0].message;
  assert.equal(asked.tool_calls[0].function.name, 'get_weather');
  const rowA = lastRow();
  const b = await (await post('/v1/chat/completions', { model: 'kif/gpt-oss-20b', tools, messages: [{ role: 'user', content: 'Weather?' }, asked,
    { role: 'tool', tool_call_id: 'call_w1', content: '{"sky":"grey"}' }] })).json();
  assert.equal(b.choices[0].message.content, 'It is grey in Harbourtown.');
  const rowB = lastRow();
  assert.deepEqual([rowA.endpoint, JSON.parse(rowA.tool_trail).called[0].name, rowA.actual_usd], ['openai', 'get_weather', 0.000035]);
  assert.deepEqual([JSON.parse(rowB.tool_trail).results[0].id, rowB.actual_usd], ['call_w1', 0.000035]);
});

const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
test('an image on chat completions goes only to a vision model, with the image passed through', async () => {
  const r = await post('/v1/chat/completions', { messages: [{ role: 'user', content: [{ type: 'text', text: 'What colour?' }, { type: 'image_url', image_url: { url: RED } }] }] });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-kif-model'), 'gemma3-4b');
  assert.equal(seen.at(-1).model, 'gemma3-4b');
  assert.deepEqual(seen.at(-1).messages[0].content[1], { type: 'image_url', image_url: { url: RED } });
  assert.equal(lastRow().served_model, 'gemma3-4b');
});

test('an image sent to a text-only model under strict is refused by name, not silently dropped', async () => {
  const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: [{ role: 'user', content: [{ type: 'input_image', image_url: RED }] }] }, { 'x-kif-gate': 'strict' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error.message, new RegExp(P + 'gpt-oss-20b cannot take images'));
});

test('a text request never lands on the vision-only local model while the text models are live', async () => {
  const r = await post('/v1/chat/completions', { messages: [{ role: 'user', content: 'Plain text, please.' }] });
  assert.notEqual(r.headers.get('x-kif-model'), 'gemma3-4b');
});

// A request shaped like the ones Codex sends to a custom provider with wire_api = "responses", written from Codex's
// public request format, not captured from a real Codex run (Codex is not installed here).
const codexBody = input => ({ model: 'kif/auto', instructions: 'You are a coding agent running in a terminal.', input,
  tools: [{ type: 'function', name: 'shell', description: 'Runs a shell command and returns its output.', strict: false,
    parameters: { type: 'object', properties: { command: { type: 'array', items: { type: 'string' } } }, required: ['command'], additionalProperties: false } }],
  tool_choice: 'auto', parallel_tool_calls: false, reasoning: { effort: 'medium', summary: 'auto' }, store: false, stream: true,
  include: ['reasoning.encrypted_content'], prompt_cache_key: 'codex-session-1', text: { verbosity: 'medium' } });
const sseTypes = async r => (await r.text()).split('\n\n').filter(Boolean).map(e => JSON.parse(e.split('\n').find(l => l.startsWith('data: ')).slice(6)));

test('a Codex-shaped Responses turn: developer message, function tool, reasoning effort, store false, streamed', async () => {
  const user = [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions>workspace-write</permissions>' }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'List the files here.' }] }];
  const r = await post('/v1/responses', codexBody(user));
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/event-stream/);
  const ev = await sseTypes(r);
  assert.ok(ev.some(e => e.type === 'response.function_call_arguments.done'));
  const done = ev.at(-1);
  assert.equal(done.type, 'response.completed');
  const call = done.response.output.find(o => o.type === 'function_call');
  const up = seen.at(-1);
  assert.deepEqual(up.messages.slice(0, 2).map(m => m.role), ['system', 'system']);
  assert.equal(up.reasoning_effort, 'medium', 'reasoning.effort reaches a reasoning model');
  assert.equal(up.tools[0].function.name, 'shell');
  assert.equal(done.response.kif_notice, undefined, 'store:false needs no notice');

  // second turn: Codex replays its reasoning item, the call and the tool output
  const r2 = await post('/v1/responses', codexBody([...user,
    { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' },
    { type: 'function_call', call_id: call.call_id, name: call.name, arguments: call.arguments },
    { type: 'function_call_output', call_id: call.call_id, output: '{"sky":"clear"}' }]));
  const ev2 = await sseTypes(r2);
  assert.equal(ev2.at(-1).type, 'response.completed');
  assert.equal(ev2.at(-1).response.output_text ?? ev2.at(-1).response.output[0].content[0].text, 'It is clear in Harbourtown.');
  assert.equal(lastRow().endpoint, 'responses');
});

test('a hosted web fetch is refused with its own code, before any call', async () => {
  const n = seen.length;
  for (const type of ['web_fetch', 'web_fetch_preview']) {
    const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'read it', tools: [{ type }] }), e = (await r.json()).error;
    assert.deepEqual([r.status, e.code, e.param], [400, 'web_fetch_unsupported', 'tools']);
    assert.match(e.message, /send the page text yourself or use a client tool/);
  }
  assert.equal(seen.length, n);
});

// ---- checked answers, live (item 10) ----
const wait = ms => new Promise(r => setTimeout(r, ms));
// every event with the time it was read
async function drain(r, onDelta = () => {}) {
  const out = [], dec = new TextDecoder();
  let buf = '';
  for await (const part of r.body) {
    buf += dec.decode(part, { stream: true });
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      if (block.startsWith(':')) { out.push({ type: 'comment' }); continue; }
      const e = JSON.parse(block.split('\n')[1].slice(6));
      out.push(e);
      if (e.type === 'response.output_text.delta') onDelta();
    }
  }
  return out;
}

test('checked text is live here too: the first delta is read before the last is sent, and response.completed has usage and the verdict', { timeout: 20_000 }, async () => {
  let got = 0, early;
  plays.push(async p => { p.text(OPEN); const t = Date.now(); while (!got && Date.now() - t < 5000) await wait(5); early = got; p.text('The rest.'); p.end(); });
  const r = await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'Ports?', stream: true }), ev = await drain(r, () => got++);
  assert.equal(early, 1);
  assert.equal(r.headers.get('x-kif-stream'), 'live');
  assert.deepEqual(ev.map(e => e.type), ['response.created', 'response.in_progress', 'response.output_item.added', 'response.content_part.added',
    'response.output_text.delta', 'response.output_text.delta', 'response.output_text.done', 'response.content_part.done', 'response.output_item.done', 'response.completed']);
  assert.deepEqual(ev.map(e => e.sequence_number), ev.map((_, i) => i));
  const { response } = ev.at(-1);
  assert.equal(response.output[0].content[0].text, OPEN + 'The rest.');
  assert.deepEqual([response.usage.input_tokens, response.usage.output_tokens, response.usage.cost], [12, 5, lastRow().actual_usd]);
  assert.deepEqual([response.kif.gate.passed, response.kif.served_by.model], [true, 'gpt-oss-20b']);
});

test('a late bad ending is in response.completed; a cut one ends in response.incomplete; both unverified', async () => {
  plays.push(p => { p.text(OPEN); p.text('```js\nconst = ;\n```'); p.end(); });
  let { type, response } = (await drain(await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'Write code to open a port', stream: true }))).at(-1);
  assert.deepEqual([type, response.kif.gate.passed, response.kif.gate.late, response.kif.saved_usd], ['response.completed', false, true, 0]);
  assert.equal(lastRow().form_ok, 0);
  plays.push(p => { p.text(OPEN); p.end('length'); });
  ({ type, response } = (await drain(await post('/v1/responses', { model: 'kif/gpt-oss-20b', input: 'Ports?', stream: true }))).at(-1));
  assert.deepEqual([type, response.incomplete_details.reason, response.kif.gate.passed], ['response.incomplete', 'max_output_tokens', false]);
});

test('the OpenAI SDK\'s responses.stream finishes on a live answer, with a tool call after the text, through keep-alives', async t => {
  const OpenAI = await import('openai').then(m => m.default, () => null);
  if (!OpenAI) return t.skip('openai is not installed');
  process.env.KIF_KEEPALIVE_MS = '40';
  try {
    plays.push(async p => { await wait(150); p.text(OPEN); p.delta({ tool_calls: [{ index: 0, id: 'c9', type: 'function', function: { name: 'get_weather', arguments: '{"city":' } }] });
      await wait(100); p.delta({ tool_calls: [{ index: 0, function: { arguments: '"Rome"}' } }] }); p.end('tool_calls'); });
    const c = new OpenAI({ baseURL: base + '/v1', apiKey: KEY, maxRetries: 0 }), kinds = [];
    const s = c.responses.stream({ model: 'kif/gpt-oss-20b', input: 'Weather?', tools: [TOOL] });
    for await (const e of s) kinds.push(e.type);
    const f = await s.finalResponse();
    assert.equal(f.output_text, OPEN);
    assert.deepEqual(f.output.map(o => [o.type, o.arguments]), [['message', undefined], ['function_call', '{"city":"Rome"}']]);
    assert.equal(kinds.filter(k => k === 'response.function_call_arguments.delta').length, 1, 'held until complete');
  } finally { delete process.env.KIF_KEEPALIVE_MS; }
});

// ---- Codex: the recorded first request of Codex 0.180.0 (texts cut) ----
const { readFileSync } = await import('node:fs');
const codex = JSON.parse(readFileSync(new URL('./fixtures/codex-request.json', import.meta.url)));
const goal = { tool_calls: [{ index: 0, id: 'n1', type: 'function', function: { name: 'goals__create_goal', arguments: '{"objective":"fix add"}' } }] };

test('Codex\'s request is taken: namespaced tools go out as plain functions, and its web search is named as left out', async () => {
  plays.push(p => p.whole({ content: 'Done, the function adds now.' }));
  const r = await post('/v1/responses', { ...codex, stream: false }), j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j.error));
  const sent = seen.at(-1).tools.map(t => t.function.name);
  assert.ok(['exec_command', 'goals__create_goal', 'multi_agent_v1__spawn_agent'].every(n => sent.includes(n)), sent.join());
  assert.ok(seen.at(-1).tools.every(t => t.type === 'function' && t.function.parameters));
  assert.deepEqual(j.kif.dropped_tools, ['web_search']);
  assert.match(r.headers.get('x-kif-warning'), /web_search/);
});

test('a namespaced call comes back split, whole and streamed, and goes in again under its flat name', async () => {
  const call = { type: 'function_call', name: 'create_goal', namespace: 'goals', call_id: 'n1', arguments: '{"objective":"fix add"}' };
  const pick = ({ type, name, namespace, call_id, arguments: a }) => ({ type, name, namespace, call_id, arguments: a });
  plays.push(p => p.whole({ content: null, ...goal }, 'tool_calls'));
  const j = await (await post('/v1/responses', { ...codex, stream: false })).json();
  assert.deepEqual(j.output.map(pick), [call]);
  plays.push(p => { p.delta(goal); p.end('tool_calls'); });
  const ev = await sseTypes(await post('/v1/responses', codex));
  assert.deepEqual(pick(ev.find(e => e.type === 'response.output_item.done').item), call);
  assert.deepEqual(ev.at(-1).response.output.map(pick), [call]);
  plays.push(p => p.whole({ content: 'The goal is set, now I fix the file.' }));
  const r = await post('/v1/responses', { ...codex, stream: false, input: [...codex.input, call, { type: 'function_call_output', call_id: 'n1', output: [{ type: 'input_text', text: 'goal saved' }, { type: 'input_image', image_url: 'data:x' }] }] });
  assert.equal(r.status, 200);
  const [asked, told] = seen.at(-1).messages.slice(-2);
  assert.equal(asked.tool_calls[0].function.name, 'goals__create_goal');
  assert.equal(told.content, 'goal saved\n[an image, which a tool result cannot carry here]');
});
