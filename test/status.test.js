import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kif-status-'));
process.env.KIF_DB = join(dir, 'ledger.db');
const { record } = await import('../src/ledger.js');
test.after(() => rmSync(dir, { recursive: true, force: true }));

const cli = (...args) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning',
  new URL('../scripts/kif-status.mjs', import.meta.url).pathname, '--no-color', ...args], { encoding: 'utf8' });

test('missing or empty ledger prints a hint, not a crash', () => {
  assert.match(cli('--db', join(dir, 'nope.db')), /No requests/);
  assert.match(cli('--db', process.env.KIF_DB), /No requests/); // table exists, zero rows
});

test('seeded rows produce totals; --tag filters; --oneline is one line', () => {
  const row = (tags, actual, baseline, extra = {}) => record({ team: 't', key_id: 'k', tags: JSON.stringify(tags),
    requested_model: 'kif/auto', baseline_model: 'claude-sonnet-5-5', tier_path: '[]', served_model: 'qwen3.8-27b', gates: '{}',
    tokens_in: 100, tokens_out: 50, actual_usd: actual, baseline_usd: baseline, saved_usd: baseline - actual, cache_hit: 0,
    form_ok: 1, correct_checked: 1, escalations: 0, gate_failed: 0, latency_ms: 10, upstream_ms: 8, features: '{}',
    route_reason: 'policy:code->qwen3.8-27b (task=code, inferred)', ...extra });
  row({ pr: '431' }, 0.001, 0.01);
  row({ pr: '431', ticket: 'KIF-12' }, 0.002, 0.01, { escalations: 1 });
  row({ pr: '500' }, 0, 0.01, { cache_hit: 1, served_model: 'gpt-oss-20b' });

  const all = JSON.parse(cli('--db', process.env.KIF_DB, '--json'));
  assert.equal(all.requests, 3);
  assert.ok(Math.abs(all.saved_usd - 0.027) < 1e-12);
  assert.equal(all.saved_pct, 90);
  assert.equal(all.cache_hit_pct, 33.3);
  assert.equal(all.escalation_pct, 50);

  const pr = JSON.parse(cli('--db', process.env.KIF_DB, '--json', '--tag', 'pr=431'));
  assert.equal(pr.requests, 2);
  assert.ok(pr.tags.every(t => t.tag !== 'pr=500'));

  const one = cli('--db', process.env.KIF_DB, '--oneline');
  assert.equal(one.trimEnd().split('\n').length, 1);
  assert.match(one, /3 req · paid \$0\.003000 · .*list price \$0\.030000 · failed or unchecked 0 of 3, 0% of spend · not checked for correctness 0 of 3, 0%/);

  const full = cli('--db', process.env.KIF_DB);
  assert.match(full, /Model mix/);
  assert.match(full, /pr=431/);
  assert.match(full, /policy:code->qwen3.8-27b/);
  assert.doesNotMatch(full, /\x1b\[/); // --no-color and not a TTY
});
