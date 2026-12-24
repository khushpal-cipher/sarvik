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
  assert.equal(row.saved_usd, Math.round((row.baseline_usd - row.actual_usd) * 1e8) / 1e8);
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
