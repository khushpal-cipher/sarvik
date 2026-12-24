// Item 59: one task split across models, only when asked for by name
import { chat, close, script, bodies, db, lastRow } from './helpers.js';
import { MODEL_PREFIX } from '../src/brand.js';
import test from 'node:test';
import assert from 'node:assert/strict';
test.after(close);
const says = (content, tin = 100, tout = 50) => b => ({ body: { id: 'x', object: 'chat.completion', created: 1, model: b.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: tin, completion_tokens: tout, total_tokens: tin + tout } } });
const ask = (extra = {}) => chat({ model: 'kif/split', messages: [{ role: 'user', content: 'Write a line about the sea, one about the hills and one about the town.' }], ...extra });
const count = () => db.prepare('select count(*) n from requests').get().n;

test('three parts are five calls and one row whose cost is their sum', async () => {
  const n = bodies.length, rows = count();
  script.push(says('{"parts": ["The sea.", "The hills.", "The town."]}'), says('The sea is wide and blue.'), says('The hills are green and quiet.'), says('The town is loud and busy.'), says('Sea, hills and town, joined in one answer.', 400, 80));
  const r = await ask(), b = await r.json(), row = lastRow();
  assert.equal(r.status, 200);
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
    const b = await (await ask()).json();
    assert.equal(b.choices[0].message.content, 'One whole answer about sea, hills and town.');
    assert.deepEqual([bodies.length - n, count() - rows, JSON.parse(lastRow().attempts).length], [2, 1, 2]);
    assert.deepEqual(b.kif.split, { parts: 0, reason: 'no usable plan' });
  });

test('Auto never splits by itself', async () => {
  const n = bodies.length;
  await (await chat({ messages: [{ role: 'user', content: 'Write a line about the sea.' }] })).text();
  assert.equal(bodies.length - n, 1);
  assert.equal((await ask({ stream: true })).status, 200, 'a checked stream gets the joined answer');
});
