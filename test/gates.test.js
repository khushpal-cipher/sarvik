import test from 'node:test';
import assert from 'node:assert/strict';
import { runGate } from '../src/gates.js';
import { features } from '../src/router.js';
import { execFileSync } from 'node:child_process';

const ans = (content, extra = {}) => ({ choices: [{ message: { content, ...extra.message }, finish_reason: extra.finish ?? 'stop' }] });
const gate = (body, content, extra) => runGate(body, ans(content, extra), features(body));
const user = (content, extra = {}) => ({ messages: [{ role: 'user', content }], ...extra });
const hasPy = (() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })();

test('json gate: parse and schema', async () => {
  const b = user('x', { response_format: { type: 'json_schema', json_schema: { schema: { required: ['a'], properties: { a: { type: 'integer' } } } } } });
  assert.equal((await gate(b, '{"a":1}')).ok, true);
  assert.equal((await gate(b, 'nope')).ok, false);
  assert.match((await gate(b, '{"b":1}')).reason, /missing required/);
  assert.match((await gate(b, '{"a":"s"}')).reason, /not integer/);
});

test('code gate: js syntax, bracket balance, python', async () => {
  const b = user('write code ```js```');
  assert.equal((await gate(b, '```js\nconst a = 1;\n```')).ok, true);
  assert.equal((await gate(b, '```js\nconst a = ;\n```')).ok, false);
  assert.equal((await gate(b, '```go\nfunc main() {\n```')).ok, false);
  assert.equal((await gate(b, '```go\nfunc main() {}\n```')).ok, true);
  if (hasPy) {
    assert.equal((await gate(b, '```python\nx = 1\n```')).ok, true);
    assert.equal((await gate(b, '```python\ndef f(:\n```')).ok, false);
  }
});

test('agent gate: declared tool, args, required params', async () => {
  const tools = [{ type: 'function', function: { name: 'get', parameters: { required: ['q'] } } }];
  const b = user('x', { tools });
  const call = (name, args) => ({ message: { content: null, tool_calls: [{ id: '1', type: 'function', function: { name, arguments: args } }] } });
  assert.equal((await gate(b, null, call('get', '{"q":1}'))).ok, true);
  assert.match((await gate(b, null, call('nope', '{}'))).reason, /undeclared/);
  assert.match((await gate(b, null, call('get', '{'))).reason, /not JSON/);
  assert.match((await gate(b, null, call('get', '{}'))).reason, /missing param/);
  assert.equal((await gate(b, 'plain text')).ok, true);
});

test('text gate: empty, truncated, refusal, repetition, script, item count', async () => {
  const b = user('Tell me about tea');
  assert.equal((await gate(b, 'Tea is a drink made from leaves.')).ok, true);
  assert.equal((await gate(b, '  ')).ok, false);
  assert.match((await gate(b, 'cut off', { finish: 'length' })).reason, /truncated/);
  assert.match((await gate(b, "I'm sorry, but I can't help with that.")).reason, /refusal/);
  assert.match((await gate(b, 'la '.repeat(60))).reason, /repetitive/);
  assert.match((await gate(user('मुझे चाय के बारे में बताइए कृपया विस्तार से'), 'Tea is a drink made from leaves.')).reason, /script/);
  const l = user('List 3 fruits');
  assert.equal((await gate(l, '- apple\n- pear\n- fig')).ok, true);
  assert.match((await gate(l, '- apple\n- pear')).reason, /asked for 3/);
});

