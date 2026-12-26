process.env.KIF_DB = ':memory:';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
const { syncSource } = await import('../src/sync.js');
const { retrieve, history } = await import('../src/ingest.js');

// Local S3 stand-in: path-style ListObjectsV2 (XML, paged two keys at a time) and GetObject, ETag = md5 of the body
// as S3 gives for single-part uploads. Only answers SigV4 requests signed with the test access key id.
const KEY = 'standin-key-id', bucket = new Map(), calls = [];
const md5 = s => createHash('md5').update(s).digest('hex');
const put = (k, body) => bucket.set(k, body);
const xml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), [, b, ...rest] = url.pathname.split('/'), key = decodeURIComponent(rest.join('/'));
  calls.push({ method: req.method, b, key, list: url.searchParams.get('list-type'), auth: req.headers.authorization });
  if (!String(req.headers.authorization).includes(`Credential=${KEY}/`)) { res.writeHead(403, { 'content-type': 'application/xml' }); return res.end('<Error><Code>InvalidAccessKeyId</Code></Error>'); }
  if (b !== 'example-kb') { res.writeHead(404, { 'content-type': 'application/xml' }); return res.end('<Error><Code>NoSuchBucket</Code></Error>'); }
  if (url.searchParams.get('list-type') === '2') {
    const keys = [...bucket.keys()].sort().filter(k => k.startsWith(url.searchParams.get('prefix') ?? ''));
    const from = Number(url.searchParams.get('continuation-token') ?? 0), page = keys.slice(from, from + 2), more = from + 2 < keys.length;
    res.writeHead(200, { 'content-type': 'application/xml' });
    return res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>example-kb</Name><KeyCount>${page.length}</KeyCount><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ''}`
      + page.map(k => `<Contents><Key>${xml(k)}</Key><ETag>&quot;${md5(bucket.get(k))}&quot;</ETag><Size>${Buffer.byteLength(bucket.get(k))}</Size></Contents>`).join('') + '</ListBucketResult>');
  }
  if (!bucket.has(key)) { res.writeHead(404, { 'content-type': 'application/xml' }); return res.end('<Error><Code>NoSuchKey</Code></Error>'); }
  res.writeHead(200, { 'content-type': 'text/plain', etag: `"${md5(bucket.get(key))}"` }); res.end(bucket.get(key));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
test.after(() => server.close());
const ENV = { AWS_ACCESS_KEY_ID: KEY, AWS_SECRET_ACCESS_KEY: 'standin-secret', KIF_S3_ENDPOINT: `http://127.0.0.1:${server.address().port}` };

// A synthetic knowledge base of a made-up shop: three text objects (two list pages) and one image that is skipped.
const SRC = { name: 'kb-bucket', type: 's3', bucket: 'example-kb', prefix: 'kb/', region: 'eu-west-1' };
const found = q => retrieve(q, { sources: 'kb-bucket' }).map(d => d.content).join('\n');
put('kb/gift-cards.md', 'Example Outfitters gift cards never expire and can be used online or in store.');
put('kb/delivery.md', 'Orders over 50 pounds ship free within the mainland.');
put('kb/warranty.txt', 'Boots carry a one year warranty against manufacturing faults.');
put('kb/logo.png', 'not text');

test('auth: no access key is refused before any call; a wrong key id gets AWS 403', async () => {
  const n = calls.length;
  await assert.rejects(syncSource(SRC, { env: {} }), /no AWS credentials: an IAM access key with s3:ListBucket and s3:GetObject/);
  assert.equal(calls.length, n);
  await assert.rejects(syncSource(SRC, { env: { ...ENV, AWS_ACCESS_KEY_ID: 'wrong-key-id' } }), /s3 list example-kb: AWS returned 403/);
});

test('first sync: every text object across both list pages is fetched; the image is skipped', async () => {
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 3, updated: 0, unchanged: 0, removed: 0 });
  assert.equal(calls.filter(c => c.list === '2' && c.b === 'example-kb').length >= 2, true, 'paged listing');
  assert.ok(!calls.some(c => c.key === 'kb/logo.png'));
  assert.match(found('Do gift cards expire?'), /never expire/);
  assert.equal(history('kb-bucket', 'example-kb/kb/gift-cards.md')[0].version, md5(bucket.get('kb/gift-cards.md')), 'the ETag is the version');
});

test('change detection: an unchanged ETag is kept from the listing alone, no GetObject', async () => {
  const n = calls.length;
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 0, unchanged: 3, removed: 0 });
  assert.ok(calls.slice(n).every(c => c.list === '2'), 'only list calls');
});

test('an updated object replaces the old one, and the superseded version is dropped from retrieval', async () => {
  put('kb/gift-cards.md', 'Example Outfitters gift cards now expire two years after purchase.');
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 1, unchanged: 2, removed: 0 });
  const text = found('Do gift cards expire?');
  assert.match(text, /expire two years after purchase/);
  assert.doesNotMatch(text, /never expire/);
  assert.deepEqual(history('kb-bucket', 'example-kb/kb/gift-cards.md').map(v => [!!v.superseded, v.superseded_reason, v.has_text]),
    [[true, 'replaced by a newer version', 0], [false, null, 1]]);
});

test('re-sync after an object is deleted: it is superseded and never retrieved', async () => {
  bucket.delete('kb/warranty.txt');
  assert.deepEqual(await syncSource(SRC, { env: ENV }), { added: 0, updated: 0, unchanged: 2, removed: 1 });
  assert.doesNotMatch(found('How long is the boot warranty?'), /one year warranty/);
  assert.equal(history('kb-bucket', 'example-kb/kb/warranty.txt').at(-1).superseded_reason, 'removed at source');
});

test('a bucket the key cannot see fails by name and status, and changes nothing', async () => {
  const before = history('kb-bucket', 'example-kb/kb/gift-cards.md').length;
  await assert.rejects(syncSource({ ...SRC, bucket: 'someone-else' }, { env: ENV }), /s3 list someone-else: AWS returned 404 NoSuchBucket/);
  assert.equal(history('kb-bucket', 'example-kb/kb/gift-cards.md').length, before);
});

test('"public": true reads an open bucket unsigned: no key is needed, and one that is set is not sent', async () => {
  const src = { ...SRC, name: 'open-bucket', public: true }, n = calls.length;
  // the stand-in has no open bucket, so it answers 403; what matters is that nothing was signed
  for (const env of [{ KIF_S3_ENDPOINT: ENV.KIF_S3_ENDPOINT }, ENV]) await assert.rejects(syncSource(src, { env }), /AWS returned 403/);
  assert.equal(calls.length, n + 2);
  assert.ok(calls.slice(n).every(c => c.auth === undefined));
  await assert.rejects(syncSource({ ...src, public: 'true' }, { env: {} }), /no AWS credentials/); // only a real true
});
