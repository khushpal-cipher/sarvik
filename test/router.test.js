import test from 'node:test';
import assert from 'node:assert/strict';
import { features, score, LOW, HIGH } from '../src/router.js';

const req = (content, extra = {}) => ({ messages: [{ role: 'user', content }], ...extra });

test('easy short prompt scores into tier 0', () => {
  const s = score(features(req('Summarize this paragraph in one line.')));
  assert.ok(s < LOW, s);
});

test('hard design prompt scores into tier 2', () => {
  const s = score(features(req('Design the architecture and refactor the module to fix the race condition in the code')));
  assert.ok(s > HIGH, s);
});

test('mid prompt lands in the ambiguous band', () => {
  const s = score(features(req('Write a function that parses dates')));
  assert.ok(s >= LOW && s <= HIGH, s);
});

test('output type detection', () => {
  assert.equal(features(req('hi', { response_format: { type: 'json_object' } })).type, 'json');
  assert.equal(features(req('hi', { tools: [{}] })).type, 'agent_step');
  assert.equal(features(req('fix this ```js\nx\n```')).type, 'code');
  assert.equal(features(req('hello')).type, 'text');
});
