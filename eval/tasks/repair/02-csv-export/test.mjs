import assert from 'node:assert/strict';
import { toCsv } from './csv.mjs';
assert.equal(toCsv([['a', 'b,c'], [1, 2]]), 'a,"b,c"\n1,2');
assert.equal(toCsv([['say "hi"']]), '"say ""hi"""');
assert.equal(toCsv([['two\nlines']]), '"two\nlines"');
assert.equal(toCsv([[null, undefined, 0]]), ',,0');
console.log('PASS');
