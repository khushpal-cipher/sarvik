process.env.KIF_DB = ':memory:';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ENV, calls, sheet, close } from './google-standin.js';
const { syncSource } = await import('../src/sync.js');
const { retrieve, history } = await import('../src/ingest.js');
test.after(close);

// A synthetic store-hours sheet of a made-up shop: one document per row, keyed by the first column.
const SRC = { name: 'store-hours', type: 'gsheets', spreadsheets: [{ id: 'sheet-hours', range: 'Hours' }] };
const found = q => retrieve(q, { sources: 'store-hours' }).map(d => d.content).join('\n');
const HEAD = ['Store', 'Weekday hours', 'Sunday hours'];
sheet('sheet-hours', 'Store hours', [HEAD, ['Harbourtown', '9:00 to 18:00', 'closed'], ['Millbrook', '10:00 to 17:00', '11:00 to 15:00']]);

test('auth: no credentials is refused before any call, naming the spreadsheets scope', async () => {
  const n = calls.length;
  await assert.rejects(syncSource(SRC, { env: {} }), /no Google credentials: .*spreadsheets\.readonly/);
  assert.equal(calls.length, n);
});

test('first sync: each row becomes a document, fetched with the issued token', async () => {
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 2, updated: 0, unchanged: 0, removed: 0 });
  assert.ok(calls.filter(c => c.path.startsWith('/v4/')).every(c => c.auth === 'Bearer standin-access-1'));
  assert.ok(calls.some(c => c.path === '/v4/spreadsheets/sheet-hours/values/Hours'));
  assert.match(found('When is the Harbourtown store open on Sunday?'), /Store: Harbourtown\nWeekday hours: 9:00 to 18:00\nSunday hours: closed/);
});

test('change detection: unchanged rows are no new version (the text hash matches)', async () => {
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 0, unchanged: 2, removed: 0 });
});

test('an updated row replaces the old one, and the superseded version is dropped from retrieval', async () => {
  sheet('sheet-hours', 'Store hours', [HEAD, ['Harbourtown', '9:00 to 18:00', '12:00 to 16:00'], ['Millbrook', '10:00 to 17:00', '11:00 to 15:00']]);
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 1, unchanged: 1, removed: 0 });
  const text = found('When is the Harbourtown store open on Sunday?');
  assert.match(text, /Sunday hours: 12:00 to 16:00/);
  assert.doesNotMatch(text, /Sunday hours: closed/);
  const h = history('store-hours', 'sheet-hours:Harbourtown');
  assert.deepEqual(h.map(v => [!!v.superseded, v.superseded_reason, v.has_text]), [[true, 'replaced by a newer version', 0], [false, null, 1]]);
});

test('re-sync after a row is deleted: that row is superseded and never retrieved', async () => {
  sheet('sheet-hours', 'Store hours', [HEAD, ['Harbourtown', '9:00 to 18:00', '12:00 to 16:00']]);
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 0, unchanged: 1, removed: 1 });
  assert.doesNotMatch(found('Millbrook store opening hours'), /Millbrook/);
  assert.equal(history('store-hours', 'sheet-hours:Millbrook').at(-1).superseded_reason, 'removed at source');
});

test('a spreadsheet the credentials cannot see fails the sync by id and status', async () => {
  await assert.rejects(syncSource({ ...SRC, spreadsheets: [{ id: 'sheet-missing' }] }, { env: ENV }), /gsheets spreadsheet sheet-missing: Google returned 404 notFound/);
});
