// Item 171: trying the chat without a key of one's own.
import { base, bodies, chat, db, close } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveOrg } from '../src/orgs.js';
const { newGuest, saveChat, attach, putKept, saveServer, useSlug } = await import('../public/assets/chat-send.js');
const { SLUG } = await import('../src/brand.js'); useSlug(SLUG);
test.after(close);
const on = async (usd, f) => { process.env.KIF_GUEST_USD = usd; try { return await f(); } finally { delete process.env.KIF_GUEST_USD; } };
const config = async () => (await fetch(base + '/api/config').then(r => r.json())).guest;

test('off without a limit, and an admin cannot make an organisation with the name of the guests', async () => {
  assert.equal(await config(), false); assert.equal((await newGuest({ base })).status, 404);
  for (const v of ['0', '-1', 'x', '']) await on(v, async () => assert.equal((await newGuest({ base })).status, 404, v));
  assert.throws(() => saveOrg({ name: '~guests' }), /must be 1 to 100/);
});

test('a guest chats for a day, within a few cents, and keeps nothing', () => on('0.5', async () => {
  assert.equal(await config(), true);
  const g = await newGuest({ base }); assert.equal(g.limit_usd, 0.05); assert.ok(Math.abs(Date.parse(g.expires_at) - Date.now() - 864e5) < 5000);
  assert.equal((await chat({ messages: [{ role: 'user', content: 'hello guest' }] }, {}, g.key)).status, 200);
  for (const r of [await saveChat({ key: g.key, chatId: 'chat-g', messages: [], base }), await attach({ key: g.key, chatId: 'chat-g', name: 'a.txt', bytes: new TextEncoder().encode('hi'), base }),
    await putKept({ key: g.key, kind: 'memory', text: 'x', base }), await saveServer({ key: g.key, name: 'x', url: 'https://example.com', base })]) assert.equal(r.status, 403);
  assert.equal(db.prepare("select count(*) n from answers where team='~guests'").get?.()?.n ?? 0, 0);
  const n = bodies.length, search = await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + g.key, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'web_search', arguments: { query: 'x' } } }) }).then(r => r.text());
  assert.doesNotMatch(search, /"title"/); assert.equal(bodies.length, n);
  const { runOwn } = await import('../src/tools/own.js'); await assert.rejects(runOwn('web_search', { query: 'x' }, { team: '~guests', scopes: ['chat'] }), /guest cannot search/);
}));

test('one guest stops at their own limit, all guests at the month\'s, and ten may start in a minute', () => on('0.05', async () => {
  db.prepare("update keys set created=0 where team='~guests'").run();
  const a = await newGuest({ base }), b = await newGuest({ base }), id = db.prepare("select substr(hash,1,8) id from keys where team='~guests' order by rowid desc limit 1 offset 1").get().id;
  const row = db.prepare('select * from requests order by rowid desc limit 1').get(); // spend of one guest, written as a ledger row
  const { teamId } = await import('../src/ledger.js');
  db.prepare('update requests set key_id=?, actual_usd=0.05, ts=? where rowid=(select max(rowid) from requests)').run(id, Date.now()); assert.ok(row && teamId('~guests'));
  assert.equal((await chat({ messages: [{ role: 'user', content: 'over' }] }, {}, a.key)).status, 429);
  assert.equal((await chat({ messages: [{ role: 'user', content: 'also over, together' }] }, {}, b.key)).status, 429);
  for (let i = 0; i < 8; i++) assert.ok((await newGuest({ base })).key); assert.equal((await newGuest({ base })).status, 429);
}));
