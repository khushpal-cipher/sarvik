import { chat, close, lastRow } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test.after(close);
const price = Object.fromEntries(JSON.parse(readFileSync(new URL('../models.json', import.meta.url))).models.map(m => [m.id, m.price]));
const recompute = row => Math.round(JSON.parse(row.attempts)
  .reduce((s, a) => s + a.tokens_in * price[a.model].in / 1e6 + a.tokens_out * price[a.model].out / 1e6, 0) * 1e8) / 1e8;
const jsonAsk = { messages: [{ role: 'user', content: 'Summarize into JSON' }], response_format: { type: 'json_object' } };

test('actual_usd is tokens times published price over every attempt, to 8 decimals', async () => {
  const r = await (await chat(jsonAsk)).json();
  const row = lastRow();
  assert.equal(JSON.parse(row.attempts).length, 2, 'failed gpt-oss-20b try plus qwen3.8-27b');
  assert.equal(row.actual_usd, recompute(row));
  assert.equal(r.usage.cost, row.actual_usd);
  assert.equal(r.kif.cost_usd, row.actual_usd);
  assert.equal(row.tokens_in, JSON.parse(row.attempts).reduce((n, a) => n + a.tokens_in, 0));
  assert.deepEqual([row.saved_usd, r.kif.gate.correct_checked], [0, false], 'valid JSON is not a correct answer');
});

test('a row with a failed attempt costs more than the same row without one', async () => {
  await chat(jsonAsk);
  const escalated = lastRow();
  await chat(jsonAsk, { 'x-kif-model': 'kif/qwen3.8-27b' });
  const direct = lastRow();
  assert.equal(direct.served_model, escalated.served_model);
  assert.equal(JSON.parse(direct.attempts).length, 1);
  assert.equal(direct.actual_usd, recompute(direct));
  assert.ok(escalated.actual_usd > direct.actual_usd);
  assert.equal(escalated.baseline_usd, direct.baseline_usd, 'baseline prices only the served answer');
});

test('an unverified answer saves nothing', async () => {
  const r = await (await chat({ ...jsonAsk, messages: [{ role: 'user', content: 'BAD_JSON_ALL as JSON' }] })).json();
  assert.equal(r.kif.gate.passed, false);
  assert.equal(r.kif.saved_usd, 0);
  assert.equal(lastRow().saved_usd, 0);
  assert.ok(lastRow().actual_usd > 0);
});

test('tests sent with a code request are run on the answer: only then is the saving proven, and only when the server allows it', async () => {
  const { fakeUpstream, startGateway } = await import('./spawn.js'), { mkdtempSync, rmSync } = await import('node:fs'), { join } = await import('node:path'), { DatabaseSync } = await import('node:sqlite');
  const seen = [], up = await fakeUpstream(b => { seen.push(b); return b.model.includes('20b') ? '```js\nconst add = (a, b) => a - b;\n```' : '```js\nconst add = (a, b) => a + b;\n```'; });
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'kif-tests-')), env = { KIF_DB: join(dir, 'l.db'), KIF_ADMIN_KEY: 'adm', FAKE_UPSTREAM_URL: up.url };
  const run = async (extra, body) => {
    const gw = await startGateway({ env: { ...env, ...extra }, log: join(dir, 'log') });
    const post = (path, h, b) => fetch(gw.url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
    try { const { key } = await (await post('/api/keys', { 'x-admin-key': 'adm' }, { team: 't' })).json(), r = await post('/v1/chat/completions', { authorization: 'Bearer ' + key }, body); return { status: r.status, ...(await r.json()) }; }
    finally { await gw.stop('SIGTERM'); }
  };
  const ask = { model: 'kif/task:json', messages: [{ role: 'user', content: 'Write add(a, b) in JavaScript.' }], tests: ['add(1, 2) === 3'] };
  try {
    const off = await run({}, ask);
    assert.deepEqual([off.status, off.error.param, seen.length], [400, 'tests', 0]);
    assert.equal((await run({ KIF_RUN_TESTS: '1' }, { ...ask, tests: 'add(1, 2) === 3' })).status, 400);
    const r = await run({ KIF_RUN_TESTS: '1' }, ask);
    assert.deepEqual([r.status, r.kif.gate.passed, r.kif.gate.correct_checked, r.kif.gate.check, r.kif.gate.escalations], [200, true, true, 'tests', 1], 'the first model failed the test');
    assert.ok(r.kif.saved_usd > 0 && seen.every(b => !('tests' in b)), 'the provider is not sent the tests');
    const db = new DatabaseSync(env.KIF_DB), row = db.prepare('select * from requests order by id desc').get(); db.close();
    assert.deepEqual([row.form_ok, row.correct_checked, row.saved_usd], [1, 1, r.kif.saved_usd]);
  } finally { up.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('GPT-6.3 Astra and Grok 4.7: the whole request costs the second price once the prompt is over the limit', async () => {
  const { cost } = await import('../src/ledger.js'), { callMax } = await import('../src/pipeline.js');
  const usd = (id, tin, extra) => +cost(price[id], tin, 1000, extra).toFixed(8);
  assert.deepEqual([usd('gpt-6.3-astra', 272_000), usd('gpt-6.3-astra', 272_001)], [2.216, 4.412016]);
  assert.deepEqual([usd('grok-4.7', 199_999), usd('grok-4.7', 200_000)], [0.405998, 0.812]);
  assert.equal(usd('gpt-6.3-astra', 300_000, { cached: 200_000 }), +(1.6 + 0.16 + 0.06).toFixed(8));
  assert.ok(callMax(price['gpt-6.3-astra'], { messages: [{ role: 'user', content: 'x'.repeat(300_000) }], max_tokens: 1000 }) > 6, 'a hold counts the dearer price');
});
