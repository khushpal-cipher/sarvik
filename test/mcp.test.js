import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kif-mcp-'));
process.env.KIF_DB = join(dir, 'ledger.db');
const { record } = await import('../src/ledger.js');
test.after(() => rmSync(dir, { recursive: true, force: true }));

// Everything over stdin/stdout of the real script, no network: FAKE_UPSTREAM_URL points nowhere and no tool here calls a model.
const rpc = (...msgs) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning',
  new URL('../scripts/kif-mcp.mjs', import.meta.url).pathname], {
  input: msgs.map(m => typeof m === 'string' ? m : JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8',
  env: { ...process.env, FAKE_UPSTREAM_URL: 'http://127.0.0.1:9', KIF_EMBED_URL: 'off' } })
  .trim().split('\n').map(l => JSON.parse(l)).sort((a, b) => (a.id ?? -1) - (b.id ?? -1));

for (const [tags, actual, extra] of [[{ pr: '431', task: 'code' }, 0.001, {}], [{ pr: '431' }, 0.002, { escalations: 1 }],
  [{ ticket: 'KIF-12' }, 0, { cache_hit: 1 }]])
  record({ team: 't', key_id: 'k', tags: JSON.stringify(tags), requested_model: 'kif/auto', baseline_model: 'claude-sonnet-5-5',
    tier_path: '[]', served_model: 'qwen3.8-27b', gates: '{}', tokens_in: 100, tokens_out: 50, actual_usd: actual, baseline_usd: 0.01,
    saved_usd: 0.01 - actual, cache_hit: 0, form_ok: 1, correct_checked: 1, escalations: 0, gate_failed: 0, latency_ms: 5, upstream_ms: 4,
    features: '{}', route_reason: 'policy:code->qwen3.8-27b', ...extra });

const KEPT = ['files_list', 'file_read', 'file_write', 'memory_list', 'memory_add', 'skills_list', 'skill_get', 'skill_put', 'kept_delete', 'connections_list', 'settings_get', 'settings_explain'];
test('initialize, tools/list, tools/call status and cost_by_tag, and a JSON-RPC error for an unknown method', () => {
  const [init, list, status, tags, unknown] = rpc(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'cost_by_tag', arguments: { since: '1h' } } },
    { jsonrpc: '2.0', id: 5, method: 'no/such/method' });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.deepEqual(list.result.tools.map(t => t.name), ['ask', 'make_pdf', 'make_slides', 'read_pdf', ...KEPT, 'whoami', 'call_usage', 'why_model', 'usage_summary', 'status', 'cost_by_tag']);
  const s = status.result.content[0];
  assert.equal(s.type, 'text');
  assert.match(s.text, /3 req · paid \$0\.003000 · the same answers at \S+ list price \$0\.030000 · failed or unchecked 0 of 3, 0% of spend · not checked for correctness 0 of 3, 0% · quality not compared · cache 33\.3% · escalation 50%/);
  assert.match(tags.result.content[0].text, /^pr=431  2 req  cost \$0\.003000  unchecked \$0\.000000  saved on answers checked correct \$0\.017000/);
  assert.deepEqual(unknown.error, { code: -32601, message: 'method not found: no/such/method' });
  assert.equal(unknown.id, 5);
});

test('bad JSON and a bad tool argument come back as JSON-RPC errors', () => {
  const [parse, bad] = rpc('{not json', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'status', arguments: { since: 'soon' } } });
  assert.equal(parse.error.code, -32700);
  assert.equal(bad.error.code, -32602);
});
