import { MODEL_PREFIX as P } from '../src/brand.js';
import { base, bodies, chat, close, lastRow, KEY } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';

test.after(close);
const ask = content => ({ messages: [{ role: 'user', content }] });

test('a pinned request reports routing_mode pinned and the pinned model in served_by', async () => {
  const r = await chat({ model: 'kif/gpt-oss-120b', ...ask('hello pinned') });
  const { kif, usage } = await r.json();
  assert.equal(kif.requested_model, P + 'gpt-oss-120b', 'the old kif/ id is accepted and reported in the canonical form');
  assert.equal(kif.routing_mode, 'pinned');
  assert.deepEqual(kif.served_by, { model: 'gpt-oss-120b', lane: 'fake', region: 'eu-test-1' });
  assert.equal(kif.rule, 'override:model->gpt-oss-120b');
  assert.deepEqual(kif.fallback, { used: false });
  assert.equal(usage.cost, kif.cost_usd);
  assert.equal(r.headers.get('x-kif-routing-mode'), 'pinned');
  assert.equal(r.headers.get('x-kif-lane'), 'fake');
});

test('an auto request reports the rule that chose it, the same string the ledger stores', async () => {
  const r = await chat(ask('hello auto'));
  const { kif } = await r.json();
  assert.equal(kif.routing_mode, 'auto');
  assert.match(kif.rule, /^policy:default->auto \(task=text, inferred\)/);
  assert.equal(kif.rule, lastRow().route_reason);
  assert.equal(r.headers.get('x-kif-rule'), kif.rule);
  assert.equal(kif.baseline_model_id, 'claude-sonnet-5-5');
  assert.ok(kif.baseline_usd > kif.cost_usd && kif.saved_usd === 0, 'the list price is reported; a saving needs an answer checked correct');
});

test('correlation_id appears in the response and in the same ledger row', async () => {
  const r = await chat(ask('hello trace'));
  const { kif } = await r.json();
  assert.match(kif.correlation_id, /^[0-9a-f-]{36}$/);
  assert.equal(r.headers.get('x-correlation-id'), kif.correlation_id);
  assert.equal(r.headers.get('x-request-id'), kif.correlation_id);
  assert.equal(lastRow().correlation_id, kif.correlation_id);
  const mine = await chat(ask('hello mine'), { 'x-correlation-id': 'ticket-77.run-1' });
  assert.equal((await mine.json()).kif.correlation_id, 'ticket-77.run-1');
});

test('a miss says cache.hit false; a hit says cache.hit true and costs 0', async () => {
  const h = { 'x-kif-data-version': 'kb-1' };
  const miss = await (await chat(ask('What is the refund window for annual plans?'), h)).json();
  assert.deepEqual(miss.kif.cache, { hit: false });
  const n = bodies.length;
  const r = await chat(ask('What is the refund window for annual plans?'), h);
  const hit = await r.json();
  assert.equal(bodies.length, n, 'no upstream call');
  assert.deepEqual(hit.kif.cache, { hit: true, kind: 'exact', score: 1 });
  assert.equal(hit.kif.cost_usd, 0);
  assert.equal(hit.usage.cost, 0);
  assert.equal(hit.kif.served_by.lane, 'cache');
  assert.equal(r.headers.get('x-kif-cache'), 'hit');
});

test('cost_by_tag is read from the ledger and matches the dashboard field', async () => {
  await chat(ask('first tagged'), { 'x-kif-tags': 'pr=431,ticket=KIF-12' });
  const r = await chat(ask('second tagged'), { 'x-kif-tags': 'pr=431' });
  const { kif } = await r.json();
  assert.equal(kif.cost_by_tag['pr=431'].requests, 2);
  assert.equal(kif.cost_by_tag['ticket=KIF-12'], undefined, 'only the tags on this request');
  assert.ok(kif.cost_by_tag['task=text'].requests >= 2);
  const s = await (await fetch(base + '/api/stats', { headers: { 'x-admin-key': 'admin-secret' } })).json();
  const { tag, ...dash } = s.by_tag.find(x => x.tag === 'pr=431');
  assert.deepEqual(dash, kif.cost_by_tag['pr=431']);
  assert.deepEqual(JSON.parse(r.headers.get('x-kif-cost-by-tag')), kif.cost_by_tag);
});

test('reasoning_effort: reported, mapped to the nearest level, sent only to models that take it', async () => {
  const r = await (await chat({ model: 'kif/gpt-oss-120b', reasoning_effort: 'xhigh', ...ask('think hard') })).json();
  assert.equal(r.kif.reasoning_effort, 'high');
  assert.equal(bodies.at(-1).reasoning_effort, 'high');
  await chat({ model: 'kif/qwen3.8-27b', reasoning_effort: 'low', ...ask('think a bit') });
  assert.equal(bodies.at(-1).reasoning_effort, undefined);
  const bad = await chat({ reasoning_effort: 'extreme', ...ask('x') });
  assert.equal(bad.status, 400);
  assert.deepEqual((await bad.json()).error, { message: 'reasoning_effort must be one of minimal, low, medium, high, xhigh, max',
    type: 'invalid_request_error', code: 'invalid_request', param: 'reasoning_effort' });
});

