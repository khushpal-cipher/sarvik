// Per-person permission on retrieved documents: at request time the gateway resolves which source owns each named
// source and asks it whether this person may read it. Docs and Sheets are synced through their real adapters against
// the local Google stand-in; S3 through its fixture, owned by the s3 adapter. A name with no owner is denied.
import { bodies, close, chat, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HEADER_PREFIX } from '../src/brand.js';
import { ENV, doc, sheet, close as closeGoogle } from './google-standin.js';
const { syncSource } = await import('../src/sync.js');
const { ingest, load, claim } = await import('../src/ingest.js');
const { personId } = await import('../src/ledger.js');
const { ownerOf, readable } = await import('../src/sources.js');
test.after(() => { close(); closeGoogle(); });

// keys: alice and bob in acme, a team key of acme with no person, and a key of another team
const key = (team, person) => {
  const k = 'kif_perm_' + crypto.randomBytes(8).toString('hex'), pid = person && personId(team, person);
  if (pid) db.prepare('insert or ignore into people (id, team, person, monthly_cap_usd, created) values (?,?,?,null,?)').run(pid, team, person, Date.now());
  db.prepare('insert into keys (hash, team, created, person_id) values (?,?,?,?)').run(crypto.createHash('sha256').update(k).digest('hex'), team, Date.now(), pid ?? null);
  return k;
};
const ALICE = key('acme', 'alice'), BOB = key('acme', 'bob'), ACME = key('acme'), OTHER = key('globex');

// what a request naming `sources` got back, and what reached the model
const ask = async (k, sources, q) => {
  const r = await chat({ messages: [{ role: 'user', content: q }] }, { [HEADER_PREFIX + 'sources']: sources }, k);
  assert.equal(r.status, 200);
  return { used: JSON.parse(r.headers.get(HEADER_PREFIX + 'sources-used') || '[]').map(u => u.source), sent: bodies.at(-1).messages.map(m => m.content).join('\n') };
};

const RETURNS = 'How many days do I have to return unused items?';
doc('doc-returns', 'Returns policy', 'rev-1', 'Example Outfitters accepts returns of unused items within 14 days of delivery.');
sheet('sheet-hours', 'Store hours', [['Store', 'Weekday hours'], ['Harbourtown', '9:00 to 18:00']]);
await syncSource({ name: 'policy-docs', type: 'gdocs', documents: ['doc-returns'], access: { people: [{ team: 'acme', person: 'alice' }] } }, { env: ENV });
await syncSource({ name: 'store-hours', type: 'gsheets', spreadsheets: [{ id: 'sheet-hours', range: 'Hours' }], access: { teams: ['acme'] } }, { env: ENV });
const S3_FX = fileURLToPath(new URL('./fixtures/ingest/s3.json', import.meta.url));
ingest('kb-bucket', load({ name: 'kb-bucket', type: 's3', fixture: S3_FX, access: { people: [{ team: 'acme', person: 'bob' }] } }));

test('each source name resolves to the adapter that owns it', async () => {
  assert.deepEqual(await Promise.all(['policy-docs', 'store-hours', 'kb-bucket'].map(async n => (await ownerOf(n)).type)), ['gdocs', 'gsheets', 's3']);
  assert.equal(await ownerOf('no-such-source'), null);
});

test('Google Docs: a person on the access list retrieves the document; anyone else gets nothing from it', async () => {
  const yes = await ask(ALICE, 'policy-docs', RETURNS);
  assert.deepEqual(yes.used, ['policy-docs']);
  assert.match(yes.sent, /within 14 days/);
  for (const k of [BOB, ACME, OTHER]) {
    const no = await ask(k, 'policy-docs', RETURNS);
    assert.deepEqual(no.used, []);
    assert.doesNotMatch(no.sent, /14 days/, 'the denied text never reaches the model');
  }
});

test('Google Sheets: every key of a listed team retrieves the rows; another team gets nothing', async () => {
  for (const k of [ALICE, BOB, ACME]) assert.deepEqual((await ask(k, 'store-hours', 'When does the Harbourtown store open on weekdays?')).used, ['store-hours']);
  const no = await ask(OTHER, 'store-hours', 'When does the Harbourtown store open on weekdays?');
  assert.deepEqual(no.used, []);
  assert.doesNotMatch(no.sent, /9:00 to 18:00/);
});

