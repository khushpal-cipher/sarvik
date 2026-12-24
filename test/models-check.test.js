import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compare, readList } from '../scripts/models-check.mjs';
import { settle } from '../src/ledger.js';

const cfg = JSON.parse(readFileSync(new URL('../models.json', import.meta.url)));

test('models:check names a missing id, another price and a limit above the provider\'s, and stays quiet when all match', () => {
  const one = { ...cfg, baselines: {}, models: cfg.models.filter(m => m.id === 'gpt-oss-20b') };
  const groq = (id, prompt, context_window) => ({ groq: readList('groq', { data: [{ id, context_window, max_completion_tokens: 65536, pricing: { prompt, completion: '0.00000036' } }, { id: 'new/one', context_window: 1 }] }) });
  const ok = compare(one, groq('openai/gpt-oss-20b', '0.00000017', 131072));
  assert.deepEqual(ok.bad, []);
  assert.match(ok.fresh[0], /1 not in models.json: new\/one/);
  assert.match(compare(one, groq('openai/gpt-oss-21b', '0.00000017', 131072)).bad[0], /^gone: gpt-oss-20b, groq does not list openai\/gpt-oss-20b/);
  assert.deepEqual(compare(one, groq('openai/gpt-oss-20b', '0.0000002', 131072)).bad, ['price: gpt-oss-20b, in is $0.17 here and $0.2 on groq']);
  assert.match(compare(one, groq('openai/gpt-oss-20b', '0.00000017', 8000)).bad[0], /^limit: gpt-oss-20b on groq, context/);
});

test('Haiku 5.5 as the baseline costs its second price for a prompt over 100,000 tokens', () => {
  const b = tin => settle({ attempts: [], final: { tin, tout: 1000 }, baseline: cfg.baselines['claude-haiku-5-5'], verified: true }).baseline;
  assert.equal(b(100_000), 0.0105);
  assert.equal(b(100_001), 0.0525005);
});
