// Item 167: chats from a ChatGPT or Claude export. The files are made up here in the shapes those products write.
import { base, db, KEY, addKey, close } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { issueKey } from '../src/orgs.js';
const { readExport, importChats } = await import('../public/assets/chat-import.js');
const { listChats, openChat, saveChat } = await import('../public/assets/chat-send.js');
test.after(close);

const node = (parent, role, parts, more = {}) => ({ parent, children: [], message: role && { author: { role }, content: { content_type: 'text', parts }, recipient: 'all', metadata: {}, ...more } });
const chatgpt = (id, extra = {}) => ({ conversation_id: id, title: 'Trip to Goa', create_time: 1700000000.5, update_time: 1700000100, current_node: 'e', mapping: {
  root: node(null, null), sys: node('root', 'system', ['hidden']), a: node('sys', 'user', ['Where should I stay?']),
  old: node('a', 'assistant', ['An answer that was replaced']), b: node('a', 'assistant', ['search("goa")'], { recipient: 'web' }),
  t: node('b', 'tool', ['results']), c: node('t', 'assistant', ['In Panjim.']), d: node('c', 'user', [{ asset_pointer: 'x' }, 'And here?'], { content: { content_type: 'multimodal_text', parts: [{ asset_pointer: 'x' }, 'And here?'] } }),
  e: node('d', 'assistant', ['That is Palolem.']) }, ...extra });
const claude = { uuid: 'c-1', name: '', created_at: '2026-01-02T03:04:05.000Z', updated_at: '2026-01-03T03:04:05.000Z', chat_messages: [
  { sender: 'human', text: 'Read this', content: [{ type: 'text', text: 'Read this' }], attachments: [{ file_name: 'a.txt', extracted_content: 'long' }] },
  { sender: 'assistant', text: 'x', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Done.' }, { type: 'tool_use' }, { type: 'text', text: 'Really.' }] }] };

test('a ChatGPT chat is the branch that was open last, without tool steps, and a Claude chat keeps only its text', () => {
  const [g] = readExport(JSON.stringify([chatgpt('g-1')]));
  assert.deepEqual(g.messages, [{ role: 'user', content: 'Where should I stay?' }, { role: 'assistant', content: 'In Panjim.' }, { role: 'user', content: '[a picture or a file, not imported]\nAnd here?' }, { role: 'assistant', content: 'That is Palolem.' }]);
  assert.deepEqual([g.created, g.updated], [1700000000500, 1700000100000]);
  const [c] = readExport(JSON.stringify({ conversations: [claude] }));
  assert.deepEqual(c.messages, [{ role: 'user', content: 'Read this\n[file a.txt, not imported]' }, { role: 'assistant', content: 'Done.\n\nReally.' }]);
  assert.equal(readExport(JSON.stringify([chatgpt('loop', { mapping: { a: node('b', 'user', ['x']), b: node('a', 'assistant', ['y']) }, current_node: 'a' })]))[0].messages.length, 2, 'a tree with a loop ends');
  for (const [text, why] of [['PK', /Unzip/], ['[]', /no ChatGPT or Claude chats/], ['{"a":1}', /no ChatGPT/], ['null', /no ChatGPT/]]) assert.throws(() => readExport(text), why);
});

test('imported chats keep their dates, the same file twice adds nothing, and a chat continued here is not written over', async () => {
  const chats = readExport(JSON.stringify([chatgpt('g-1'), claude]));
  assert.deepEqual(await importChats({ key: KEY, chats, base }), { added: 2, known: 0, too_long: 0 });
  const list = (await listChats({ key: KEY, base })).data, goa = list.find(c => c.title === 'Trip to Goa'), other = list.find(c => c.title.startsWith('Read this'));
  assert.deepEqual([goa.created, goa.updated, goa.requests, goa.cost_usd], [1700000000500, 1700000100000, 0, 0]); assert.ok(other);
  const { messages } = await openChat({ key: KEY, chatId: goa.id, base }); assert.equal(messages[1].meta, 'Imported, not answered here.');
  await saveChat({ key: KEY, chatId: goa.id, messages: [...messages, { role: 'user', content: 'one more' }], base });
  assert.deepEqual(await importChats({ key: KEY, chats, base }), { added: 0, known: 2, too_long: 0 });
  assert.equal((await openChat({ key: KEY, chatId: goa.id, base })).messages.length, 5);
  const mate = addKey('kif_import_other', 'import-other');
  assert.equal((await openChat({ key: mate, chatId: goa.id, base })).status, 404); assert.equal((await importChats({ key: mate, chats, base })).added, 2, 'another team has its own copy');
});

test('what cannot be kept is counted or refused, and a list longer than a page is read in pages', async () => {
  const key = addKey('kif_import_many', 'import-many'), one = (i, content = 'hi') => ({ from: 'claude', id: 'm-' + i, title: 'Chat ' + i, updated: 1700000000000 + (i >> 1), messages: [{ role: 'user', content }] });
  assert.deepEqual(await importChats({ key, chats: [...Array.from({ length: 450 }, (_, i) => one(i)), one('long', 'x'.repeat(2_100_000)), one('huge', 'x'.repeat(4_100_000))], base }), { added: 450, known: 0, too_long: 2 });
  const seen = []; let r = { more: true };
  while (r.more) { r = await listChats({ key, before: seen.at(-1), base }); seen.push(...r.data.map(c => c.id)); }
  assert.deepEqual([seen.length, new Set(seen).size], [450, 450], 'also when two chats have the same time');
  assert.match((await importChats({ key: issueKey({ team: 'import-many', noStore: true }).key, chats: [one(1)], base })).error, /stores nothing|no-store/);
  const n = db.prepare('select count(*) n from chats').get().n;
  const direct = body => fetch(base + '/api/chats/import', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(x => x.status);
  for (const chats of [undefined, [one('new'), { id: 'x' }], [{ ...one('new'), messages: [{ role: 'system', content: 'x' }] }]]) assert.equal(await direct({ chats }), 400);
  assert.equal(db.prepare('select count(*) n from chats').get().n, n, 'a bad batch adds nothing');
});
