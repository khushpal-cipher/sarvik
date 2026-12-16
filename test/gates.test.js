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
