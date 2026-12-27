// Items 217, 218 and 85: where tuning could pay, examples given on purpose, a tuned model for one organisation, and before against after.
import { chat, close, addKey, bodies, db, base } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config, available } from '../src/upstream.js';
import { MODEL_PREFIX } from '../src/brand.js';
import { publicConfig } from '../src/server.js';
import { split } from '../scripts/tune-export.mjs';
import { find } from '../scripts/tune-find.mjs';
import { against } from '../scripts/eval.mjs';
import { putKept, listKept } from '../public/assets/chat-send.js';

test.after(close);
config().models.push({ id: 'acme-support', teams: ['acme'], tier: 0, licence: 'Apache-2.0', price: { in: 0, out: 0 }, upstream: { ollama: 'acme-support' }, lanes: { ollama: { context: 32768, max_output: 8192 } } });
const acme = addKey('kif_tune_acme', 'acme'), other = addKey('kif_tune_other', 'other');
const ask = (key, model, headers = {}) => chat({ model, messages: [{ role: 'user', content: 'hello there' }] }, headers, key);
const get = (key, path) => fetch(base + path, { headers: { authorization: 'Bearer ' + key } });

test('a tuned model answers its own organisation and does not exist for another one', async () => {
  const mine = await ask(acme, 'kif/acme-support');
  assert.equal(mine.status, 200); await mine.json();
  assert.equal(bodies.at(-1).model, 'acme-support');
  assert.ok((await (await get(acme, '/v1/models')).json()).data.some(m => m.id === MODEL_PREFIX + 'acme-support'));

  const sent = bodies.length, plain = async (m, h) => { const r = await ask(other, m, h), b = await r.json(); return [r.status, JSON.stringify(b.error).replaceAll('acme-support', 'X').replaceAll('nobody-has-this', 'X')]; };
  assert.deepEqual(await plain('kif/acme-support'), await plain('kif/nobody-has-this'), 'the same answer as for a name nobody serves');
  assert.deepEqual(await plain('kif/auto', { 'x-kif-model': 'acme-support' }), await plain('kif/auto', { 'x-kif-model': 'nobody-has-this' }));
  assert.equal((await plain('kif/acme-support'))[0], 404);
  assert.equal(bodies.length, sent, 'nothing was sent anywhere');
  assert.doesNotMatch(await (await get(other, '/v1/models')).text(), /acme-support/);
  assert.equal((await get(other, '/v1/models/kif/acme-support')).status, 404);
  assert.doesNotMatch(JSON.stringify(publicConfig()), /acme-support/);
  assert.ok(!available().some(m => m.id === 'acme-support'), 'where no organisation is known it is not there');
});

test('Auto never picks a tuned model, not even for its own organisation', async () => {
  const from = bodies.length;
  await (await ask(acme, 'kif/auto')).json(); await (await chat({ model: 'kif/auto', messages: [{ role: 'user', content: 'ERROR_500_ALL' }] }, {}, acme)).text();
  assert.ok(bodies.length > from + 1);
  assert.ok(!bodies.slice(from).some(b => b.model === 'acme-support'));
});

