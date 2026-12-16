// Saved chats: the page's own helpers (public/assets/chat-send.js) against the gateway, one row per chat in the ledger.
import { base, bodies, close, addKey, KEY, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
const { request, readReply, saveChat, listChats, openChat, useSlug } = await import('../public/assets/chat-send.js');
useSlug((await import('../src/brand.js')).SLUG); // the page passes its slug the same way
const { teamId } = await import('../src/ledger.js');
test.after(close);

// One turn the way the page does it: send, read the reply, keep its note, save the chat.
const state = {};
async function turn(chatId, text) {
  const s = state[chatId] ??= { messages: [], files: [] };
  s.messages.push({ role: 'user', content: text });
  const q = request({ key: KEY, model: 'kif/auto', messages: s.messages, chatId });
  const rep = await readReply(await fetch(base + '/v1/chat/completions', q.init));
  s.messages.push({ role: 'assistant', content: rep.text, meta: `Answered by ${rep.model}, cost ${rep.cost}.` });
  return saveChat({ key: KEY, chatId, messages: s.messages, files: s.files, base });
}
const ledger = id => db.prepare(`select count(*) requests, round(sum(actual_usd), 8) usd from requests where json_extract(tags, '$.feature') = ?`).get(id);

test('a chat is created on its first save, with its title taken from the first message', async () => {
  const r = await turn('chat-one', 'What are the opening hours of the Harbourtown store?');
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.title, 'What are the opening hours of the Harbourtown store?');
  assert.equal(r.requests, 1);
  const row = db.prepare('select team, title from chats where id=?').get('chat-one');
  assert.equal(row.team, teamId('web'));
  assert.equal(db.prepare('select count(*) n from chats').get().n, 1);
});

test('a new chat is a new row, not a reset: the first chat keeps its messages', async () => {
  await turn('chat-two', 'A second conversation about delivery times');
  assert.equal(db.prepare('select count(*) n from chats').get().n, 2);
  const one = await openChat({ key: KEY, chatId: 'chat-one', base });
  assert.equal(one.messages.length, 2, 'untouched by the new chat');
  await turn('chat-one', 'And on Sundays?');
  assert.equal((await openChat({ key: KEY, chatId: 'chat-one', base })).messages.length, 4);
  assert.equal(db.prepare('select count(*) n from chats').get().n, 2, 'more turns update the row, they do not add rows');
});

test('the list shows this team\'s chats, newest first, each with its request count and cost from the ledger', async () => {
  const { data } = await listChats({ key: KEY, base });
  assert.deepEqual(data.map(c => c.id), ['chat-one', 'chat-two']);
  for (const c of data) {
    const l = ledger(c.id);
    assert.equal(c.requests, l.requests, c.id);
    assert.equal(c.cost_usd, l.usd, c.id);
    assert.ok(c.cost_usd > 0);
  }
  assert.equal(data[0].requests, 2);
});

test('reopening a chat brings back its messages, its per-reply notes, its files and its cost total', async () => {
  const c = await openChat({ key: KEY, chatId: 'chat-one', base });
  assert.equal(c.title, 'What are the opening hours of the Harbourtown store?');
  assert.deepEqual(c.messages, state['chat-one'].messages);
  assert.match(c.messages[1].meta, /^Answered by .*, cost /);
  assert.deepEqual(c.files, []);
  assert.deepEqual([c.requests, c.cost_usd], [ledger('chat-one').requests, ledger('chat-one').usd]);
  // carrying on in the reopened chat adds to the same total
  await turn('chat-one', 'Thanks');
  assert.equal((await openChat({ key: KEY, chatId: 'chat-one', base })).requests, 3);
});

test('the per-reply note is saved with the chat but never sent to the model', () => {
  const sent = bodies.at(-1).messages;
  assert.ok(sent.length >= 5);
  assert.ok(sent.every(m => !('meta' in m)));
});

test('another team cannot list, open or overwrite a chat; bad ids are refused', async () => {
  const other = addKey('kif_chats_other', 'other');
  assert.deepEqual((await listChats({ key: other, base })).data, []);
  assert.equal((await openChat({ key: other, chatId: 'chat-one', base })).status, 404);
  assert.equal((await saveChat({ key: other, chatId: 'chat-one', messages: [], base })).status, 404);
  assert.equal((await openChat({ key: KEY, chatId: 'chat-one', base })).messages.length, 6, 'unchanged');
  assert.equal((await saveChat({ key: KEY, chatId: '../x', messages: [], base })).status, 400);
  assert.equal((await saveChat({ key: KEY, chatId: 'chat-bad', messages: 'no', base })).status, 400);
  assert.equal((await openChat({ key: 'kif_wrong', chatId: 'chat-one', base })).status, 401);
});