test('Idempotency-Key replays within 24 h without a second model call or charge', async () => {
  const h = { 'idempotency-key': 'job-42' };
  const a = await (await chat(ask('idempotent please'), h)).json();
  const n = bodies.length, rows = lastRow().id;
  const r = await chat(ask('idempotent please'), h);
  assert.equal(r.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(await r.json(), a);
  assert.equal(bodies.length, n);
  assert.equal(lastRow().id, rows, 'no second ledger row');
  const other = await chat(ask('a different body'), h);
  assert.equal(other.status, 422);
  assert.equal((await other.json()).error.code, 'invalid_request');
});

test('model list and per-model detail come from models.json', async () => {
  const auth = { authorization: 'Bearer ' + KEY };
  const list = await (await fetch(base + '/v1/models', { headers: auth })).json();
  assert.ok(list.data.some(m => m.id === P + 'auto' && m.kif.router));
  assert.ok(list.data.every(m => m.id.startsWith(P)), 'the list shows only the canonical form');
  const m = await (await fetch(base + '/v1/models/kif/qwen3.8-27b', { headers: auth })).json();
  assert.equal(m.id, P + 'qwen3.8-27b', 'the old kif/ id still resolves');
  assert.equal((await (await fetch(base + '/v1/models/' + P + 'qwen3.8-27b', { headers: auth })).json()).id, P + 'qwen3.8-27b');
  assert.deepEqual(m.kif.price_usd_per_mtok, { input: 0.8, output: 4 });
  const ep = await (await fetch(base + '/v1/models/qwen3.8-27b/endpoints', { headers: auth })).json();
  assert.deepEqual(ep.data, [{ lane: 'fake', upstream_model: 'qwen3.8-27b' }]);
  assert.equal((await fetch(base + '/v1/models/kif/nope', { headers: auth })).status, 404);
});

// ---- item 116: what is stored, and for how long ----
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fakeUpstream, startGateway } from './spawn.js';

test('after expiry an answer is nowhere in the file, a question never is, and a no-store key leaves neither', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kif-text-')), up = await fakeUpstream(b => /WANT_(\w+)/.exec(JSON.stringify(b.messages))[1].toLowerCase() + ' is the answer');
  const env = { KIF_DB: join(dir, 'l.db'), KIF_ADMIN_KEY: 'adm', FAKE_UPSTREAM_URL: up.url }, start = () => startGateway({ env, log: join(dir, 'log') });
  const holds = word => readdirSync(dir).filter(f => readFileSync(join(dir, f)).includes(word));
  let gw = await start();
  const post = (path, headers, body, method = 'POST') => fetch(gw.url + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const key = async extra => (await (await post('/api/keys', { 'x-admin-key': 'adm' }, { team: 't', ...extra })).json()).key;
  const ask = (k, word, headers) => post('/v1/chat/completions', { authorization: 'Bearer ' + k, 'x-kif-data-version': 'v1', ...headers }, { model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: `QUESTIONWORD please WANT_${word}` }] });
  try {
    const kept = await key(), none = await key({ no_store: true });
    for (let i = 0; i < 2; i++) assert.equal((await ask(kept, 'KEEPWORD')).headers.get('x-kif-cache'), i ? 'hit' : 'miss');
    assert.equal((await ask(kept, 'REPLAYWORD', { 'idempotency-key': 'job-1', 'x-kif-data-version': '' })).status, 200);
    for (let i = 0; i < 2; i++) assert.equal((await ask(none, 'NEVERWORD')).headers.get('x-kif-cache'), 'miss');
    assert.equal((await ask(none, 'NEVERWORD', { 'idempotency-key': 'job-2' })).status, 400);
    assert.equal((await post('/api/chats/chat-1', { authorization: 'Bearer ' + none }, { messages: [{ role: 'user', content: 'neverword' }] }, 'PUT')).status, 403);
    assert.equal((await post('/api/chat/files', { authorization: 'Bearer ' + none }, { chat: 'chat-1', name: 'a.txt', data: Buffer.from('neverword').toString('base64') })).status, 403);
    assert.equal((await post('/api/keys', { 'x-admin-key': 'adm' }, { team: 't', no_store: 'yes' })).status, 400);
    await gw.stop('SIGTERM');
    assert.deepEqual([holds('keepword'), holds('replayword')], [['l.db'], ['l.db']], 'the check can see a stored answer');
    assert.deepEqual([holds('QUESTIONWORD'), holds('KEEPWORD'), holds('neverword'), holds('NEVERWORD')], [[], [], [], []]);
    const db = new DatabaseSync(env.KIF_DB);
    assert.match(db.prepare('select team from answers').get().team, /^t_/);
    db.exec('update answers set created = created - 8*86400000; update idempotency set created = created - 2*86400000');
    db.close();
    gw = await start(); // the sweep at start
    await gw.stop('SIGTERM');
    assert.deepEqual([holds('keepword'), holds('replayword')], [[], []]);
  } finally { gw.child.kill('SIGKILL'); up.close(); rmSync(dir, { recursive: true, force: true }); }
});
