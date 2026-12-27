// Item 77, free half: a picture through Cloudflare's address, against a stand-in. No real picture is made here.
import { base, close, db, KEY } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { issueKey } from '../src/orgs.js';
const { picture, listKept, getKept, imageUrl, useSlug } = await import('../public/assets/chat-send.js');
const { SLUG } = await import('../src/brand.js'); useSlug(SLUG);

const JPEG = '/9j/4AAQSkZJRg==', seen = []; let reply = [200, { success: true, result: { image: JPEG } }];
const server = http.createServer((req, res) => { let raw = ''; req.on('data', d => raw += d); req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) }); res.writeHead(reply[0], { 'content-type': 'application/json' }); res.end(JSON.stringify(reply[1])); }); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
test.after(() => { server.closeAllConnections(); server.close(); return close(); });
const make = (o = {}, key = KEY) => picture({ key, prompt: 'a red kite', chatId: 'c1', base, ...o }), last = () => db.prepare('select * from requests order by id desc limit 1').get();
const raw = (body, key = KEY) => fetch(base + '/v1/images/generations', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('without Cloudflare there are no pictures, and the page is told so', async () => {
  delete process.env.CLOUDFLARE_API_TOKEN;
  assert.equal((await make()).status, 503); assert.equal((await fetch(base + '/api/config').then(r => r.json())).images, false);
  Object.assign(process.env, { CLOUDFLARE_API_TOKEN: 'cf-secret', CLOUDFLARE_AI_BASE_URL: `http://127.0.0.1:${server.address().port}/accounts/x/ai/v1` });
  assert.equal((await fetch(base + '/api/config').then(r => r.json())).images, true);
});

test('a picture is made, counted in the ledger without its words, and kept for that person only', async () => {
  const r = await make(), row = last();
  assert.deepEqual(seen.at(-1), { url: '/accounts/x/ai/run/@cf/black-forest-labs/flux-1-schnell', auth: 'Bearer cf-secret', body: { prompt: 'a red kite', steps: 4 } });
  assert.equal(r.data[0].b64_json, JPEG); assert.equal(r.media_type, 'image/jpeg'); assert.equal(imageUrl(JPEG), 'data:image/jpeg;base64,' + JPEG);
  assert.deepEqual([row.served_model, row.actual_usd, row.endpoint, JSON.parse(row.tags).feature], ['image/flux-1-schnell', 0.0006336, 'images', 'c1']);
  assert.doesNotMatch(JSON.stringify(row), /red kite|cf-secret/);
  const list = (await listKept({ key: KEY, kind: 'image', base })).data; assert.deepEqual(list.map(({ name, description, bytes, text }) => [name, description, bytes, text]), [[r.kept, 'a red kite', JPEG.length, undefined]]);
  assert.equal((await getKept({ key: KEY, kind: 'image', name: r.kept, base })).text, JPEG);
  const other = issueKey({ team: 'pics' }).key; assert.deepEqual((await listKept({ key: other, kind: 'image', base })).data, []); assert.equal((await getKept({ key: other, kind: 'image', name: r.kept, base })).status, 404);
  const none = await make({}, issueKey({ team: 'pics', noStore: true }).key); assert.equal(none.data[0].b64_json, JPEG); assert.equal(none.kept, null); assert.match(none.not_kept, /stores nothing/);
});

test('limits, wrong requests, offline mode and a provider that fails', async () => {
  const n = seen.length;
  assert.equal((await make({}, issueKey({ team: 'pics', cap: 0.0001 }).key)).status, 429);
  for (const [b, s] of [[{}, 400], [{ prompt: ' ' }, 400], [{ prompt: 'x'.repeat(2049) }, 400], [{ prompt: 'x', n: 2 }, 400], [{ prompt: 'x', response_format: 'url' }, 400], [{ prompt: 'x', model: 'dall-e' }, 404]]) assert.equal((await raw(b)).status, s, JSON.stringify(b).slice(0, 60));
  process.env.KIF_OFFLINE = '1'; try { assert.equal((await make()).status, 403); } finally { delete process.env.KIF_OFFLINE; }
  assert.equal(seen.length, n, 'nothing was sent');
  for (const [r, re] of [[[429, { errors: ['SECRET'] }], /free allowance/], [[401, {}], /refused the key/], [[200, { result: {} }], /no picture/], [[200, { result: { image: 'PHNjcmlwdD4=' } }], /no picture/]]) {
    reply = r; const x = await make(); assert.equal(x.status, 502); assert.match(x.error, re); assert.doesNotMatch(x.error, /SECRET|cf-secret/); assert.deepEqual([last().actual_usd, last().served_model], [0, null]);
  }
  assert.equal(db.prepare('select count(*) n from reservations').get().n, 0);
});
