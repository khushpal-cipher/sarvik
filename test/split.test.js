// Splitting one task over models is off: every door refuses it. src/split.js stays, unreachable, and is tested by calling it.
import { base, KEY, chat, close, script, bodies, db, lastRow } from './helpers.js';
import { split } from '../src/split.js';
import { handleChat } from '../src/pipeline.js';
import { MODEL_PREFIX } from '../src/brand.js';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
test.after(close);
const says = (content, tin = 100, tout = 50) => b => ({ body: { id: 'x', object: 'chat.completion', created: 1, model: b.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: tin, completion_tokens: tout, total_tokens: tin + tout } } });
const task = [{ role: 'user', content: 'Write a line about the sea, one about the hills and one about the town.' }];
const ask = async () => (await split({ messages: task }, { team: 't', keyId: 'k' }, handleChat)).body;
const count = () => db.prepare('select count(*) n from requests').get().n;

test('three parts are five calls and one row whose cost is their sum', async () => {
  const n = bodies.length, rows = count();
  script.push(says('{"parts": ["The sea.", "The hills.", "The town."]}'), says('The sea is wide and blue.'), says('The hills are green and quiet.'), says('The town is loud and busy.'), says('Sea, hills and town, joined in one answer.', 400, 80));
  const b = await ask(), row = lastRow();
  assert.equal(b.choices[0].message.content, 'Sea, hills and town, joined in one answer.');
  assert.equal(bodies.length - n, 5);
  assert.match(JSON.stringify(bodies.at(-1).messages), /green and quiet/, 'the last call sees the parts');
  assert.equal(count() - rows, 1);
  const atts = JSON.parse(row.attempts);
  assert.ok(atts.every(a => a.lane === 'fake'), 'each call says which lane took it');
  assert.equal(atts.length, 5);
  assert.ok(Math.abs(row.actual_usd - atts.reduce((s, a) => s + a.usd, 0)) < 1e-8);
  assert.deepEqual([row.tokens_in, row.tokens_out, row.requested_model], [800, 280, MODEL_PREFIX + 'split']);
  assert.equal(b.usage.cost, row.actual_usd);
  assert.equal(b.kif.split.parts, 3);
});

for (const [name, plan] of [['is not JSON of parts', '{"steps": 3}'], ['says it cannot be cut', '{"parts": []}'], ['has too many parts', JSON.stringify({ parts: ['a', 'b', 'c', 'd', 'e'] })]])
  test(`a plan that ${name}: one normal call, and the plan is still paid for`, async () => {
    const n = bodies.length, rows = count();
    script.push(says(plan), says('One whole answer about sea, hills and town.'));
    const b = await ask();
    assert.equal(b.choices[0].message.content, 'One whole answer about sea, hills and town.');
    assert.deepEqual([bodies.length - n, count() - rows, JSON.parse(lastRow().attempts).length], [2, 1, 2]);
    assert.deepEqual(b.kif.split, { parts: 0, reason: 'no usable plan' });
  });

test('Auto never splits by itself', async () => {
  const n = bodies.length;
  await (await chat({ messages: [{ role: 'user', content: 'Write a line about the sea.' }] })).text();
  assert.equal(bodies.length - n, 1);
});

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY, ...headers }, body: JSON.stringify(body) });
const doors = {
  'the model field': () => post('/v1/chat/completions', { model: 'kif/split', messages: task }),
  'the bare name': () => post('/v1/chat/completions', { model: 'split', messages: task }),
  'the x-kif-model header': () => post('/v1/chat/completions', { messages: task }, { 'x-kif-model': 'kif/split' }),
  'a stream': () => post('/v1/chat/completions', { model: 'kif/split', stream: true, messages: task }),
  'a raw stream': () => post('/v1/chat/completions', { model: 'kif/split', stream: true, messages: task }, { 'x-kif-gate': 'off' }),
  '/v1/messages': () => post('/v1/messages', { model: 'kif/split', max_tokens: 100, messages: task }),
  '/v1/responses': () => post('/v1/responses', { model: 'kif/split', input: 'Write a line about the sea.' }),
};
for (const [door, send] of Object.entries(doors)) for (const legacy of [false, true])
  test(`split asked for through ${door}${legacy ? ', with unknown names answered by auto' : ''}: refused by name, no model called, no row`, async () => {
    if (legacy) process.env.KIF_UNKNOWN_MODEL = 'auto';
    try {
      const n = bodies.length, rows = count(), r = await send(), b = await r.json();
      assert.equal(r.status, 400);
      assert.equal(b.error.code, 'split_unavailable');
      assert.match(b.error.message, /splitting one task over several models is not available/);
      assert.deepEqual([bodies.length - n, count() - rows], [0, 0]);
    } finally { delete process.env.KIF_UNKNOWN_MODEL; }
  });

test('split is not in the model list, and nothing that serves requests loads it', async () => {
  const { data } = await (await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + KEY } })).json();
  assert.ok(data.length && !data.some(m => /split/.test(m.id)));
  for (const f of readdirSync(new URL('../src/', import.meta.url)).filter(f => f.endsWith('.js'))) assert.doesNotMatch(readFileSync(new URL('../src/' + f, import.meta.url), 'utf8'), /from '\.\/split\.js'|import\('\.\/split/, f);
});
