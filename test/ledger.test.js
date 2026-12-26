import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'kif-ledger-'));
process.env.KIF_DB = join(dir, 'l.db');
test.after(() => rmSync(dir, { recursive: true, force: true }));
const { settle, cost, record, stats } = await import('../src/ledger.js');
const { report, render } = await import('../src/status.js');

const cheap = { in: 0.10, out: 0.50 }, mid = { in: 0.29, out: 0.59 }, base = { in: 2, out: 10 };

test('actual counts every attempt, baseline prices only the final answer', () => {
  const attempts = [
    { price: cheap, tin: 1000, tout: 200 },   // failed tier 0
    { price: mid, tin: 1000, tout: 300 },     // passing tier 1
  ];
  const s = settle({ attempts, final: { tin: 1000, tout: 300 }, baseline: base, factor: 1, correct: true });
  const actual = cost(cheap, 1000, 200) + cost(mid, 1000, 300);
  assert.ok(Math.abs(s.actual - actual) < 1e-12);
  assert.ok(Math.abs(s.baseline - (1000 * 2 + 300 * 10) / 1e6) < 1e-12);
  assert.ok(Math.abs(s.saved - (s.baseline - actual)) < 1e-12);
});

test('cache hit costs 0 and baseline factor scales tokens', () => {
  const s = settle({ attempts: [], final: { tin: 1000, tout: 1000 }, baseline: base, factor: 1.5, correct: true, cacheHit: true });
  assert.equal(s.actual, 0);
  assert.ok(Math.abs(s.saved - 0.018) < 1e-12);
});

// A real day's 33 rows (2026-12-24): [paid, list price of the same answer, checked, cache hit, answered, gate failed].
// It used to read "saved 92.3%", which left out the 86% of spend that failed its check or was never checked.
const DAY = [[0.00003417, 0.000696, 1, 0, 1, 0], [0.0001308, 0.003372, 1, 0, 1, 0], [0.00004685, 0.00107, 1, 0, 1, 0], [0.0001792, 0.000448, 1, 0, 1, 0],
  [0.00715636, 0.015204, 0, 0, 1, 1], [0.0016555, 0.015202, 0, 0, 1, 1], [0.00070771, 0.00965, 1, 0, 1, 0], [0.001655, 0.0152, 0, 0, 1, 1], [0.00111916, 0.015196, 0, 0, 1, 1],
  [0.00002177, 0.000406, 1, 0, 1, 0], [0.00002321, 0.000446, 1, 0, 1, 0], [0.0001704, 0.000302, 1, 0, 1, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0.00006975, 0.000662, 1, 0, 1, 0],
  [0.00007989, 0.00177, 1, 0, 1, 0], [0.00004697, 0.001106, 1, 0, 1, 0], [0.00002753, 0.000566, 1, 0, 1, 0], [0.00004312, 0.00098, 1, 0, 1, 0], [0, 0.00098, 1, 1, 1, 0], [0, 0.00098, 1, 1, 1, 0],
  [0.00002501, 0.000496, 1, 0, 1, 0], [0.00017472, 0.000302, 1, 0, 1, 0], [0.00002537, 0.000506, 1, 0, 1, 0], [0.0000192, 0.000048, 1, 0, 1, 0], [0, 0, 0, 0, 0, 0], [0.0000744, 0.000186, 1, 0, 1, 0],
  [0.0000192, 0.000048, 1, 0, 1, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0.00003937, 0.000884, 0, 0, 1, 0]];
test('the measured day shows its unchecked 86% of spend next to what was paid and the list price, and no saving percentage', () => {
  for (const [actual_usd, baseline_usd, verified, cache_hit, answered, gate_failed] of DAY)
    record({ team: 't', key_id: 'k', tags: '{"task":"text"}', requested_model: 'kif/auto', baseline_model: 'claude-sonnet-5-5', tier_path: '[]', served_model: answered ? 'gpt-oss-20b' : null, gates: '{}',
      tokens_in: 1, tokens_out: 1, actual_usd, baseline_usd, saved_usd: verified ? baseline_usd - actual_usd : 0, cache_hit, form_ok: verified, correct_checked: verified, escalations: 0, gate_failed, latency_ms: 1, upstream_ms: 1, features: '{}', route_reason: 'x' });
  const t = stats().totals;
  assert.deepEqual([t.requests, t.unverified_requests, t.unverified_spend_pct, Math.round(t.unverified_spend_pct), t.baseline_models], [33, 12, 85.8, 86, ['claude-sonnet-5-5']]);
  assert.ok(Math.abs(t.actual_usd - 0.01354466) < 1e-9 && Math.abs(t.baseline_usd - 0.086706) < 1e-9);
  const d = report(process.env.KIF_DB);
  for (const text of [render(d), render(d, { oneline: true })]) {
    assert.match(text, /paid \$0\.013545/);
    assert.match(text, /claude-sonnet-5-5 list price \$0\.086706/);
    assert.match(text, /not checked for correctness 12 of 33, 85\.8%/);
    assert.match(text, /quality not compared/);
    assert.doesNotMatch(text, /92\.3|saved \d/);
  }
});

