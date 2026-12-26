import { MODEL_PREFIX as P } from '../src/brand.js';
import { base, close, KEY } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.after(close);
const SECRETS = { GROQ_API_KEY: 'gsk_' + 'A1'.repeat(24), OPENROUTER_API_KEY: 'sk-or-v1-' + 'b2'.repeat(28),
  GITHUB_TOKEN: 'ghp_' + 'C3'.repeat(18), JIRA_API_TOKEN: 'ATATT' + 'd4'.repeat(20), KIF_ADMIN_KEY: 'admin-secret' };

test('/api/config has the ladder, task map and live providers, and no value that looks like a key', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, SECRETS);
  delete process.env.FAKE_UPSTREAM_URL; // read the real provider table
  try {
    const text = await (await fetch(base + '/api/config')).text(), c = JSON.parse(text);
    for (const v of Object.values(SECRETS)) assert.ok(!text.includes(v), 'leaked a secret value');
    assert.doesNotMatch(text, /gsk_|sk-or-|ghp_|Bearer|[A-Za-z0-9_-]{32,}/);
    assert.equal(c.models[0].tier, 0);
    assert.deepEqual(c.models.find(m => m.id === P + 'qwen3.8-27b').price_usd_per_mtok, { input: 0.8, output: 4 });
    assert.equal(c.task_policy.tasks.code, 'qwen3.8-27b');
    assert.equal(c.providers.find(p => p.name === 'groq').live, true);
    assert.equal(c.providers.find(p => p.name === 'groq').enabled_by, 'GROQ_API_KEY');
    assert.equal(c.providers.find(p => p.name === 'pollinations').keyless, true);
    const s = await (await fetch(base + '/api/settings')).text();
    assert.doesNotMatch(s, /gsk_|sk-or-|ghp_|Bearer|[A-Za-z0-9_-]{32,}/);
    assert.deepEqual(Object.keys(JSON.parse(s)).sort(), ['cache', 'compression', 'keyless', 'ledger', 'offline', 'rate_limit', 'routing']);
  } finally { process.env = saved; }
});

test('unconfigured connectors return connected:false instead of throwing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-conn-'));
  const h = { authorization: 'Bearer ' + KEY, 'x-kif-cwd': dir };
  try {
    for (const k of ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN']) delete process.env[k];
    assert.deepEqual(await (await fetch(base + '/api/connectors/jira/status', { headers: h })).json(), { connected: false });
    assert.deepEqual(await (await fetch(base + '/api/connectors/github/status', { headers: h })).json(),
      { connected: false, repo: null, pr: null, branch: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the models page renders with no network calls beyond /api/config and /api/settings', async () => {
  const r = await fetch(base + '/models');
  assert.match(r.headers.get('content-type'), /text\/html/);
  const html = await r.text();
  assert.equal(html.match(/<h1[\s>]/g).length, 1);
  assert.match(html, /href="\/dashboard"/);
  const fetched = [...html.matchAll(/['"](\/api\/[^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual([...new Set(fetched)].sort(), ['/api/config', '/api/settings']);
  assert.doesNotMatch(html, /(src|href)=["']?(https?:)?\/\//, 'no external script, style, font or image');
  assert.doesNotMatch(html, /import\(|XMLHttpRequest|WebSocket|EventSource/);
});
