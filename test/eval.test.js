import test from 'node:test';
import assert from 'node:assert/strict';
import { grade, range, compare, tally, loadTasks, CORE, hosts, lanesOff, patient } from '../scripts/eval.mjs';
import { runTests } from '../src/sandbox.js';

test('the checks: a right answer passes in the shapes models write it, a wrong one does not', async () => {
  const n = v => ({ kind: 'number', value: v, within: 0 });
  assert.equal(await grade(n(1431752), 'So:\n**Answer: 1,431,752**'), true);
  assert.equal(await grade(n(1431752), 'Answer: 1431753'), false);
  assert.equal(await grade(n(-5), 'Answer: −5 %'), true);
  assert.equal(await grade(n(4), 'I think it is 4'), false, 'no answer line');
  assert.equal(await grade({ kind: 'text', any: ['no'] }, 'Answer: No.'), true);
  assert.equal(await grade({ kind: 'text', any: ['no'] }, 'Answer: Not sure'), false);
  assert.equal(await grade({ kind: 'json', value: { a: 1, b: [{ c: 'x' }] } }, '```json\n{"b":[{"c":"x"}],"a":1}\n```'), true);
  assert.equal(await grade({ kind: 'json', value: { a: 1 } }, '{"a":1,"b":2}'), false);
  assert.equal(await grade({ kind: 'facts', all: ['5 days', 'free|no cost'] }, 'It is free and takes 5 days'), true);
  assert.equal(await grade({ kind: 'code', tests: ['f(2)===4'] }, 'Sure:\n```js\nfunction f(x) { return x * 2; }\n```'), true);
});

test("a model's code runs without files, environment, processes, network or an endless loop", async () => {
  assert.equal((await runTests('const f = () => 1', ['f()===1', 'f()===2'])).passed, 1);
  for (const x of ['typeof process', 'typeof require', 'typeof fetch', 'typeof globalThis.constructor.constructor("return process")()'])
    assert.equal((await runTests('', [`${x}==='undefined'`, 'true'])).passed, x.includes('constructor') ? 1 : 2, x);
  assert.equal((await runTests('while(true){}', ['true'])).ok, false);
});

test('every task has a unique id and a check, and graded + failed + skipped is always the number of tasks', () => {
  const tasks = loadTasks();
  assert.equal(new Set(tasks.map(t => t.id)).size, tasks.length);
  assert.equal(tasks.filter(t => CORE.includes(t.group)).length, 150);
  const some = tasks.slice(0, 5), res = new Map([[some[0].id, { pass: true, usd: 2 }], [some[1].id, { pass: false, usd: 1 }], [some[2].id, { pass: null, error: 'x' }]]);
  const s = tally(some, res);
  assert.deepEqual([s.graded, s.passed, s.failed, s.skipped, s.usd_per_pass], [2, 1, 1, 2, 3]);
  assert.equal(s.graded + s.failed + s.skipped, s.tasks);
});

test('results are counted by the host that answered; an old answer without a lane has one only when its model has one', () => {
  assert.equal(hosts('gpt-oss-20b', [{ lane: 'groq' }, { lane: 'cloudflare' }, { lane: 'groq' }]), 'api.groq.com 2, api.cloudflare.com 1');
  assert.equal(hosts('nemotron-3.5-lightning-30b-a3b', [{}]), 'integrate.api.nvidia.com 1');
  assert.equal(hosts('gpt-oss-20b', [{}]), 'host unknown 1');
});

test('an answer asked with a lane switched off says which: an empty key counts, a missing one does not', () => {
  assert.deepEqual(lanesOff({ GROQ_API_KEY: '', NVIDIA_API_KEY: 'x' }), ['groq']);
  assert.deepEqual(lanesOff({}), []);
});

test('a call refused for a minute is asked again by itself; one refused for longer is not', async () => {
  const refuse = (retryAfter, n) => { let i = 0; return async () => { if (i++ < n) throw Object.assign(new Error('busy'), { status: 429, retryAfter }); return i; }; };
  assert.equal(await patient(refuse(0, 2)), 3);
  await assert.rejects(patient(refuse(864, 1)), /busy/);
  await assert.rejects(patient(refuse(undefined, 1)), /busy/);
  await assert.rejects(patient(refuse(0, 9)), /busy/);
});
