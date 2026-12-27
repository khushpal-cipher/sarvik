process.env.KIF_DB = ':memory:';
process.env.KIF_BACKOFF_MS = '1';
import { readFileSync } from 'node:fs';
import { say as play, OPEN } from './say.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

// Fake OpenAI-compatible upstream: answers with a tool call when tools are declared, plain text otherwise.
let lastBody, reply = null; // reply: the next answer's message and finish_reason, when a test sets one
const plays = []; // scripted answers, first in line
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => {
    const b = JSON.parse(raw);
    if (b.max_tokens !== 3) lastBody = b; // ignore the classifier's one-word call
    if (b.max_tokens !== 3 && plays.length) return plays.shift()(play(res, b));
    const message = b.max_tokens === 3 ? { role: 'assistant', content: 'EASY' }
      : b.tools ? { role: 'assistant', content: 'Checking.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Pune"}' } }] }
      : { role: 'assistant', content: 'A perfectly fine answer about the topic.' };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
      choices: [{ index: 0, ...(b.max_tokens !== 3 && reply || { message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }) }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { toOpenAI, toAnthropic } = await import('../src/anthropic.js');
const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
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

test('count_tokens is within 5% of what the provider counted, on ten recorded requests with and without tools', async t => {
  const { exact } = await import('../src/tokens.js');
  if (!exact) return t.skip('gpt-tokenizer is not installed: counts are characters / 4');
  const { requests } = JSON.parse(readFileSync(new URL('./fixtures-tokens.json', import.meta.url)));
  assert.equal(requests.length, 10);
  assert.ok(requests.some(q => q.request.tools) && requests.some(q => !q.request.tools));
  for (const [i, q] of requests.entries()) {
    const r = await post({ ...q.request, model: 'kif/gpt-oss-20b' }, { 'x-api-key': KEY }, '/v1/messages/count_tokens');
    const n = (await r.json()).input_tokens;
    assert.ok(Math.abs(n / q.real_tokens - 1) <= 0.05, `request ${i}: counted ${n}, the provider counted ${q.real_tokens}`);
  }
});

test('another model\'s count is corrected by what its provider really counted; gpt-oss is not', async () => {
  const { factor } = await import('../src/tokens.js');
  const { db } = await import('../src/db.js');
  const add = (m, real, est) => db.prepare('insert into requests (ts, served_model, tokens_in, tokens_est) values (0,?,?,?)').run(m, real, est);
  for (let i = 0; i < 4; i++) add('test-model', 120, 100);
  assert.equal(factor('test-model'), 1, 'four rows are too few');
  add('test-model', 120, 100);
  assert.equal(factor('test-model'), 1.2);
  for (let i = 0; i < 5; i++) add('gpt-oss-test', 120, 100);
  const { exact } = await import('../src/tokens.js');
  assert.equal(factor('gpt-oss-test'), exact ? 1 : 1.2);
  db.exec("delete from requests where served_model in ('test-model','gpt-oss-test')");
});

test('a very large text is sampled, so it cannot hold the process', async () => {
  const { countText } = await import('../src/tokens.js');
  const s = 'The quick brown fox jumps over it. ', one = countText(s.repeat(1000)) / 1000, t = performance.now();
  const n = countText(s.repeat(300_000));
  assert.ok(performance.now() - t < 2000);
  assert.ok(Math.abs(n / (one * 300_000) - 1) < 0.05);
});

test('count_tokens returns an estimate', async () => {
  const r = await post({ messages: [{ role: 'user', content: 'a'.repeat(400) }] }, { 'x-api-key': KEY }, '/v1/messages/count_tokens');
  assert.equal(r.status, 200);
  assert.ok((await r.json()).input_tokens >= 100);
});

// ---- items 29 and 4: stop sequences and stop reasons ----
const { matcher } = await import('../src/stops.js');
const say = async (text, body = {}, finish = 'stop') => { reply = { message: { role: 'assistant', content: text }, finish_reason: finish }; try { return await post({ messages: [{ role: 'user', content: 'count' }], ...body }); } finally { reply = null; } };
const lastDelta = async r => (await r.text()).split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6))).find(e => e.type === 'message_delta').delta;

test('the matcher finds a stop split over pieces, holds back only what could still be one, and flushes the rest', () => {
  const m = matcher(['END', '\n\nHuman:']);
  assert.equal(m.push('one E'), 'one ');
  assert.equal(m.push('Nx'), 'ENx', 'not a stop after all: nothing is lost');
  assert.equal(m.push(' two EN'), ' two ');
  assert.equal(m.push('D three'), '');
  assert.equal(m.hit, 'END');
  const n = matcher(['aab']);
  assert.equal(n.push('aa') + n.push('ab!'), 'a', 'overlapping start');
  assert.equal(n.hit, 'aab');
  const e = matcher(['END']);
  assert.equal(e.push('xE') + e.end(), 'xE');
  assert.equal(e.hit, null);
  const two = matcher(['cd', 'b']);
  assert.deepEqual([two.push('abcd'), two.hit], ['a', 'b'], 'the earliest match wins');
});