// ---- item 60: the calls of one conversation share a session id ----
test('three turns of one chat share a session, another key or another chat does not, and a sent id wins', async () => {
  const { sessionId } = await import('../src/ledger.js');
  const u = content => ({ role: 'user', content }), a = content => ({ role: 'assistant', content }), one = { team: 't', keyId: 'aaaa1111' }, two = { team: 't', keyId: 'bbbb2222' };
  const turns = [[u('hello there')], [u('hello there'), a('hi'), u('and now?')], [{ role: 'system', content: 'x' }, u('hello there'), a('hi'), u('and now?'), a('yes'), u('last')]];
  const ids = turns.map(messages => sessionId({ messages }, one));
  assert.match(ids[0], /^s_[0-9a-f]{12}$/);
  assert.equal(new Set(ids).size, 1);
  assert.notEqual(sessionId({ messages: turns[0] }, two), ids[0], 'another key');
  assert.notEqual(sessionId({ messages: [u('something else')] }, one), ids[0], 'another chat');
  const sent = sessionId({ messages: turns[0] }, { ...one, session: 'my-session' });
  assert.equal(sessionId({ messages: [u('something else')] }, { ...one, session: 'my-session' }), sent);
  assert.notEqual(sessionId({ messages: turns[0] }, { ...two, session: 'my-session' }), sent);
  assert.doesNotMatch(sent, /my-session/, 'the id is a hash: a client may put a name in it');
  const { ctxFrom } = await import('../src/server.js');
  assert.equal((await ctxFrom({ headers: { 'x-claude-code-session-id': 'cc-1' } }, one)).session, 'cc-1');
  assert.equal((await ctxFrom({ headers: { 'x-claude-code-session-id': 'cc-1', 'x-kif-session': 'mine' } }, one)).session, 'mine');
});

// ---- item P2: a well-formed answer is not a correct one ----
test('a well-formed wrong answer adds nothing to the proven saving; one that was checked correct does', async () => {
  const before = stats(), row = { team: 't', key_id: 'k', tags: '{}', requested_model: 'kif/auto', baseline_model: 'claude-sonnet-5-5', tier_path: '[]', served_model: 'gpt-oss-20b', gates: '{}',
    tokens_in: 1, tokens_out: 1, actual_usd: 0.001, baseline_usd: 0.01, saved_usd: 0, cache_hit: 0, escalations: 0, gate_failed: 0, latency_ms: 1, upstream_ms: 1, features: '{}', route_reason: 'x' };
  const { runGate } = await import('../src/gates.js'), { features } = await import('../src/router.js');
  const add = async (q, a) => { const body = { messages: [{ role: 'user', content: q }] }, g = await runGate(body, { choices: [{ message: { content: a }, finish_reason: 'stop' }] }, features(body));
    record({ ...row, form_ok: +g.ok, correct_checked: +!!g.correct }); return stats(); };
  const wrong = await add('Who wrote Faust?', 'Faust was written by Friedrich Schiller.');
  assert.deepEqual([wrong.recent[0].form_ok, wrong.recent[0].correct_checked, wrong.recent[0].saved_usd], [1, 0, 0]);
  assert.equal(wrong.totals.saved_usd, before.totals.saved_usd);
  assert.equal(wrong.totals.unverified_requests, before.totals.unverified_requests + 1);
  assert.ok(Math.abs((await add('What is 17*23?', '391')).totals.saved_usd - before.totals.saved_usd - 0.009) < 1e-9);
});

test('a ledger from before the two levels: its "verified" rows become form checked only, and claim no saving', async () => {
  const { DatabaseSync } = await import('node:sqlite'), { execFileSync } = await import('node:child_process'), file = join(dir, 'old.db'), old = new DatabaseSync(file);
  old.exec("create table requests (id integer primary key, ts integer not null, team text, key_id text, tags text not null default '{}', actual_usd real, baseline_usd real, cache_hit integer, verified integer, escalations integer, gate_failed integer, served_model text, route_reason text, baseline_model text)");
  old.exec("insert into requests (ts, actual_usd, baseline_usd, cache_hit, verified, escalations, gate_failed) values (1, 0.1, 1, 0, 1, 0, 0)"); old.close();
  assert.throws(() => report(file), /start the gateway once/);
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', "import(process.argv[1])", new URL('../src/db.js', import.meta.url).href], { env: { ...process.env, KIF_DB: file } });
  const d = report(file);
  assert.deepEqual([d.requests, d.failed, d.unchecked, d.saved_usd], [1, 0, 1, 0]);
});