// ---- item 54: checks of the answer itself, where one exists ----
test('a sum is worked out again: 17*23=391 passes and counts as correct, 381 fails', async () => {
  for (const q of ['What is 17*23?', '17 × 23', 'Calculate 17 x 23. Reply with only the number.']) {
    assert.deepEqual(await gate(user(q), '17 × 23 = **391**'), { ok: true, reason: 'ok', check: 'arithmetic', correct: true }, q);
    assert.equal((await gate(user(q), '391')).correct, true);
    assert.match((await gate(user(q), '381')).reason, /sum/);
    assert.match((await gate(user(q), '17*23 = 381')).reason, /sum/);
  }
  const why = user('How much paint do we need for the hall?');
  assert.match((await gate(why, 'Each wall is 12 * 3 = 38 square metres, so buy two tins.')).reason, /sum/, 'a wrong step in any answer');
  const right = await gate(why, 'Each wall is 12 * 3 = 36 square metres; 36/7 = 5.14, about 1/2 + 1/3 = 5/6 of a tin, 17 / 5 = 3 remainder 2, and 2x + 3 = 9.');
  assert.deepEqual([right.ok, right.correct], [true, undefined], 'right steps do not prove the answer');
  assert.equal((await gate(user('What is 10/3 * 2?'), 'About 6.67')).correct, true);
  assert.deepEqual([(await gate(user('What is 9/11?'), 'A date: 11 September 2001.')).correct, (await gate(user('What is 24/7 support?'), 'Help at any hour, 365 days.')).ok], [undefined, true]);
});

test('schema: nested objects, items, enums, options and references are checked', async () => {
  const schema = { type: 'object', required: ['lines'], additionalProperties: false, $defs: { money: { type: 'object', required: ['amount'], properties: { amount: { type: 'number' } } } },
    properties: { kind: { enum: ['a', 'b'] }, note: { anyOf: [{ type: 'string' }, { type: 'null' }] }, lines: { type: 'array', minItems: 1, items: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, price: { $ref: '#/$defs/money' } } } } } };
  const b = user('x', { response_format: { type: 'json_schema', json_schema: { schema } } }), g = o => gate(b, JSON.stringify(o));
  assert.equal((await g({ kind: 'a', note: null, lines: [{ name: 'x', price: { amount: 2 } }] })).ok, true);
  for (const [bad, why] of [[{ lines: [{ name: 5 }] }, /lines\[\]\.name" is not string/], [{ lines: [{ name: 'x', price: { amount: '2' } }] }, /price\.amount" is not number/], [{ lines: [{}] }, /missing required key "lines\[\]\.name"/],
    [{ lines: [] }, /number of items/], [{ kind: 'c', lines: [{ name: 'x' }] }, /allowed values/], [{ note: 3, lines: [{ name: 'x' }] }, /none of its options/], [{ zzz: 1, lines: [{ name: 'x' }] }, /^(?!.*zzz).*does not allow/], [[], /not object/]])
    assert.match((await g(bad)).reason, why);
});

test('extraction: an invented invoice number fails; found values pass but do not count as correct', async () => {
  const b = user('Extract the fields.\nInvoice INV-2041 of 3 May 2027 from Acme Ltd, total EUR 1,204.50, VAT 7%.', { response_format: { type: 'json_object' } }), g = o => gate(b, JSON.stringify(o));
  assert.deepEqual(await g({ number: 'INV-2041', date: '2027-05-03', supplier: 'Acme Ltd', total: 1204.5, vat: 7, lines: [{ quantity: 1 }] }), { ok: true, reason: 'ok', check: 'values are in the source' });
  for (const bad of [{ number: 'INV-2042' }, { total: 1204.6 }, { vat: 0.07 }, { date: '2027-05-04' }]) assert.match((await g(bad)).reason, /not in the source/);
  assert.equal((await gate(user('Make up a sample invoice', { response_format: { type: 'json_object' } }), '{"number":"INV-9"}')).ok, true, 'only when asked to extract');
});

test('code: the tests the caller sent are run on the answer', async () => {
  const b = user('Write add(a, b)', { tests: ['add(1, 2) === 3', "add('a', 'b') === 'ab'"] });
  assert.deepEqual(await gate(b, '```js\nexport const add = (a, b) => a + b;\n```'), { ok: true, reason: 'ok', check: 'tests', correct: true });
  assert.match((await gate(b, '```js\nconst add = (a, b) => Number(a) + Number(b);\n```')).reason, /1 of 2 of your tests/);
  assert.equal((await gate(b, '```js\nprocess.exit(0)\n```')).ok, false);
});
