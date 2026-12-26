import assert from 'node:assert/strict';
import { page } from './page.mjs';
const list = [1, 2, 3, 4, 5, 6, 7];
assert.deepEqual(page(list, 1, 3), { items: [1, 2, 3], pages: 3, number: 1 });
assert.deepEqual(page(list, 3, 3).items, [7]);
assert.equal(page([1, 2, 3, 4], 1, 2).pages, 2);
assert.equal(page([], 1, 2).pages, 0);
console.log('PASS');