const example = (q, a = 'an answer', model = 'gpt-oss-20b') => JSON.stringify({ model, messages: [{ role: 'user', content: q }, { role: 'assistant', content: a }] });
test('an example is kept by the person who gave it, and the export takes one organisation\'s only', async () => {
  for (let i = 0; i < 30; i++) assert.ok(!(await putKept({ key: acme, kind: 'example', name: 'ex-' + i, text: example('question ' + i), base })).error);
  await putKept({ key: other, kind: 'example', name: 'ex-1', text: example('SECRET OF OTHER'), base });
  assert.equal((await listKept({ key: acme, kind: 'example', base })).data.length, 30);
  await putKept({ key: acme, kind: 'memory', text: 'NOT AN EXAMPLE', base });
  const dir = mkdtempSync(join(tmpdir(), 'tune-')), file = join(dir, 'l.db'), out = join(dir, 'out');
  try {
    db.exec(`vacuum into '${file}'`);
    const said = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/tune-export.mjs', '--db', file, '--team', 'acme', '--out', out], { encoding: 'utf8' });
    assert.match(said, /30 examples given; left out: 0/);
    const all = ['train', 'valid', 'test'].flatMap(f => readFileSync(join(out, f + '.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)));
    assert.equal(all.length, 30);
    assert.deepEqual(Object.keys(all[0]), ['messages']);
    assert.doesNotMatch(JSON.stringify(all), /SECRET|NOT AN/);
    assert.equal(statSync(join(out, 'train.jsonl')).mode & 0o777, 0o600);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('answers of closed or unreviewed models, broken rows and repeats are left out and counted', () => {
  const s = split([example('Same  question', 'old'), example('same question', 'new'), example('b', 'x', 'claude-opus-5-6'), example('c', 'x', 'kif/qwen3.8-27b'), example('d', 'x', 'llama-3.3-70b-instruct'), example('e', 'x', 'no-such-model'), example('f', ' '), 'not json', '{"messages":[1,2]}'].map((body, i) => ({ body, owner: 'p' + i % 2 })));
  assert.deepEqual(s.left, { unreadable: 3, other_licence: 3, repeated: 1 });
  const all = [...s.train, ...s.valid, ...s.test];
  assert.equal(all.length, 2);
  assert.equal(all.find(x => /same/i.test(x.messages[0].content)).messages[1].content, 'new');
});

test('the report on where tuning pays: repeated dear work does, cheap or rare work does not', () => {
  const l = new DatabaseSync(':memory:');
  l.exec('create table keys (team text); create table requests (id integer primary key, ts, team, tags, features, tokens_in, tokens_out, actual_usd, correct_checked, cache_hit, served_model); create table feedback (request, good)');
  const add = (n, task, usd, more = {}) => { for (let i = 0; i < n; i++) l.prepare('insert into requests (ts,team,tags,features,tokens_in,tokens_out,actual_usd,correct_checked,cache_hit,served_model) values (?,?,?,?,?,?,?,?,?,?)').run(more.ts ?? 1000, 't_x', JSON.stringify(task ? { task } : {}), '{"type":"text"}', 1000, 1000, usd, 1, more.hit ?? 0, 'm'); };
  add(300, 'tickets', 0.05); add(300, 'cheap', 0.0002); add(5, 'rare', 1); add(300, null, 0.002); add(50, 'tickets', 0.05, { hit: 1 }); add(50, 'tickets', 0.05, { ts: -1e12 });
  l.exec('insert into feedback values (1,1),(2,0)');
  const r = Object.fromEntries(find(l, { price: { in: 0.1, out: 0.3 }, now: 2000 }).map(x => [x.work, x]));
  assert.deepEqual([r['task tickets'].calls, r['task tickets'].verdict, r['task tickets'].good, r['task tickets'].bad, r['task tickets'].checked], [300, 'worth a test', 1, 1, 300]);
  assert.ok(Math.abs(r['task tickets'].saves - (15 - 0.12)) < 1e-6);
  assert.match(r['task cheap'].verdict, /already runs at that price/);
  assert.equal(r['task rare'].verdict, 'too few calls to say');
  assert.match(Object.values(r).find(x => x.work.startsWith('kind ')).verdict, /not pay within six months/);
});

test('before against after: both pass rates with ranges, on a set of your own, whose answers stay out of the public results', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tune-set-')), before = readFileSync('EVAL.md', 'utf8');
  try {
    const { createHash } = await import('node:crypto'), { mkdirSync } = await import('node:fs'); mkdirSync(join(dir, 'results'));
    const tasks = Array.from({ length: 40 }, (_, i) => ({ id: 't' + i, group: 'support', prompt: 'q' + i, check: { kind: 'text', any: ['yes'] } }));
    writeFileSync(join(dir, 'tasks.jsonl'), tasks.map(t => JSON.stringify(t) + '\n').join(''));
    const stamp = t => createHash('sha256').update(JSON.stringify([undefined, undefined, t.prompt])).digest('hex').slice(0, 10);
    for (const [m, right] of [['base-one', 10], ['tuned-one', 35]]) writeFileSync(join(dir, 'results', m + '@full.jsonl'), tasks.map((t, i) => JSON.stringify({ id: t.id, task: stamp(t), answer: 'Answer: ' + (i < right ? 'yes' : 'no'), tin: 1, tout: 1, usd: 0 }) + '\n').join(''));
    const { relative } = await import('node:path');
    const said = m => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/eval.mjs', '--set', relative(process.cwd(), dir), '--models', m, '--report', '--write'], { encoding: 'utf8' });
    assert.match(said('base-one,tuned-one'), /tuned-one 35 of 40 right, 87\.5% \([\d.]+% to [\d.]+%\); base-one 10 of 40 right, 25\.0% .*Difference 62\.5 points .*: better\./);
    assert.match(said('tuned-one,base-one'), /: worse\./);
    assert.match(said('base-one,base-one'), /no difference shown/);
    assert.equal(readFileSync('EVAL.md', 'utf8'), before, 'the public page is not touched');
    assert.match(await against(['a-model', 'b-model'], 'full', tasks), /no task has a graded answer from both/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
