process.env.KIF_DB = ':memory:';
process.env.KIF_BACKOFF_MS = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// Fake OpenAI-compatible upstream: answers with a tool call when tools are declared, plain text otherwise.
let lastBody;
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => {
    const b = JSON.parse(raw);
    if (b.max_tokens !== 3) lastBody = b; // ignore the classifier's one-word call
    const message = b.max_tokens === 3 ? { role: 'assistant', content: 'EASY' }
      : b.tools ? { role: 'assistant', content: 'Checking.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Pune"}' } }] }
      : { role: 'assistant', content: 'A perfectly fine answer about the topic.' };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
      choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
});
await new Promise(r => upstream.listen(0, r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { toOpenAI, toAnthropic } = await import('../src/anthropic.js');
const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const app = createApp();
await new Promise(r => app.listen(0, r));
const base = `http://127.0.0.1:${app.address().port}`;
const KEY = 'kif_testkey';
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'web', Date.now());
test.after(() => { app.close(); upstream.close(); });

const post = (body, headers = { 'x-api-key': KEY }, path = '/v1/messages') => fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...headers },
  body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 100, ...body }) });
const weather = { name: 'get_weather', description: 'Weather', input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } };

test('toOpenAI: system array, tool round trip keeps ids, tool_result before text, image, tools', () => {
  const out = toOpenAI({ model: 'm', max_tokens: 9, stop_sequences: ['X'], tool_choice: { type: 'any' },
    system: [{ type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'Be kind.' }],
    tools: [weather, { type: 'web_search_20250305', name: 'web_search' }],
    messages: [
      { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }, { type: 'text', text: 'weather?' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 's' }, { type: 'text', text: 'Looking.' },
        { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Pune' } }] },
      { role: 'user', content: [{ type: 'text', text: 'thanks' },
        { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], is_error: true }] }] });
  assert.deepEqual(out.messages[0], { role: 'system', content: 'Be brief.\nBe kind.' });
  assert.deepEqual(out.messages[1].content, [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }, { type: 'text', text: 'weather?' }]);
  assert.deepEqual(out.messages[2], { role: 'assistant', content: 'Looking.',
    tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Pune"}' } }] });
  assert.deepEqual(out.messages[3], { role: 'tool', tool_call_id: 'toolu_1', content: 'Error: a\nb' }); // before the trailing text
  assert.deepEqual(out.messages[4], { role: 'user', content: 'thanks' });
  assert.equal(out.messages.length, 5);
  assert.equal(out.tools.length, 1);
  assert.deepEqual(out.tools[0].function.parameters, weather.input_schema);
  assert.equal(out.tool_choice, 'required');
  assert.deepEqual([out.max_tokens, out.stop], [9, ['X']]);
});

test('toAnthropic: text + tool_calls -> tool_use with parsed input; bad args -> {}; never empty', () => {
  const c = { usage: { prompt_tokens: 7, completion_tokens: 3 }, choices: [{ finish_reason: 'tool_calls', message: { content: 'Hi', tool_calls: [
    { id: 'c1', type: 'function', function: { name: 'a', arguments: '{"x":1}' } },
    { id: 'c2', type: 'function', function: { name: 'b', arguments: '{oops' } }] } }] };
  const m = toAnthropic(c, 'claude-x');
  assert.equal(m.stop_reason, 'tool_use');
  assert.equal(m.model, 'claude-x');
  assert.match(m.id, /^msg_/);
  assert.deepEqual(m.content, [{ type: 'text', text: 'Hi' }, { type: 'tool_use', id: 'c1', name: 'a', input: { x: 1 } }, { type: 'tool_use', id: 'c2', name: 'b', input: {} }]);
  assert.deepEqual(m.usage, { input_tokens: 7, output_tokens: 3 });
  const e = toAnthropic({ choices: [{ finish_reason: 'length', message: { content: '' } }] }, 'm');
  assert.deepEqual(e.content, [{ type: 'text', text: '' }]);
  assert.equal(e.stop_reason, 'max_tokens');
});

test('POST /v1/messages end to end: tools in, tool_use out, tags ledgered', async () => {
  const r = await post({ system: 'sys', tools: [weather], messages: [{ role: 'user', content: 'weather in Pune?' }] },
    { authorization: 'Bearer ' + KEY, 'x-kif-tags': 'pr=7' });
  assert.equal(r.status, 200);
  const m = await r.json();
  assert.equal(m.type, 'message');
  assert.equal(m.model, 'claude-sonnet-5-5');
  assert.equal(m.stop_reason, 'tool_use');
  assert.deepEqual(m.content[1], { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'Pune' } });
  assert.deepEqual(m.usage, { input_tokens: 100, output_tokens: 50, cost: m.kif.cost_usd });
  assert.equal(m.kif.served_by.model, r.headers.get('x-kif-model'));
  assert.equal(lastBody.messages[0].role, 'system');
  assert.equal(lastBody.tools[0].function.name, 'get_weather');
  assert.equal(JSON.parse(db.prepare('select tags from requests order by id desc limit 1').get().tags).pr, '7');
});

test('stream:true emits the exact Anthropic event sequence; deltas add up', async () => {
  const sse = async body => {
    const r = await post({ stream: true, ...body });
    assert.equal(r.headers.get('content-type'), 'text/event-stream');
    return (await r.text()).trim().split('\n\n').map(b => {
      const [e, d] = b.split('\n');
      assert.match(e, /^event: /); assert.match(d, /^data: /);
      const data = JSON.parse(d.slice(6));
      assert.equal(e.slice(7), data.type);
      return data;
    });
  };
  const t = await sse({ messages: [{ role: 'user', content: 'hi there' }] });
  assert.deepEqual(t.map(e => e.type), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.deepEqual(t[0].message.content, []);
  assert.equal(t[0].message.usage.output_tokens, 0);
  assert.equal(t[2].delta.text, 'A perfectly fine answer about the topic.');
  assert.deepEqual(t[4].delta, { stop_reason: 'end_turn', stop_sequence: null });
  assert.equal(t[4].usage.output_tokens, 50);

  const u = await sse({ tools: [weather], messages: [{ role: 'user', content: 'weather in Pune?' }] });
  assert.deepEqual(u.map(e => e.type), ['message_start', ...Array(2).fill(['content_block_start', 'content_block_delta', 'content_block_stop']).flat(), 'message_delta', 'message_stop']);
  assert.equal(u[2].delta.text, 'Checking.');
  assert.equal(u[4].content_block.type, 'tool_use');
  assert.deepEqual(u[4].content_block.input, {});
  assert.deepEqual(JSON.parse(u[5].delta.partial_json), { city: 'Pune' });
  assert.equal(u[7].delta.stop_reason, 'tool_use');
});

test('401 comes back in Anthropic error shape; bad body is invalid_request_error', async () => {
  const r = await post({ messages: [{ role: 'user', content: 'x' }] }, { 'x-api-key': 'nope' });
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { type: 'error', error: { type: 'authentication_error', message: 'invalid API key', code: 'authentication_error' } });
  const bad = await post({ messages: [] });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.type, 'invalid_request_error');
});

test('count_tokens returns an estimate', async () => {
  const r = await post({ messages: [{ role: 'user', content: 'a'.repeat(400) }] }, { 'x-api-key': KEY }, '/v1/messages/count_tokens');
  assert.equal(r.status, 200);
  assert.ok((await r.json()).input_tokens >= 100);
});
