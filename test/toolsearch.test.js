// Tool search: a request with many tools reaches the model with a few of them and a way to find the rest.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { bodies, script, chat, close, lastRow } from './helpers.js';
after(close);

const tool = (name, description, properties = { value: { type: 'string', description: 'What to use' } }) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties) } } });
const fillers = Array.from({ length: 58 }, (_, i) => tool(`warehouse_report_${i}`, `Print stock report number ${i} for the warehouse team`));
const tools = [...fillers.slice(0, 30), tool('send_invoice', 'Email a customer their invoice', { customer: { type: 'string' } }),
  ...fillers.slice(30), tool('get_weather', 'Weather forecast for a city', { city: { type: 'string' } })];
const names = b => (b.tools ?? []).map(t => t.function.name);
const reply = (message, u = { prompt_tokens: 100, completion_tokens: 10 }) => ({ body: { id: 'x', object: 'chat.completion', created: 1, model: 'm',
  choices: [{ index: 0, message: { role: 'assistant', content: null, ...message }, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: u } });
const call = (name, args, id = 'c1') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const ON = { 'x-kif-tool-search': '1' };
const ask = (over = {}, headers = ON) => chat({ model: 'kif/gpt-oss-20b', tools, messages: [{ role: 'user', content: 'What is the weather forecast in Pune?' }], ...over }, headers);
const fresh = () => { bodies.length = 0; script.length = 0; };

test('60 tools become at most 12, with the best match and search_tools among them', async () => {
  fresh(); assert.equal(tools.length, 60);
  script.push(reply({ tool_calls: [call('get_weather', { city: 'Pune' })] }));
  const r = await ask(), j = await r.json();
  assert.equal(r.status, 200);
  assert.ok(names(bodies[0]).length <= 12, `sent ${names(bodies[0]).length}`);
  assert.ok(names(bodies[0]).includes('get_weather') && names(bodies[0]).includes('search_tools'));
  assert.equal(j.choices[0].message.tool_calls[0].function.name, 'get_weather');
  assert.equal(j.kif.tool_search.of, 60);
});

test('off unless it is asked for, and a short list is left alone', async () => {
  fresh(); await ask({}, {}); assert.equal(names(bodies[0]).length, 60);
  fresh(); await ask({ tools: tools.slice(0, 5) }); assert.deepEqual(names(bodies[0]), names({ tools: tools.slice(0, 5) }));
});

test('a hidden tool is found through search_tools; the client sees only the real call, and every round is in the ledger', async () => {
  fresh();
  script.push(reply({ tool_calls: [call('search_tools', { query: 'email an invoice to a customer' }, 's1')] }), reply({ tool_calls: [call('send_invoice', { customer: 'Asha' }, 'c2')] }));
  const j = await (await ask()).json();
  assert.ok(!names(bodies[0]).includes('send_invoice'), 'hidden at first');
  assert.match(bodies[0].tools.at(-1).function.description, /send_invoice/, 'but named, so the model can ask for it');
  assert.ok(names(bodies[1]).includes('send_invoice'), 'offered after the search');
  assert.equal(bodies[1].messages.at(-1).role, 'tool');
  assert.match(bodies[1].messages.at(-1).content, /send_invoice/);
  assert.deepEqual(j.choices[0].message.tool_calls.map(t => t.function.name), ['send_invoice']);
  const row = lastRow();
  assert.equal(JSON.parse(row.attempts).length, 2);
  assert.equal(row.tokens_in, 200);
  assert.deepEqual(j.kif.tool_search.searched, ['email an invoice to a customer']);
});

test('two searches at most: after that search_tools is no longer offered and never reaches the client', async () => {
  fresh();
  const s = i => reply({ tool_calls: [call('search_tools', { query: 'nothing like this' }, 's' + i)] });
  script.push(s(1), s(2), reply({ content: 'I have no tool for that, so here is what I know instead.' }));
  const j = await (await ask()).json();
  assert.equal(bodies.length, 3);
  assert.ok(!names(bodies[2]).includes('search_tools'));
  assert.equal(j.choices[0].message.tool_calls, undefined);
});

test('a call to a tool the client never had is not passed on', async () => {
  fresh();
  script.push(reply({ tool_calls: [call('delete_everything', {})] }), reply({ tool_calls: [call('get_weather', { city: 'Pune' })] }));
  const j = await (await ask()).json();
  assert.deepEqual(j.choices[0].message.tool_calls.map(t => t.function.name), ['get_weather']);
  assert.equal(j.kif.gate.escalations, 1, 'the first model failed the gate');
});

test('tools already used in the conversation and the one tool_choice names stay', async () => {
  fresh(); script.push(reply({ tool_calls: [call('send_invoice', { customer: 'Asha' })] }));
  await ask({ tool_choice: { type: 'function', function: { name: 'send_invoice' } }, messages: [{ role: 'user', content: 'weather?' },
    { role: 'assistant', content: null, tool_calls: [call('warehouse_report_41', { value: 'a' }, 'u1')] }, { role: 'tool', tool_call_id: 'u1', content: 'done' }] });
  assert.ok(['send_invoice', 'warehouse_report_41'].every(n => names(bodies[0]).includes(n)));
});

test('a streamed request searches too, and only the real call is streamed', async () => {
  fresh();
  script.push(reply({ tool_calls: [call('search_tools', { query: 'email an invoice' }, 's1')] }), reply({ tool_calls: [call('send_invoice', { customer: 'Asha' }, 'c2')] }));
  const t = await (await ask({ stream: true })).text();
  assert.match(t, /send_invoice/); assert.ok(!/"name":"search_tools"/.test(t));
});

test('a request refused after a search starts with what the search found when the client sends it again', async () => {
  fresh();
  const refused = { status: 429, headers: { 'retry-after': '1' }, body: { error: { message: 'slow down' } } };
  const over = { model: 'kif/gpt-oss-120b', messages: [{ role: 'user', content: 'Print stock report number 7 for the warehouse team' }] };
  script.push(reply({ tool_calls: [call('search_tools', { query: 'send_invoice' }, 's1')] }), refused);
  assert.equal((await ask(over)).status, 429);
  assert.ok(!names(bodies[0]).includes('send_invoice'));
  script.push(reply({ tool_calls: [call('send_invoice', { customer: 'Ravi' })] }));
  assert.equal((await ask(over)).status, 200);
  assert.ok(names(bodies[2]).includes('send_invoice'));
});

test('the recorded first request of Claude Code with its default tools fits 8,000 tokens a minute only with tool search', async () => {
  const { readFileSync } = await import('node:fs');
  const rec = JSON.parse(readFileSync(new URL('./fixtures/claude-code-request.json', import.meta.url)));
  const pad = (n, s = '') => (s + ' the tool does this and then that'.repeat(Math.ceil(n / 33))).slice(0, n); // the texts were cut; their length was not
  const body = { model: 'kif/gpt-oss-120b', max_tokens: rec.max_tokens, tools: rec.tools.map(t => tool(t.name, pad(t.chars, t.description), { value: { type: 'string', description: pad(t.schema_chars) } })),
    messages: [{ role: 'system', content: pad(rec.system_chars) }, { role: 'user', content: pad(rec.message_chars) + "\n\nRunning 'node test.mjs' fails. Fix the bug in add.mjs, then run the test." }] };
  process.env.FAKE_UPSTREAM_TPM = '8000';
  try {
    fresh();
    const no = await ask(body, {}), j = await no.json();
    assert.deepEqual([no.status, j.error.code, bodies.length], [400, 'context_too_long', 0]);
    assert.equal((await ask(body)).status, 200);
    assert.ok(bodies[0].max_tokens < 8000, 'and asks for no more output than the limit leaves');
  } finally { delete process.env.FAKE_UPSTREAM_TPM; }
});
