// Claude's format out and back, against a stand-in that answers with the shapes of the published docs. No real call.
process.env.KIF_DB = ':memory:'; process.env.KIF_EMBED_URL = 'off'; process.env.KIF_JUDGE_RATE = '0'; process.env.KIF_BACKOFF_MS = '1'; process.env.KIF_KEYLESS = '0'; process.env.KIF_ROUTER = 'tiers';
process.env.ANTHROPIC_API_KEY = 'claude-key';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
const { config, available, callModel, streamModel } = await import('../src/upstream.js');
const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');

const got = [];
let answer = null, events = null, status = 200;
const claude = http.createServer((q, r) => { let raw = ''; q.on('data', c => raw += c); q.on('end', () => {
  const b = JSON.parse(raw); got.push({ url: q.url, headers: q.headers, body: b });
  if (status !== 200) { r.writeHead(status, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1000001 tokens > 1000000 maximum' } })); }
  if (!b.stream) { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(answer)); }
  r.setHeader('content-type', 'text/event-stream');
  for (const e of events) r.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  r.end();
}); }).listen(0, '127.0.0.1');
await new Promise(r => claude.once('listening', r));
config().providers.anthropic.base_url = `http://127.0.0.1:${claude.address().port}/v1`;
const app = createApp().listen(0, '127.0.0.1');
await new Promise(r => app.once('listening', r));
const base = `http://127.0.0.1:${app.address().port}`, KEY = 'kif_claude';
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'web', Date.now());
test.after(() => { app.close(); claude.close(); });
test.beforeEach(() => { got.length = 0; status = 200; });
const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const opus = () => available().find(m => m.id === 'claude-opus-5-6');

const fn = (name, properties = {}) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties } } });
const usage = { input_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 300, output_tokens: 40 };
const TWO = { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'tool_use', stop_sequence: null, usage, content: [
  { type: 'thinking', thinking: '', signature: 'SIG' }, { type: 'text', text: 'Looking.' },
  { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Pune' } }, { type: 'tool_use', id: 'toolu_2', name: 'get_time', input: {} }] };
const EVENTS = [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-6', stop_reason: null, usage: { ...usage, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } }, { type: 'content_block_stop', index: 0 },
  { type: 'ping' }, { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Look' } }, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ing.' } }, { type: 'content_block_stop', index: 1 },
  { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} } }, { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"city":' } }, { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"Pune"}' } }, { type: 'content_block_stop', index: 2 },
  { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'toolu_2', name: 'get_time', input: {} } }, { type: 'content_block_stop', index: 3 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 40 } }, { type: 'message_stop' }, { type: 'an_event_from_the_future' }];

test('a conversation with an image and two tool calls goes out in Claude\'s format, without the fields it refuses', async () => {
  answer = TWO;
  const r = await callModel(opus(), { temperature: 0.2, top_p: 0.9, max_tokens: 2000, reasoning_effort: 'high', tool_choice: 'required', parallel_tool_calls: false, tools: [fn('get_weather', { city: { type: 'string' } }), fn('get_time')],
    messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: [{ type: 'text', text: 'Where is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }, { type: 'image_url', image_url: { url: 'https://example.com/a.jpg' } }] },
      { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Pune"}' } }, { id: 'b', type: 'function', function: { name: 'get_time', arguments: '' } }] },
      { role: 'tool', tool_call_id: 'a', content: '30 C' }, { role: 'tool', tool_call_id: 'b', content: '12:00' }, { role: 'user', content: 'And now?' }] });
  const { url, headers, body } = got[0];
  assert.deepEqual([url, headers['x-api-key'], headers['anthropic-version'], headers.authorization], ['/v1/messages', 'claude-key', '2026-10-21', undefined]);
  assert.deepEqual(body, { model: 'claude-opus-5-6', max_tokens: 2000, stream: false,
    system: [{ type: 'text', text: 'Be brief.' }, { type: 'text', text: 'Answer by calling one of the tools.' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Where is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }, { type: 'image', source: { type: 'url', url: 'https://example.com/a.jpg' } }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'get_weather', input: { city: 'Pune' } }, { type: 'tool_use', id: 'b', name: 'get_time', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: '30 C' }] }, { type: 'tool_result', tool_use_id: 'b', content: [{ type: 'text', text: '12:00' }] }, { type: 'text', text: 'And now?' }] }],
    tools: [{ name: 'get_weather', description: 'get_weather', input_schema: { type: 'object', properties: { city: { type: 'string' } } } }, { name: 'get_time', description: 'get_time', input_schema: { type: 'object', properties: {} } }],
    tool_choice: { type: 'auto', disable_parallel_tool_use: true }, output_config: { effort: 'high' } });
  const m = r.choices[0];
  assert.deepEqual([m.finish_reason, m.message.content, m.message.thinking_blocks, r.lane.lane], ['tool_calls', 'Looking.', undefined, 'anthropic']);
  assert.deepEqual(m.message.tool_calls.map(t => [t.id, t.function.name, t.function.arguments]), [['toolu_1', 'get_weather', '{"city":"Pune"}'], ['toolu_2', 'get_time', '{}']]);
  assert.deepEqual(r.usage, { prompt_tokens: 2400, completion_tokens: 40, total_tokens: 2440, prompt_tokens_details: { cached_tokens: 2000, cache_write_tokens: 300 } });
});

