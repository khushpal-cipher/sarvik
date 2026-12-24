// After the rename the API answers to both names: new keys, headers and fields use the product slug, and the kif
// names from before keep working for every existing key and client.
import { SLUG, KEY_PREFIX, HEADER_PREFIX } from '../src/brand.js';
import { base, bodies, chat, close, lastRow, addKey, KEY, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
test.after(close);
const ask = content => ({ messages: [{ role: 'user', content }] });

test('an old kif_ key and a new-prefix key both authenticate', async () => {
  assert.ok(KEY.startsWith('kif_'));
  assert.equal((await chat(ask('old key'))).status, 200);
  assert.equal((await chat(ask('new key'), {}, addKey(KEY_PREFIX + 'newkey'))).status, 200);
});

test('every response carries the metadata under both names, in the body and in the headers', async () => {
  const r = await chat(ask('both names please'));
  const j = await r.json();
  assert.ok(j.kif && j[SLUG], 'body has kif and the new field');
  assert.deepEqual(j[SLUG], j.kif);
  for (const h of ['cost-usd', 'model', 'rule', 'cache'])
    assert.equal(r.headers.get(HEADER_PREFIX + h), r.headers.get('x-kif-' + h), h);
  assert.ok(r.headers.get(HEADER_PREFIX + 'cost-usd') !== null);
});

test('request headers work under either name, and the new name wins when both are sent', async () => {
  await chat(ask('tagged new'), { [HEADER_PREFIX + 'tags']: 'pr=11' });
  assert.equal(JSON.parse(lastRow().tags).pr, '11');
  await chat(ask('tagged old'), { 'x-kif-tags': 'pr=12' });
  assert.equal(JSON.parse(lastRow().tags).pr, '12');
  await chat(ask('tagged both'), { 'x-kif-tags': 'pr=13', [HEADER_PREFIX + 'tags']: 'pr=14' });
  assert.equal(JSON.parse(lastRow().tags).pr, '14');
});

test('the streamed (buffered) final chunk carries both names too', async () => {
  const text = await (await chat({ ...ask('stream both'), stream: true })).text();
  const last = text.split('\n').filter(l => l.startsWith('data: {')).map(l => JSON.parse(l.slice(6))).at(-1);
  assert.ok(last.kif && last[SLUG]);
  assert.equal(last[SLUG].stream, last.kif.stream);
});

test('<slug>_sources withdraws a stale earlier answer like kif_sources, and neither goes upstream', async () => {
  const { withdrawStale } = await import('../src/ingest.js');
  const id = db.prepare(`insert into documents (source, ext_id, version, hash, title, content, ingested, superseded)
    values ('alias', 'a', 'v1', 'h', 'Old doc', null, 0, 1)`).run().lastInsertRowid;
  for (const k of [SLUG + '_sources', 'kif_sources']) {
    const { body, withdrawn } = withdrawStale({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'old answer', [k]: [id] }, { role: 'user', content: 'again' }] });
    assert.equal(withdrawn.length, 1, k);
    assert.ok(body.messages.every(m => !(k in m)), `${k} is stripped`);
    assert.match(body.messages[1].content, /Earlier answer withdrawn/);
  }
});

test('the model list is unchanged in shape: the field rename touches only kif keys', async () => {
  const j = await (await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + KEY } })).json();
  assert.ok(j.data.every(m => m.kif && m[SLUG]));
  assert.equal(j.object, 'list');
});

// ---- item 6: the Anthropic model list ----
const models = (path = '', headers = {}) => fetch(base + '/v1/models' + path, { headers: { authorization: 'Bearer ' + KEY, ...headers } });
const ANT = { 'anthropic-version': '2023-06-01' };

