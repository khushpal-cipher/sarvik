process.env.KIF_DB = ':memory:';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
process.env.KIF_EMBED_URL = 'off';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const FX = f => fileURLToPath(new URL('./fixtures/ingest/' + f, import.meta.url));
// Stand-in upstream that can only answer from what it is sent: it repeats the first document line of the
// system message, so the reply shows exactly which version reached the model. With no documents it repeats
// its own last reply from the history, the way a real model leans on what it said before.
const seen = [];
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => {
    const b = JSON.parse(raw), sys = b.messages.find(m => m.role === 'system')?.content ?? '';
    seen.push(raw);
    const prev = b.messages.findLast(m => m.role === 'assistant')?.content;
    const line = /\[1\][^\n]*\n([^\n]+)/.exec(sys)?.[1] ?? (prev ? 'Earlier I said: ' + prev : 'No documents were given.');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'From the documents: ' + line }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { ingest, load, retrieve, history, withSources, NORMALISE } = await import('../src/ingest.js');
const { callMax } = await import('../src/pipeline.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.close(); upstream.close(); });
const KEY = 'kif_ingest_test';
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update(KEY).digest('hex'), 'docs', Date.now());

// every fixture source is readable by this test's team: a source with no access list is closed to everyone
const sync = which => { for (const s of JSON.parse(readFileSync(FX(`sources-${which}.json`), 'utf8'))) ingest(s.name, load({ ...s, fixture: FX(s.fixture), access: { teams: ['docs'] } })); };
const ask = (q, headers = {}) => fetch(base + '/v1/chat/completions', { method: 'POST',
  headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', 'x-kif-sources': '*', 'x-kif-data-version': 'chat', ...headers },
  body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: Array.isArray(q) ? q : [{ role: 'user', content: q }] }) });
const Q = 'How many days do I have to get a refund?';

test("each source's native shape becomes documents with an id, a version and text", () => {
  const one = (type, f) => NORMALISE[type](JSON.parse(readFileSync(FX(f), 'utf8')));
  assert.deepEqual(one('postgres', 'postgres-v1.json').map(d => [d.ext_id, d.version]), [[101, '2026-11-02T09:00:00Z'], [102, '2026-11-02T09:00:00Z']]);
  assert.deepEqual(one('mongo', 'mongo.json').map(d => [d.ext_id, d.version]), [['6750a1f0c2a4b1d2e3f40001', '2026-10-20T12:00:00Z']]);
  const doc = one('gdocs', 'gdocs.json')[0];
  assert.equal(doc.version, 'ALm37BVexamplerev1');
  assert.equal(doc.content, 'Print the prepaid label from your order page. Drop the parcel at any post office.\n');
  assert.deepEqual(one('gsheets', 'gsheets.json').map(d => d.content), ['Store: Harbour Street\nWeekdays: 9:00 to 18:00\nWeekends: 10:00 to 16:00', 'Store: Hill Road\nWeekdays: 8:00 to 20:00\nWeekends: closed']);
  assert.deepEqual(one('s3', 's3.json').map(d => [d.ext_id, d.version]), [['example-outfitters-kb/faq/gift-cards.md', '9b2cf535f27731c974343645a3985328']]);
});

test('a real connector refuses and names the package it needs', () => {
  assert.throws(() => load({ name: 'live', type: 'postgres' }), /needs the "pg" package/);
  assert.throws(() => load({ name: 'live', type: 's3' }), /has a real connector: sync it with syncSource\(\)/);
});

test('before the update, the answer comes from version 1, and a repeat is served from cache', async () => {
  sync('v1');
  const r = await ask(Q);
  assert.equal(r.status, 200);
  assert.match((await r.json()).choices[0].message.content, /within 14 days/);
  assert.equal(JSON.parse(r.headers.get('x-kif-sources-used'))[0].version, '2026-11-02T09:00:00Z');
  const again = await ask(Q);
  assert.equal(again.headers.get('x-kif-cache'), 'hit', 'the cache is on, so the next test is a real test of staleness');
  assert.match((await again.json()).choices[0].message.content, /within 14 days/);
});

test('after the update, the same question gets the new answer: no stale version from the store, the cache or a replay', async () => {
  const idem = { 'idempotency-key': 'refund-question-1' };
  assert.equal((await ask(Q, idem)).status, 200);
  sync('v2');
  const r = await ask(Q), body = await r.json();
  assert.equal(r.headers.get('x-kif-cache'), 'miss', 'the old cached answer was not served');
  assert.match(body.choices[0].message.content, /within 30 days/);
  assert.doesNotMatch(body.choices[0].message.content, /14 days/);
  assert.equal(JSON.parse(r.headers.get('x-kif-sources-used'))[0].version, '2026-12-15T09:00:00Z');
  const replay = await ask(Q, idem);
  assert.equal(replay.status, 422, 'a replay under the old key is refused, not served from before the update');
  // the old text is gone from the store, and retrieval can only see the new version
  assert.equal(db.prepare("select count(*) n from documents where content like '%14 days%'").get().n, 0);
  assert.deepEqual(retrieve(Q).filter(d => d.ext_id === '101').map(d => d.version), ['2026-12-15T09:00:00Z']);
});

