// Item 120: the gateway adds no tools of its own. Measured on what the provider receives, through every model door.
import { base, bodies, addKey, close } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
test.after(close);

const KEY = 'kif_no_added_tools'; addKey(KEY);
const schema = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] };
const fn = { name: 'get_weather', description: 'The weather in a city', parameters: schema };
const say = 'Tell me about rivers.', messages = [{ role: 'user', content: say }];
const doors = {
  '/v1/chat/completions': { messages, own: { type: 'function', function: fn } },
  '/v1/responses': { input: say, own: { type: 'function', ...fn } },
  '/v1/messages': { messages, max_tokens: 100, own: { name: fn.name, description: fn.description, input_schema: schema } },
};
const sent = async (path, body) => {
  bodies.length = 0;
  const r = await fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'auto', ...body }) });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  assert.ok(bodies.length, 'the provider was called');
  return bodies.slice();
};

for (const [path, { own, ...body }] of Object.entries(doors)) for (const stream of [false, true]) {
  test(`${path}${stream ? ', streamed' : ''}: no tools in, none out; one in, the same one out`, async () => {
    for (const b of await sent(path, { ...body, stream })) for (const k of ['tools', 'tool_choice', 'functions']) assert.ok(!(k in b), `${k} was added`);
    for (const b of await sent(path, { ...body, stream, tools: [own] })) {
      assert.deepEqual(b.tools?.map(t => t.function.name), [fn.name]);
      assert.deepEqual([b.tools[0].function.description, b.tools[0].function.parameters], [fn.description, schema]);
    }
  });
}
