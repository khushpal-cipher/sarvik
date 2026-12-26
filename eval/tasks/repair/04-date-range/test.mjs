import assert from 'node:assert/strict';
process.env.TZ = 'Europe/Berlin';
const { range } = await import('./range.mjs');
const { addDays } = await import('./days.mjs');
assert.equal(addDays('2027-02-28', 1), '2027-03-01');
assert.equal(addDays('2027-03-27', 2), '2027-03-29');
assert.deepEqual(range('2027-12-30', '2028-01-01'), ['2027-12-30', '2027-12-31', '2028-01-01']);
assert.deepEqual(range('2027-05-05', '2027-05-05'), ['2027-05-05']);
console.log('PASS');