test('versions are kept as history: the old one is marked superseded and holds no text', () => {
  const h = history('help-centre', '101');
  assert.equal(h.length, 2);
  assert.deepEqual([h[0].version, h[0].has_text, h[0].superseded_reason], ['2026-11-02T09:00:00Z', 0, 'replaced by a newer version']);
  assert.deepEqual([h[1].version, h[1].has_text, h[1].superseded], ['2026-12-15T09:00:00Z', 1, null]);
  assert.equal(ingest('help-centre', load({ type: 'postgres', fixture: FX('postgres-v2.json') })).unchanged, 2, 'unchanged text is not a new version');
});

test('a document removed at the source is superseded and never retrieved', () => {
  const n = ingest('product-notes', []);
  assert.equal(n.removed, 1);
  assert.equal(history('product-notes', '6750a1f0c2a4b1d2e3f40001')[0].superseded_reason, 'removed at source');
  assert.equal(retrieve('tent warranty').some(d => d.source === 'product-notes'), false);
});

test('every answer records which document versions fed it, on the request log row', () => {
  const rows = db.prepare("select sources, cache_hit from requests where sources is not null order by id").all().map(r => ({ ...r, s: JSON.parse(r.sources) }));
  assert.ok(rows.length >= 4);
  assert.deepEqual(rows.map(r => r.s[0].version), ['2026-11-02T09:00:00Z', '2026-11-02T09:00:00Z', '2026-11-02T09:00:00Z', '2026-12-15T09:00:00Z']);
  assert.equal(rows[1].cache_hit, 1, 'cache hits carry their trace too');
  assert.deepEqual(Object.keys(rows[0].s[0]).sort(), ['doc', 'id', 'score', 'source', 'title', 'version']);
});

test('a request without x-kif-sources gets no documents and no trace', async () => {
  const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: Q }] }) });
  assert.match((await r.json()).choices[0].message.content, /No documents were given/);
  assert.equal(r.headers.get('x-kif-sources-used'), null);
});

test("a budget hold's maximum includes the retrieved text", () => {
  const body = { model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: Q }], max_tokens: 50 };
  const p = { in: 0.17, out: 0.36 };
  assert.ok(callMax(p, withSources(body, retrieve(Q))) > callMax(p, body));
});

test('retrieval works by meaning: questions sharing no words with a document still find it', async t => {
  const { embedder } = await import('../src/embed.js');
  if (embedder().name === 'hash512') return t.skip('embedding model not downloaded (node scripts/get-embed-model.mjs)');
  sync('v2');
  const top = q => retrieve(q)[0]?.source;
  assert.equal(top('When are you open on Saturday?'), 'store-hours');
  assert.equal(top('My tent seam split after a year'), 'product-notes');
  assert.equal(top('Can I get my money back?'), 'help-centre');
  assert.deepEqual(retrieve('Can I get my money back?').map(d => d.source), ['help-centre', 'returns-doc'], 'only close matches ride along: no gift cards, no store hours');
  assert.deepEqual(retrieve('What is the capital of Peru?'), [], 'an unrelated question gets no documents');
});

test('without the embedding model, retrieval falls back to word matching and still answers from the current version', () => {
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
    const { ingest, load, retrieve } = await import(${JSON.stringify(new URL('../src/ingest.js', import.meta.url).href)});
    const { embedder } = await import(${JSON.stringify(new URL('../src/embed.js', import.meta.url).href)});
    ingest('help-centre', load({ type: 'postgres', fixture: ${JSON.stringify(FX('postgres-v2.json'))} }));
    console.log(JSON.stringify({ name: embedder().name, hit: retrieve('How many days do I have to get a refund?')[0] }));`],
    { env: { ...process.env, KIF_DB: ':memory:', KIF_RETRIEVAL_MODEL: 'off' }, encoding: 'utf8' });
  const r = JSON.parse(out);
  assert.equal(r.name, 'hash512');
  assert.match(r.hit.content, /30 days/);
});

test('a long chat answered from version 1 does not repeat the old fact after the document changes', async () => {
  sync('v1');
  const chat = [], turn = async (q, headers) => {
    chat.push({ role: 'user', content: q });
    const r = await ask(chat, headers), j = await r.json(), src = JSON.parse(r.headers.get('x-kif-sources-used') || '[]');
    chat.push({ role: 'assistant', content: j.choices[0].message.content, ...(src.length && { kif_sources: src.map(s => s.doc) }) });
    return { r, text: j.choices[0].message.content };
  };
  assert.match((await turn('How many days do I have to get a refund?')).text, /14 days/);
  await turn('How long does standard shipping take?');
  await turn('Is there a warranty on tents?');
  sync('v2');
  const before = seen.length, { r, text } = await turn('Remind me what you told me first.');
  assert.doesNotMatch(text, /14 days/, 'the reply does not repeat the superseded fact');
  assert.doesNotMatch(seen.slice(before).join(''), /14 days/, 'the superseded fact is not sent upstream at all');
  assert.doesNotMatch(seen.slice(before).join(''), /kif_sources/, 'the trace field stays inside the gateway');
  const w = JSON.parse(r.headers.get('x-kif-withdrawn'));
  assert.deepEqual(w.map(x => [x.turn, x.replaced[0].title, x.replaced[0].version]), [[1, 'Refund policy', '2026-11-02T09:00:00Z']]);
  // replies built only on documents that did not change are left alone
  assert.ok(seen.at(-1).includes('two-year warranty'));
});

test('a client that sends no kif_sources gets its history passed through unchanged', async () => {
  const r = await ask([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'within 14 days' }, { role: 'user', content: 'again?' }]);
  assert.match((await r.json()).choices[0].message.content, /14 days/);
  assert.equal(r.headers.get('x-kif-withdrawn'), null);
});
