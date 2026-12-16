process.env.KIF_DB = ':memory:';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ENV, CLIENT, calls, doc, store, close } from './google-standin.js';
const { syncSource } = await import('../src/sync.js');
const { retrieve, history } = await import('../src/ingest.js');
test.after(close);

// Two synthetic documents of a made-up shop, served by the local Google stand-in.
const SRC = { name: 'policy-docs', type: 'gdocs', documents: ['doc-returns', 'doc-shipping'] };
const found = q => retrieve(q, { sources: 'policy-docs' }).map(d => d.content).join('\n');
doc('doc-returns', 'Returns policy', 'rev-1', 'Example Outfitters accepts returns of unused items within 14 days of delivery.');
doc('doc-shipping', 'Shipping times', 'rev-9', 'Standard shipping to Harbourtown takes 3 working days.');

test('auth: no credentials is refused before any call, naming what to create; a wrong refresh token fails at the token endpoint', async () => {
  const n = calls.length;
  await assert.rejects(syncSource(SRC, { env: {} }), /no Google credentials: an OAuth client .* documents\.readonly/);
  assert.equal(calls.length, n);
  await assert.rejects(syncSource(SRC, { env: { ...ENV, GOOGLE_REFRESH_TOKEN: 'wrong' } }), /invalid_grant|gdocs document/);
});

test('a relative GOOGLE_APPLICATION_CREDENTIALS is read from the project root, whatever the working directory', async () => {
  const { keyPath, googleAuth, SCOPES } = await import('../src/connectors/google.js');
  const root = new URL('..', import.meta.url).pathname;
  assert.equal(keyPath('secrets/key.json'), root + 'secrets/key.json');
  assert.equal(keyPath('/abs/key.json'), '/abs/key.json');
  // the key is read by the connector itself (no deprecated keyFilename): a missing file is named by its resolved path
  assert.throws(() => googleAuth({ GOOGLE_APPLICATION_CREDENTIALS: 'secrets/no-such-key.json' }, SCOPES.docs),
    e => e.message === `cannot read GOOGLE_APPLICATION_CREDENTIALS file ${root}secrets/no-such-key.json: ENOENT`);
});

test('first sync: both documents are fetched with the issued token and become retrievable', async () => {
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 2, updated: 0, unchanged: 0, removed: 0 });
  assert.ok(calls.some(c => c.path === '/token'), 'the refresh-token grant ran');
  assert.ok(calls.filter(c => c.path.startsWith('/v1/')).every(c => c.auth === 'Bearer standin-access-1'));
  assert.match(found('How many days do I have to return unused items?'), /within 14 days/);
  assert.equal(history('policy-docs', 'doc-returns')[0].version, 'rev-1', 'the revisionId is the version');
});

test('change detection: an unchanged revision is kept with only the cheap revisionId check, no body fetch', async () => {
  const n = calls.length;
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 0, unchanged: 2, removed: 0 });
  const these = calls.slice(n).filter(c => c.path.startsWith('/v1/'));
  assert.deepEqual(these.map(c => c.fields), ['documentId,revisionId', 'documentId,revisionId']);
});

test('an updated document replaces the old one, and the superseded version is dropped from retrieval', async () => {
  doc('doc-returns', 'Returns policy', 'rev-2', 'Example Outfitters accepts returns of unused items within 30 days of delivery.');
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 1, unchanged: 1, removed: 0 });
  const text = found('How many days do I have to return unused items?');
  assert.match(text, /within 30 days/);
  assert.doesNotMatch(text, /14 days/);
  const h = history('policy-docs', 'doc-returns');
  assert.deepEqual(h.map(v => [v.version, !!v.superseded, v.superseded_reason, v.has_text]),
    [['rev-1', true, 'replaced by a newer version', 0], ['rev-2', false, null, 1]]);
});

test('re-sync after a document leaves the list: it is superseded and never retrieved', async () => {
  assert.deepEqual(await syncSource({ ...SRC, documents: ['doc-returns'] }, { env: ENV }), { added: 0, updated: 0, unchanged: 1, removed: 1 });
  assert.doesNotMatch(found('How long does standard shipping to Harbourtown take?'), /3 working days/);
  assert.equal(history('policy-docs', 'doc-shipping').at(-1).superseded_reason, 'removed at source');
});

test('a document the credentials cannot see fails the sync by id and status, and changes nothing', async () => {
  const before = history('policy-docs', 'doc-returns').length;
  await assert.rejects(syncSource({ ...SRC, documents: ['doc-returns', 'doc-missing'] }, { env: ENV }), /gdocs document doc-missing: Google returned 404 notFound/);
  assert.equal(history('policy-docs', 'doc-returns').length, before);
  assert.ok(store.docs.has('doc-returns') && CLIENT.GOOGLE_CLIENT_ID);
});
