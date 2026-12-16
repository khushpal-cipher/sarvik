// After the rename the API answers to both names: new keys, headers and fields use the product slug, and the kif
// names from before keep working for every existing key and client.
import { SLUG, KEY_PREFIX, HEADER_PREFIX } from '../src/brand.js';
import { base, chat, close, lastRow, addKey, KEY, db } from './helpers.js';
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
