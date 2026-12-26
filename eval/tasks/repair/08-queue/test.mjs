import assert from 'node:assert/strict';
import { pool } from './queue.mjs';
let running = 0, most = 0;
const job = (v, ms) => async () => { most = Math.max(most, ++running); await new Promise(r => setTimeout(r, ms)); running--; return v; };
assert.deepEqual(await pool([job('a', 30), job('b', 5), job('c', 10), job('d', 1)], 2), ['a', 'b', 'c', 'd']);
assert.equal(most, 2);
assert.deepEqual(await pool([], 3), []);
await assert.rejects(pool([job(1, 1), async () => { throw new Error('boom'); }], 2), /boom/);
console.log('PASS');
