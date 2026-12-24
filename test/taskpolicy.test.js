import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, ladder } from '../src/taskpolicy.js';

test('map pins code to qwen3.8-27b, inferred from features', () => {
  assert.deepEqual(decide({ model: 'kif/auto', type: 'code' }), { pick: 'qwen3.8-27b', inferred: true, rule: 'policy:code->qwen3.8-27b (task=code, inferred)' });
});

test('task from header or kif/task:<name> model', () => {
  assert.equal(decide({ model: 'kif/auto', task: 'json', type: 'text' }).rule, 'policy:json->gpt-oss-20b (task=json, header)');
  assert.equal(decide({ model: 'kif/task:agent_step', type: 'text' }).pick, 'gpt-oss-120b');
});

test('override wins: header over model over task map', () => {
  assert.deepEqual(decide({ model: 'kif/qwen3.8-27b', header: 'kif/gpt-oss-120b', task: 'code' }),
    { pick: 'gpt-oss-120b', rule: 'override:header->gpt-oss-120b' });
  assert.equal(decide({ model: 'kif/gpt-oss-20b', task: 'code' }).rule, 'override:model->gpt-oss-20b');
});

test('a model name nobody serves is unknown, a Claude name stands for auto, a bare id is that model', () => {
  assert.deepEqual(decide({ model: 'grok-4.7' }), { unknown: 'grok-4.7' });
  assert.deepEqual(decide({ model: 'kif/grok-4.7' }), { unknown: 'grok-4.7' });
  const c = decide({ model: 'claude-opus-5-5', type: 'text' });
  assert.deepEqual([c.pick, c.substituted], ['auto', 'claude-opus-5-5']);
  assert.equal(decide({ model: 'gpt-oss-20b' }).pick, 'gpt-oss-20b');
  assert.equal(decide({ model: 'auto', type: 'text' }).pick, 'auto');
  assert.equal(decide({ model: 'grok-4.7', header: 'kif/gpt-oss-20b' }).pick, 'gpt-oss-20b', 'the header decides, so the name does not matter');
});

test('unknown task and text fall to the default (auto)', () => {
  assert.equal(decide({ model: 'kif/auto', task: 'poetry' }).rule, 'policy:default->auto (task=poetry, header)');
  assert.equal(decide({ model: 'kif/auto', type: 'text' }).rule, 'policy:default->auto (task=text, inferred)');
});

test('ladder climbs tiers, max 3 rungs, never repeats a model', () => {
  const m = (id, tier) => ({ id, tier });
  const byTier = [m('a', 0), m('b', 0), m('c', 1), m('d', 2), m('e', 2), m('f', 3)];
  assert.deepEqual(ladder(byTier, byTier[1]).map(x => x.id), ['b', 'c', 'd']);
  assert.deepEqual(ladder(byTier, byTier[3], 5).map(x => x.id), ['d', 'f']);
  const ids = ladder(byTier, byTier[0], 10).map(x => x.id);
  assert.equal(new Set(ids).size, ids.length);
});