test('with anthropic-version the model list and one model come back in the Anthropic shape; without it nothing changes', async () => {
  const plain = await (await models()).json(), j = await (await models('', ANT)).json();
  assert.deepEqual(Object.keys(j).sort(), ['data', 'first_id', 'has_more', 'last_id']);
  assert.deepEqual(j.data.map(m => m.id), plain.data.map(m => m.id));
  for (const m of j.data) {
    assert.deepEqual(Object.keys(m).sort(), ['created_at', 'display_name', 'id', 'type']);
    assert.equal(m.type, 'model');
    assert.ok(!Number.isNaN(Date.parse(m.created_at)));
  }
  assert.deepEqual([j.has_more, j.first_id, j.last_id], [false, j.data[0].id, j.data.at(-1).id]);
  assert.deepEqual(await (await models('/' + j.last_id, ANT)).json(), j.data.at(-1));
  assert.equal(plain.object, 'list');
  assert.ok(plain.data.every(m => m.object === 'model' && m.owned_by === SLUG));
  const no = await models('/nope', ANT);
  assert.equal(no.status, 404);
  assert.equal((await no.json()).error.type, 'not_found_error');
});

// ---- item 15: unknown model names ----
test('an unknown model name is a 404 with no upstream call; a Claude name is answered and says it was substituted', async () => {
  const n = bodies.length;
  for (const model of ['grok-4.7', 'kif/not-a-model', 'gpt-4o']) {
    const r = await chat({ model, ...ask('hi') }), { error } = await r.json();
    assert.deepEqual([r.status, error.code, error.param, error.type], [404, 'model_not_found', 'model', 'invalid_request_error'], model);
    assert.match(error.message, /\/v1\/models/);
  }
  const hd = await chat(ask('hi'), { 'x-kif-model': 'nope' });
  assert.equal(hd.status, 404, 'the header override too');
  assert.equal((await chat({ model: 7, ...ask('hi') })).status, 400, 'a name that is not text');
  assert.equal(bodies.length, n, 'nothing reached a provider');
  const c = await chat({ model: 'claude-opus-5-5', ...ask('hi') }), j = await c.json();
  assert.equal(c.status, 200);
  assert.match(c.headers.get('x-kif-warning'), /claude-opus-5-5/);
  assert.deepEqual(j.kif.model_substituted, { from: 'claude-opus-5-5', to: j.kif.served_by.model });
  assert.equal((await (await chat({ model: 'gpt-oss-120b', ...ask('hi') })).json()).kif.served_by.model, 'gpt-oss-120b', 'an id without its prefix is that model');
});

test('KIF_UNKNOWN_MODEL=auto answers an unknown name as before, and still says so', async () => {
  process.env.KIF_UNKNOWN_MODEL = 'auto';
  try {
    const r = await chat({ model: 'grok-4.7', ...ask('hi') });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('x-kif-warning'), /grok-4\.7/);
  } finally { delete process.env.KIF_UNKNOWN_MODEL; }
});

// ---- item 18: limits per lane ----
test('every model says its context and output limit; the smallest live lane wins', async () => {
  const { limitsOf, config, available } = await import('../src/upstream.js');
  const j = await (await models()).json();
  for (const m of j.data.slice(1)) for (const k of ['context', 'max_output']) assert.ok(Number.isInteger(m.kif.limits[k]) && m.kif.limits[k] > 0, `${m.id} ${k}`);
  for (const m of config().models) for (const lane of Object.keys(m.upstream)) assert.ok(m.lanes[lane].context > 0 && m.lanes[lane].max_output > 0, `${m.id} on ${lane}`);
  const saved = process.env.FAKE_UPSTREAM_URL, of = env => limitsOf(available({ KIF_KEYLESS: '0', ...env }, null).find(m => m.id === 'gpt-oss-20b'));
  assert.deepEqual(of({ GROQ_API_KEY: 'k' }), { context: 131072, max_output: 65536 });
  assert.equal(of({ GROQ_API_KEY: 'k', CLOUDFLARE_API_TOKEN: 'k', CLOUDFLARE_AI_BASE_URL: 'http://cf' }).context, 128000);
  assert.equal(process.env.FAKE_UPSTREAM_URL, saved);
});
