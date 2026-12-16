import test from 'node:test';
import assert from 'node:assert/strict';
import { settle, cost } from '../src/ledger.js';

const cheap = { in: 0.10, out: 0.50 }, mid = { in: 0.29, out: 0.59 }, base = { in: 2, out: 10 };

test('actual counts every attempt, baseline prices only the final answer', () => {
  const attempts = [
    { price: cheap, tin: 1000, tout: 200 },   // failed tier 0
    { price: mid, tin: 1000, tout: 300 },     // passing tier 1
  ];
  const s = settle({ attempts, final: { tin: 1000, tout: 300 }, baseline: base, factor: 1, verified: true });
  const actual = cost(cheap, 1000, 200) + cost(mid, 1000, 300);
  assert.ok(Math.abs(s.actual - actual) < 1e-12);
  assert.ok(Math.abs(s.baseline - (1000 * 2 + 300 * 10) / 1e6) < 1e-12);
  assert.ok(Math.abs(s.saved - (s.baseline - actual)) < 1e-12);
});

test('cache hit costs 0 and baseline factor scales tokens', () => {
  const s = settle({ attempts: [], final: { tin: 1000, tout: 1000 }, baseline: base, factor: 1.5, verified: true, cacheHit: true });
  assert.equal(s.actual, 0);
  assert.ok(Math.abs(s.saved - 0.018) < 1e-12);
});
