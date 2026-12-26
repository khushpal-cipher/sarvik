// The Docs, Sheets and S3 connectors against the real services. Skipped unless asked for, since it needs the network:
//   KIF_LIVE=1 node --env-file=.env --test test/live-sources.test.js
// It reads only what the owners publish for everyone: the sample Doc and Sheet of Google's API quickstarts (any service
// account can open them) and NOAA's open bucket on Amazon S3 (public domain, no AWS account).
process.env.KIF_DB = ':memory:';
import test from 'node:test';
import assert from 'node:assert/strict';
const live = { skip: process.env.KIF_LIVE !== '1' && 'set KIF_LIVE=1 to call Google and Amazon' };

const SOURCES = [
  [{ name: 'live-doc', type: 'gdocs', documents: ['195j9eDD3ccgjQRttHhJPymLJUCOUjs-jmwTrekvdjFE'] }, 1, 'sample doc', /Sample doc/],
  [{ name: 'live-sheet', type: 'gsheets', spreadsheets: [{ id: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms', range: 'Class Data' }] },
    30, 'Alexandra major', /Student Name: Alexandra[\s\S]*Major: English/],
  // 5 objects under the prefix, 2 of them over 1 MB and skipped
  [{ name: 'live-bucket', type: 's3', public: true, bucket: 'noaa-ghcn-pds', prefix: 'ghcnd-', region: 'us-east-1' }, 3, 'What is the current version of GHCN Daily?', /current version of GHCN Daily is \d/],
];

for (const [src, count, question, answer] of SOURCES) test(`${src.type}: the real service, read twice`, live, async () => {
  const { syncSource } = await import('../src/sync.js');
  const { retrieve } = await import('../src/ingest.js');
  assert.deepEqual(await syncSource(src), { added: count, updated: 0, unchanged: 0, removed: 0 });
  assert.match(retrieve(question, { sources: src.name }).map(d => d.content).join('\n'), answer);
  assert.deepEqual(await syncSource(src), { added: 0, updated: 0, unchanged: count, removed: 0 });
});
