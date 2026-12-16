import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, ladder } from '../src/taskpolicy.js';

test('map pins code to qwen3-32b, inferred from features', () => {
  assert.deepEqual(decide({ model: 'kif/auto', type: 'code' }), { pick: 'qwen3-32b', rule: 'policy:code->qwen3-32b (task=code, inferred)' });
});

test('task from header or kif/task:<name> model', () => {
  assert.equal(decide({ model: 'kif/auto', task: 'json', type: 'text' }).rule, 'policy:json->gpt-oss-20b (task=json, header)');
  assert.equal(decide({ model: 'kif/task:agent_step', type: 'text' }).pick, 'gpt-oss-120b');
});

test('override wins: header over model over task map', () => {
  assert.deepEqual(decide({ model: 'kif/qwen3-32b', header: 'kif/gpt-oss-120b', task: 'code' }),
    { pick: 'gpt-oss-120b', rule: 'override:header->gpt-oss-120b' });
  assert.equal(decide({ model: 'kif/gpt-oss-20b', task: 'code' }).rule, 'override:model->gpt-oss-20b');
});

test('unknown task and text fall to the default (auto)', () => {
  assert.equal(decide({ model: 'gpt-4o', task: 'poetry' }).rule, 'policy:default->auto (task=poetry, header)');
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