test('S3: only the listed person retrieves the object', async () => {
  const Q = 'Do gift cards expire?';
  assert.deepEqual((await ask(BOB, 'kb-bucket', Q)).used, ['kb-bucket']);
  for (const k of [ALICE, ACME, OTHER]) {
    const no = await ask(k, 'kb-bucket', Q);
    assert.deepEqual(no.used, []);
    assert.doesNotMatch(no.sent, /never expire/);
  }
});

test('"*" searches only the sources this person may read', async () => {
  const a = await ask(ALICE, '*', 'Do gift cards expire? How many days to return unused items?');
  assert.ok(!a.used.includes('kb-bucket'));
  assert.doesNotMatch(a.sent, /never expire/);
  const o = await ask(OTHER, '*', 'Do gift cards expire? How many days to return unused items?');
  assert.deepEqual(o.used.filter(s => ['policy-docs', 'store-hours', 'kb-bucket'].includes(s)), []);
});

test('deny by default: documents whose source name resolves to no owner are never retrieved', async () => {
  // ingested with no sync and no fixture load: nothing records an owner
  ingest('orphan-notes', [{ ext_id: 'n1', title: 'Gift card note', content: 'Orphan note: gift cards can be refunded in cash.' }]);
  // an owner row naming a type no adapter in this gateway handles
  claim('ghost-wiki', 'wiki-nobody-installed', null);
  ingest('ghost-wiki', [{ ext_id: 'g1', title: 'Ghost', content: 'Ghost wiki: gift cards can be refunded in cash.' }]);
  for (const name of ['orphan-notes', 'ghost-wiki']) {
    assert.equal((await ownerOf(name))?.allowed?.(name, { team: 'acme', person: 'alice' }) ?? false, false, name);
    for (const k of [ALICE, BOB, ACME, OTHER]) {
      const r = await ask(k, name, 'Can gift cards be refunded in cash?');
      assert.deepEqual(r.used, [], `${name} denied`);
      assert.doesNotMatch(r.sent, /Orphan note|Ghost wiki/);
    }
  }
  assert.deepEqual(await readable(['orphan-notes', 'ghost-wiki', 'policy-docs'], { team: 'acme', person: 'alice' }), ['policy-docs']);
});

test('a source config with a malformed access list is refused before anything is fetched', async () => {
  await assert.rejects(syncSource({ name: 'bad', type: 'gdocs', documents: ['doc-returns'], access: { people: ['alice'] } }, { env: ENV }), /"access" must be/);
  assert.equal(await ownerOf('bad'), null);
});

test('removing a person from the access list takes effect on the next sync', async () => {
  await syncSource({ name: 'policy-docs', type: 'gdocs', documents: ['doc-returns'], access: { people: [{ team: 'acme', person: 'bob' }] } }, { env: ENV });
  assert.deepEqual((await ask(ALICE, 'policy-docs', RETURNS)).used, []);
  assert.deepEqual((await ask(BOB, 'policy-docs', RETURNS)).used, ['policy-docs']);
});

test('no access list: a synced source is closed to everyone until a list is set', async () => {
  await syncSource({ name: 'unlisted-docs', type: 'gdocs', documents: ['doc-returns'] }, { env: ENV });
  assert.equal((await ownerOf('unlisted-docs')).type, 'gdocs', 'the owner is known');
  for (const k of [ALICE, BOB, ACME, OTHER]) {
    const r = await ask(k, 'unlisted-docs', RETURNS);
    assert.deepEqual(r.used, []);
    assert.doesNotMatch(r.sent, /Example Outfitters accepts returns/);
  }
  await syncSource({ name: 'unlisted-docs', type: 'gdocs', documents: ['doc-returns'], access: { teams: ['acme'] } }, { env: ENV });
  assert.deepEqual((await ask(ACME, 'unlisted-docs', RETURNS)).used, ['unlisted-docs']);
});
