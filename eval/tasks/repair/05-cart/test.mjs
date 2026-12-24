import assert from 'node:assert/strict';
import { total } from './cart.mjs';
assert.deepEqual(total([{ price: 250, quantity: 2 }, { price: 99, quantity: 1 }]), { net: 599, off: 0, total: 599 });
assert.deepEqual(total([{ price: 599, quantity: 1 }], 'TEN'), { net: 599, off: 60, total: 539 });
assert.deepEqual(total([{ price: 10000, quantity: 1 }], 'BIG'), { net: 10000, off: 2500, total: 7500 }, 'the minimum itself counts');
assert.deepEqual(total([{ price: 100, quantity: 1 }], 'NOPE'), { net: 100, off: 0, total: 100 });
assert.deepEqual(total([]), { net: 0, off: 0, total: 0 });
console.log('PASS');