test('a stop sequence cuts the text and is named, in JSON and in SSE; no match is end_turn', async () => {
  const m = await (await say('1, 2, 3, 4, 5', { stop_sequences: ['4'] })).json();
  assert.deepEqual([m.content[0].text, m.stop_reason, m.stop_sequence], ['1, 2, 3, ', 'stop_sequence', '4']);
  assert.equal(lastBody.stop, undefined, 'the provider is not told: it could not say which one matched');
  assert.deepEqual(await lastDelta(await say('1, 2, 3, 4, 5', { stop_sequences: ['4'], stream: true })), { stop_reason: 'stop_sequence', stop_sequence: '4' });
  const none = await (await say('1, 2, 3', { stop_sequences: ['9'] })).json();
  assert.deepEqual([none.content[0].text, none.stop_reason, none.stop_sequence], ['1, 2, 3', 'end_turn', null]);
  const first = await (await say('4, 5', { stop_sequences: ['4'] })).json();
  assert.deepEqual([first.content[0].text, first.stop_reason], ['', 'stop_sequence'], 'a match at the start is an empty answer, not a failed one');
  const cut = await (await say('1, 2', {}, 'length')).json();
  assert.equal(cut.stop_reason, 'max_tokens');
  assert.equal((await post({ messages: [{ role: 'user', content: 'x' }], stop_sequences: [''] })).status, 400);
});

test('an answer that is a refusal says refusal', async () => {
  const m = await (await say("I'm sorry, but I can't help with that.")).json();
  assert.deepEqual([m.stop_reason, m.stop_sequence], ['refusal', null]);
});

test('a cached answer never crosses stop sequences', async () => {
  const dv = { 'x-api-key': KEY, 'x-kif-data-version': 'v1' }, q = { messages: [{ role: 'user', content: 'count to five for the cache' }] };
  reply = { message: { role: 'assistant', content: '1, 2, 3, 4, 5' }, finish_reason: 'stop' };
  try {
    await post(q, dv);
    const m = await (await post({ ...q, stop_sequences: ['4'] }, dv)).json();
    assert.deepEqual([m.content[0].text, m.stop_sequence], ['1, 2, 3, ', '4']);
    const again = await (await post({ ...q, stop_sequences: ['4'] }, dv)).json();
    assert.deepEqual([again.kif.cache.hit, again.stop_reason, again.stop_sequence], [true, 'stop_sequence', '4']);
  } finally { reply = null; }
});

// ---- items 137 and 138: tools that run on a vendor's servers ----
const search = { type: 'web_search_20250305', name: 'web_search' };
test('a hosted web search is named as dropped; forced, it is a 400; web fetch is always a 400', async () => {
  const messages = [{ role: 'user', content: 'news?' }];
  const r = await post({ messages, tools: [weather, search] }), m = await r.json();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('x-kif-warning'), /web_search/);
  assert.deepEqual(m.kif.dropped_tools, ['web_search']);
  lastBody = null;
  for (const [body, code] of [[{ tools: [search], tool_choice: { type: 'tool', name: 'web_search' } }, 'hosted_tool_unsupported'],
    [{ tools: [search], tool_choice: { type: 'any' } }, 'hosted_tool_unsupported'],
    [{ tools: [weather, { type: 'web_fetch_20250910', name: 'web_fetch' }] }, 'web_fetch_unsupported']]) {
    const x = await post({ messages, ...body }), e = (await x.json()).error;
    assert.deepEqual([x.status, e.code, e.type], [400, code, 'invalid_request_error']);
  }
  assert.equal(lastBody, null, 'no upstream call');
  assert.equal((await post({ messages, tools: [{ ...weather, name: 'web_fetch' }] })).status, 200, "a client's own tool may have that name");
});

test('fields the gateway does not use are listed on Messages, never refused: a request shaped like Claude Code\'s passes', async () => {
  const r = await post({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }] }], system: [{ type: 'text', text: 's', cache_control: { type: 'ephemeral' } }],
    metadata: { user_id: 'u' }, thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, context_management: { edits: [] }, top_k: 5, brand_new: 1 });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('x-kif-warning'), /not used here: context_management, top_k, brand_new/);
});