test('Haiku still takes a tool choice that forces a call, and a prompt without an output limit gets one', async () => {
  answer = TWO;
  await callModel(available().find(m => m.id === 'claude-haiku-5-5'), { messages: [{ role: 'user', content: 'x' }], tools: [fn('get_time')], tool_choice: { type: 'function', function: { name: 'get_time' } } });
  assert.deepEqual([got[0].body.tool_choice, got[0].body.max_tokens, got[0].body.system], [{ type: 'tool', name: 'get_time' }, 16384, undefined]);
});

test('the events come back as chat chunks: text, two tool calls, the end and the tokens', async () => {
  events = EVENTS;
  const seen = [], r = await streamModel(opus(), { messages: [{ role: 'user', content: 'x' }] }, null, () => {}, c => { seen.push(c.choices[0]); });
  const calls = [];
  for (const t of seen.flatMap(c => c.delta.tool_calls ?? [])) { calls[t.index] ??= { id: t.id, name: t.function.name, args: '' }; calls[t.index].args += t.function.arguments ?? ''; }
  assert.equal(seen.map(c => c.delta.content ?? '').join(''), 'Looking.');
  assert.deepEqual(calls, [{ id: 'toolu_1', name: 'get_weather', args: '{"city":"Pune"}' }, { id: 'toolu_2', name: 'get_time', args: '{}' }]);
  assert.deepEqual([seen.at(-1).finish_reason, r.usage.prompt_tokens, r.usage.completion_tokens, r.id], ['tool_calls', 2400, 40, 'msg_1']);
  events = [EVENTS[0], { type: 'error', error: { type: 'overloaded_error', message: 'SECRET Overloaded' } }];
  await assert.rejects(streamModel(opus(), { messages: [{ role: 'user', content: 'x' }] }, null, () => {}, () => {}), e => /reported an error/.test(e.message) && !/SECRET/.test(e.message));
});

test('a Messages caller\'s own body goes on as written, and signed thinking comes back, whole and live', async () => {
  answer = TWO; events = EVENTS;
  const weather = { name: 'get_weather', description: 'w', input_schema: { type: 'object', properties: { city: { type: 'string' } } } }, time = { name: 'get_time', input_schema: { type: 'object', properties: {} } };
  const ask = { model: 'kif/claude-opus-5-6', max_tokens: 3000, temperature: 0.5, system: [{ type: 'text', text: 'Long rules.', cache_control: { type: 'ephemeral' } }], thinking: { type: 'adaptive', display: 'omitted' }, output_config: { effort: 'xhigh' },
    tools: [weather, time, { type: 'web_search_20260318', name: 'web_search' }], messages: [{ role: 'user', content: 'first' }, { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'OLD' }, { type: 'text', text: 'ok' }] }, { role: 'user', content: [{ type: 'text', text: 'weather and time?', cache_control: { type: 'ephemeral' } }] }] };
  const r = await post('/v1/messages', ask), m = await r.json(), b = got[0].body;
  assert.equal(r.status, 200, JSON.stringify(m));
  assert.deepEqual([b.system, b.messages, b.thinking, b.output_config, b.temperature, b.tools.map(t => t.name)], [ask.system, ask.messages, ask.thinking, { effort: 'xhigh' }, undefined, ['get_weather', 'get_time']]);
  assert.deepEqual(m.content, TWO.content);
  assert.match(r.headers.get('x-kif-warning'), /does not take temperature/);
  // 100 at the input price, 2,000 read and 300 written at the cache prices, 40 out
  assert.equal(m.kif.cost_usd, +((100 * 4 + 2000 * 0.2 + 300 * 5 + 40 * 20) / 1e6).toFixed(8));
  const s = await (await post('/v1/messages', { ...ask, stream: true })).text(), ev = s.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5)));
  assert.deepEqual(ev.filter(e => e.type === 'content_block_start').map(e => e.content_block.type), ['thinking', 'text', 'tool_use', 'tool_use']);
  assert.equal(ev.find(e => e.delta?.type === 'signature_delta').delta.signature, 'SIG');
  assert.deepEqual(ev.filter(e => e.type === 'content_block_start').map(e => e.index), [0, 1, 2, 3]);
});

test('on the chat door no thinking block is shown; a prompt that is too long says so in our words', async () => {
  answer = { ...TWO, stop_reason: 'end_turn', content: [TWO.content[0], { type: 'text', text: 'A fine answer about the topic.' }] };
  const j = await (await post('/v1/chat/completions', { model: 'kif/claude-opus-5-6', max_tokens: 50, messages: [{ role: 'user', content: 'Tell me about tea.' }] })).json();
  assert.deepEqual([j.choices[0].message.content, j.choices[0].message.thinking_blocks, got[0].body.max_tokens], ['A fine answer about the topic.', undefined, 1024]);
  status = 400;
  const bad = await post('/v1/chat/completions', { model: 'kif/claude-opus-5-6', messages: [{ role: 'user', content: 'Tell me about coffee.' }] });
  assert.deepEqual([bad.status, (await bad.json()).error.code], [400, 'context_too_long']);
});

test('a bare Claude name that is a baseline stays with Auto, even with a Claude key set', async () => {
  const { decide } = await import('../src/taskpolicy.js');
  assert.deepEqual([decide({ model: 'claude-haiku-5-5' }).pick, decide({ model: 'kif/claude-haiku-5-5' }).pick, decide({ header: 'claude-haiku-5-5' }).pick, decide({ model: 'claude-opus-5-6' }).pick], ['auto', 'claude-haiku-5-5', 'claude-haiku-5-5', 'claude-opus-5-6']);
});
