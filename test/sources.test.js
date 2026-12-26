// The source interface (src/sources.js): a source that implements only the interface, held in memory here, syncs with
// the shared version and supersede rules, is retrieved by meaning, answers a gateway request, and checks permission.
import { bodies, close, chat } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { HEADER_PREFIX, MODEL_PREFIX } from '../src/brand.js';
const { source, sync } = await import('../src/sources.js');
const { history, claim } = await import('../src/ingest.js');
const { uploads, uploadPrefix } = await import('../src/uploads.js');
const gdocs = (await import('../src/connectors/gdocs.js')).default;
const gsheets = (await import('../src/connectors/gsheets.js')).default;
const s3 = (await import('../src/connectors/s3.js')).default;
test.after(close);

// A wiki that lives in a Map: { id -> { title, text, rev } }. Only connect, list and fetch: every other method is the default.
const wiki = new Map(), fetched = [];
const memo = {
  type: 'memo',
  connect(cfg, { env }) { if (!env.MEMO_TOKEN) throw new Error('no MEMO_TOKEN'); return { pages: cfg.pages }; },
  list: ({ pages }) => [...pages.entries()].map(([id, p]) => ({ ext_id: id, version: p.rev })),
  fetch: ({ pages }, item) => { fetched.push(item.ext_id); const p = pages.get(item.ext_id); return { ext_id: item.ext_id, title: p.title, content: p.text, version: p.rev }; },
};
const CFG = { name: 'team-wiki', pages: wiki, access: { teams: ['web'] } }, ENV = { env: { MEMO_TOKEN: 't' } };
wiki.set('returns', { title: 'Returns', text: 'Unused items can be returned within 14 days of delivery.', rev: 'r1' });
wiki.set('shipping', { title: 'Shipping', text: 'Standard shipping to Harbourtown takes 3 working days.', rev: 's1' });

test('the four existing sources implement the interface', () => {
  for (const a of [gdocs, gsheets, s3, uploads]) {
    const s = source(a);
    for (const m of ['connect', 'list', 'fetch', 'version', 'retrieve', 'allowed']) assert.equal(typeof s[m], 'function', `${a.type}.${m}`);
  }
  assert.deepEqual([gdocs.type, gsheets.type, s3.type, uploads.type], ['gdocs', 'gsheets', 's3', 'upload']);
});

test('connect refuses before anything is listed', async () => {
  await assert.rejects(sync(memo, CFG, { env: {} }), /no MEMO_TOKEN/);
  assert.equal(history('team-wiki', 'returns').length, 0);
});

test('first sync: every listed item is fetched and ingested, and the adapter\'s default retrieve finds it by meaning', async () => {
  assert.deepEqual(await sync(memo, CFG, ENV), { added: 2, updated: 0, unchanged: 0, removed: 0 });
  assert.deepEqual(fetched.splice(0), ['returns', 'shipping']);
  const hits = source(memo).retrieve('team-wiki', 'How many days do I have to return unused items?');
  assert.equal(hits[0].ext_id, 'returns');
  assert.ok(hits.every(h => h.source === 'team-wiki'));
});

test('the cheap version: an unchanged item is kept without a fetch; a new version replaces the old one', async () => {
  assert.deepEqual(await sync(memo, CFG, ENV), { added: 0, updated: 0, unchanged: 2, removed: 0 });
  assert.deepEqual(fetched.splice(0), []);
  wiki.set('returns', { title: 'Returns', text: 'Unused items can be returned within 30 days of delivery.', rev: 'r2' });
  assert.deepEqual(await sync(memo, CFG, ENV), { added: 0, updated: 1, unchanged: 1, removed: 0 });
  assert.deepEqual(fetched.splice(0), ['returns']);
  assert.deepEqual(history('team-wiki', 'returns').map(v => [v.version, v.superseded_reason, v.has_text]),
    [['r1', 'replaced by a newer version', 0], ['r2', null, 1]]);
  const text = source(memo).retrieve('team-wiki', 'How many days do I have to return unused items?').map(h => h.content).join('\n');
  assert.match(text, /30 days/);
  assert.doesNotMatch(text, /14 days/);
});

test('end to end: a gateway request naming the source answers from its current version', async () => {
  const r = await chat({ model: MODEL_PREFIX + 'auto', messages: [{ role: 'user', content: 'How many days do I have to return unused items?' }] },
    { [HEADER_PREFIX + 'sources']: 'team-wiki' });
  assert.equal(r.status, 200);
  const used = JSON.parse(r.headers.get(HEADER_PREFIX + 'sources-used'));
  // without the downloaded model the word match also lets the weaker page through, after the right one
  assert.deepEqual([used[0].source, used[0].id, used[0].version], ['team-wiki', 'returns', 'r2']);
  assert.equal(used.filter(u => u.id === 'returns').length, 1, 'never the old version next to it');
  assert.match(bodies.at(-1).messages[0].content, /within 30 days/);
});

test('an item gone from the listing is superseded and never retrieved', async () => {
  wiki.delete('shipping');
  assert.deepEqual(await sync(memo, CFG, ENV), { added: 0, updated: 0, unchanged: 1, removed: 1 });
  assert.equal(history('team-wiki', 'shipping').at(-1).superseded_reason, 'removed at source');
  assert.ok(!source(memo).retrieve('team-wiki', 'How long does shipping to Harbourtown take?').some(h => h.ext_id === 'shipping'));
});

test('permission: the default reads the access list and denies without one; an adapter can decide per person; uploads allow only their own team', () => {
  assert.equal(source(memo).allowed('team-wiki', { team: 'web', person: 'alice' }), true);
  assert.equal(source(memo).allowed('team-wiki', { team: 'other', person: 'alice' }), false);
  claim('no-list-wiki', 'memo', null);
  assert.equal(source(memo).allowed('no-list-wiki', { team: 'web', person: 'alice' }), false, 'no access list: closed to everyone');
  assert.equal(source(memo).allowed('never-synced', { team: 'web', person: 'alice' }), false, 'no owner: closed to everyone');
  const private_ = source({ ...memo, allowed: (name, who) => who.person === 'alice' });
  assert.equal(private_.allowed('team-wiki', { team: 'web', person: 'alice' }), true);
  assert.equal(private_.allowed('team-wiki', { team: 'web', person: 'bob' }), false);
  assert.equal(uploads.allowed(uploadPrefix('web') + 'chat-1/a.md', { team: 'web' }), true);
  assert.equal(uploads.allowed(uploadPrefix('web') + 'chat-1/a.md', { team: 'other' }), false);
});