// ---- live Messages (item 11), pings (item 13) and broken streams (item 14) ----
const wait = ms => new Promise(r => setTimeout(r, ms));
async function drain(r, onText = () => {}) {
  const out = [], dec = new TextDecoder();
  let buf = '';
  for await (const part of r.body) {
    buf += dec.decode(part, { stream: true });
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const [e, d] = buf.slice(0, i).split('\n'), data = JSON.parse(d.slice(6)); buf = buf.slice(i + 2);
      assert.equal(e.slice(7), data.type);
      out.push(data);
      if (data.delta?.type === 'text_delta') onText();
    }
  }
  return out;
}
const two = p => { p.delta({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'get_weather', arguments: '{"ci' } }] });
  p.delta({ tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Oslo"}' } }] });
  p.delta({ tool_calls: [{ index: 0, function: { arguments: 'ty":"Pune"}' } }] }); };

test('live Messages: text arrives while the model writes, events are in a legal order, two parallel tool calls get blocks of their own', { timeout: 20_000 }, async () => {
  let got = 0, early;
  plays.push(async p => { p.text(OPEN); const t = Date.now(); while (!got && Date.now() - t < 5000) await wait(5); early = got; p.text('Looking.'); two(p); p.end('tool_calls'); });
  const r = await post({ stream: true, tools: [weather], messages: [{ role: 'user', content: 'weather?' }] }), ev = await drain(r, () => got++);
  assert.equal(early, 1, 'the first text was read before the rest was sent');
  assert.equal(r.headers.get('x-kif-stream'), 'live');
  assert.deepEqual(ev.map(e => [e.type, e.index]), [['message_start', undefined], ['content_block_start', 0], ['content_block_delta', 0], ['content_block_delta', 0], ['content_block_stop', 0],
    ['content_block_start', 1], ['content_block_delta', 1], ['content_block_stop', 1], ['content_block_start', 2], ['content_block_delta', 2], ['content_block_stop', 2],
    ['message_delta', undefined], ['message_stop', undefined]]);
  assert.deepEqual([ev[5], ev[8]].map(e => e.content_block.id), ['call_a', 'call_b']);
  assert.deepEqual([ev[6], ev[9]].map(e => JSON.parse(e.delta.partial_json).city), ['Pune', 'Oslo']);
  const end = ev.at(-2);
  assert.deepEqual([end.delta.stop_reason, end.usage.input_tokens, end.usage.output_tokens, end.kif.gate.passed], ['tool_use', 12, 5, true]);
});

test('live Messages: a stop sequence, a cut answer and a late verdict each reach message_delta', async () => {
  const last = async (play, body = {}) => { plays.push(play); return (await drain(await post({ stream: true, messages: [{ role: 'user', content: 'ports?' }], ...body }))).at(-2); };
  assert.deepEqual((await last(p => { p.text(OPEN + 'EN'); p.text('D more'); p.end(); }, { stop_sequences: ['END'] })).delta, { stop_reason: 'stop_sequence', stop_sequence: 'END' });
  const cut = await last(p => { p.text(OPEN); p.end('length'); });
  assert.deepEqual([cut.delta.stop_reason, cut.kif.gate.passed, cut.kif.gate.late], ['max_tokens', false, true]);
});

test('the Anthropic SDK: messages.stream().finalMessage() on a live answer, through pings; a broken stream makes it throw', async t => {
  const Anthropic = await import('@anthropic-ai/sdk').then(m => m.default, () => null);
  if (!Anthropic) return t.skip('@anthropic-ai/sdk is not installed');
  process.env.KIF_KEEPALIVE_MS = '40';
  try {
    const c = new Anthropic({ baseURL: base, apiKey: KEY, maxRetries: 0 }), ask = { model: 'claude-sonnet-5-5', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] };
    plays.push(async p => { await wait(180); p.text(OPEN); await wait(100); two(p); p.end('tool_calls'); });
    const m = await c.messages.stream({ ...ask, tools: [weather] }).finalMessage();
    assert.deepEqual(m.content.map(b => b.text ?? b.input), [OPEN, { city: 'Pune' }, { city: 'Oslo' }]);
    assert.deepEqual([m.stop_reason, m.usage.input_tokens, m.usage.output_tokens], ['tool_use', 12, 5]);
    plays.push(async p => { await wait(180); p.text('Fine.'); p.end(); });
    const pings = (await drain(await post({ stream: true, messages: ask.messages }))).filter(e => e.type === 'ping').length;
    assert.ok(pings >= 3, `${pings} pings`);
    plays.push(p => { p.text(OPEN); p.text('and'); setTimeout(p.cut, 40); });
    await assert.rejects(c.messages.stream(ask).finalMessage(), /stopped mid-stream/);
    plays.push(p => { p.text(OPEN); p.text('and'); setTimeout(p.cut, 40); });
    await assert.rejects(async () => { for await (const _ of await c.messages.create({ ...ask, stream: true })); }, /stopped mid-stream/);
  } finally { delete process.env.KIF_KEEPALIVE_MS; }
});
