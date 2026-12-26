import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workload, recordFixtures } from '../scripts/bench.mjs';

const dir = mkdtempSync(join(tmpdir(), 'kif-bench-test-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const price = Object.fromEntries(JSON.parse(readFileSync(new URL('../models.json', import.meta.url))).models.map(m => [m.id, m.price]));
const r8 = x => Math.round(x * 1e8) / 1e8;

// Record fixtures the way a live run does: from gateway-shaped answers. One rewrite gets no answer, so replay must show it failed.
const items = workload(24, 'keyless'); // replay rebuilds the workload of the mode that recorded it
const missing = items.find(i => i.type === 'docs.rewrite');
const results = items.map((it, n) => ({ it, body: it === missing ? { error: { code: 'upstream_unavailable' } } : {
  model: 'openai-fast', usage: { prompt_tokens: 2000 + 37 * n, completion_tokens: 120 + n },
  choices: [{ message: { content: it.type === 'support.triage'
    ? '{"category":"billing","priority":"normal","needs_human":false,"summary":"double charge"}' : 'A short, plain answer.' } }] } }));
const fixtures = recordFixtures(results, 'keyless', '2026-12-15');
writeFileSync(join(dir, 'fixtures.json'), JSON.stringify(fixtures));

const replay = name => {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', new URL('../scripts/bench.mjs', import.meta.url).pathname], {
    env: { ...process.env, KIF_BENCH_MODE: 'replay', KIF_BENCH_FIXTURES: join(dir, 'fixtures.json'),
      KIF_BENCH_MD: join(dir, 'BENCH.md'), KIF_BENCH_JSON: join(dir, name) }, stdio: ['ignore', 'ignore', 'ignore'] });
  return JSON.parse(readFileSync(join(dir, name)));
};
const a = replay('a.json'), b = replay('b.json');

test('the workload is 24 requests of 2000 to 6000 tokens of context, with the repeats a real queue has', () => {
  assert.equal(items.length, 24);
  for (const it of workload(24)) {
    const chars = it.body.messages.reduce((n, m) => n + m.content.length, 0);
    assert.ok(chars >= 8000 && chars <= 26000, `${it.type} has ${chars} chars`);
  }
  assert.equal(new Set(workload(24).filter(i => i.type === 'support.answer').map(i => i.body.messages.at(-1).content)).size, 7);
  const traces = items.filter(i => i.type === 'dev.explain').map(i => i.body.messages.at(-1).content);
  assert.equal(traces.length - new Set(traces).size, 1, 'the same stack trace is pasted twice');
  for (const it of workload(24, 'keyless')) {
    const chars = it.body.messages.reduce((n, m) => n + m.content.length, 0);
    assert.ok(chars < 16000, `keyless ${it.type} has ${chars} chars, over the keyless tier's limit`);
  }
  assert.equal(Object.keys(fixtures.completions).length, 22, '23 answers, one is a repeat of the same message');
});

test('replay totals are reproducible to the cent from the fixtures', () => {
  assert.deepEqual(a.overall, b.overall);
  assert.deepEqual(a.by_type, b.by_type);
  const fromAttempts = r8(a.rows.reduce((s, r) => s + r.attempts.reduce((t, x) =>
    t + x.tokens_in * price[x.model].in / 1e6 + x.tokens_out * price[x.model].out / 1e6, 0), 0));
  assert.equal(a.overall.actual_usd.toFixed(2), fromAttempts.toFixed(2));
  assert.ok(Math.abs(a.overall.actual_usd - fromAttempts) < 1e-7);
});

test('savings = counterfactual - actual and cache hit rate = hits / requests, for every type and overall', () => {
  for (const s of [...Object.values(a.by_type), a.overall]) {
    assert.equal(s.savings_usd, r8(s.counterfactual_usd - s.actual_usd));
    assert.equal(s.cache_hit_rate, s.cache_hits / s.requests);
  }
  assert.ok(a.overall.cache_hits >= 1, 'the repeated questions hit the cache');
});

test('every task type appears, and a failed request is counted, not hidden', () => {
  assert.deepEqual(Object.keys(a.by_type).sort(),
    ['dev.explain', 'dev.review', 'docs.rewrite', 'docs.summarise', 'support.answer', 'support.triage']);
  assert.equal(a.overall.requests, 24);
  assert.equal(a.by_type['docs.rewrite'].failed, 1);
  assert.equal(a.overall.failed, 1);
  assert.deepEqual(a.failures.map(f => [f.type, f.status]), [['docs.rewrite', 502]]);
  const md = readFileSync(join(dir, 'BENCH.md'), 'utf8');
  assert.match(md, /## Mode: replay/);
  assert.match(md, /Measured: nothing new/);
  assert.match(md, /Failed requests \(counted in the table, not dropped\):\n\n- #\d+ docs\.rewrite: HTTP 502 upstream_unavailable/);
  for (const t of Object.keys(a.by_type)) assert.match(md, new RegExp(`\\| ${t.replace('.', '\\.')} \\|`));
  assert.equal(md.match(/<!-- bench:replay -->/g).length, 1, 'a second run replaces its section');
});

// ---- item 80: the rule for "same quality", fixed before any run ----
test('the known range for known pass and fail lists; equal rates on 150 tasks do not show the same quality', async () => {
  const { range, compare } = await import('../scripts/eval.mjs');
  const list = (k, n) => Array.from({ length: n }, (_, i) => i < k), near = (x, y) => assert.ok(Math.abs(x - y) < 0.0006, `${x} is not ${y}`);
  // Newcombe 1998, table II: 56/70 against 48/80 -> 0.0524 to 0.3339 (method 10)
  const c = compare(list(56, 70), list(48, 80));
  near(c.low, 0.0524); near(c.high, 0.3339);
  const [lo, hi] = range(81, 263); // his table I: 0.2553 to 0.3662
  near(lo, 0.2553); near(hi, 0.3662);
  const same = compare(list(120, 150), list(120, 150));
  assert.equal(same.verdict, 'not shown');
  assert.ok(same.low < -0.08 && same.low > -0.11, 'plus or minus 9 points');
  assert.equal(compare(list(800, 1000), list(800, 1000)).verdict, 'same quality');
  assert.equal(compare(list(700, 1000), list(800, 1000)).verdict, 'not shown');
  assert.equal(compare([], []).verdict, 'not shown');
});
