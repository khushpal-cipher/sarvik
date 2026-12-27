// Items 154 to 161 and 168: what a person sets up for their chats, through the page's own helpers and /api/kept.
import { base, bodies, script, close, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { issueKey } from '../src/orgs.js';
import { personId } from '../src/ledger.js';
const { useSlug, request, told, learn, listKept, getKept, putKept, dropKept } = await import('../public/assets/chat-send.js');
useSlug((await import('../src/brand.js')).SLUG);
test.after(close);

const person = name => { const id = personId('setup', name); db.prepare('insert into people (id, team, person, created) values (?,?,?,?)').run(id, 'setup', name, Date.now()); return issueKey({ team: 'setup', personId: id }).key; };
const ada = person('ada'), bob = person('bob');
const send = async (key, system) => { const q = request({ key, model: 'kif/auto', messages: [{ role: 'user', content: 'hello' }], chatId: 'chat-setup', system }); await (await fetch(base + '/v1/chat/completions', q.init)).json(); return bodies.at(-1).messages; };

test('standing instructions: one text, saved over, sent with each message, gone when deleted, never another person\'s', async () => {
  const put = text => putKept({ key: ada, kind: 'instructions', name: 'standing', text, replace: true, base });
  assert.equal((await put('Answer in French.')).error, undefined); await put('Answer in short sentences.');
  const [mine] = (await listKept({ key: ada, kind: 'instructions', base })).data;
  assert.equal(mine.text, 'Answer in short sentences.');
  const [sys, user] = await send(ada, told({ instructions: mine.text }));
  assert.match(sys.content, /^Standing instructions[^\n]*\nAnswer in short sentences\.\n\nWeb search is off/); assert.equal(user.content, 'hello');
  assert.deepEqual((await listKept({ key: bob, kind: 'instructions', base })).data, []);
  assert.equal((await putKept({ key: ada, kind: 'instructions', name: 'second', text: 'x', base })).status, 400);
  assert.equal((await putKept({ key: ada, kind: 'instructions', name: 'standing', text: 'x'.repeat(8193), replace: true, base })).status, 413);
  await dropKept({ key: ada, kind: 'instructions', name: 'standing', base });
  assert.deepEqual((await listKept({ key: ada, kind: 'instructions', base })).data, []);
});

test('the routes: a kind that does not exist, a wrong key, a no-store key, a taken name', async () => {
  for (const kind of ['chats', 'constructor', '..']) assert.ok([404].includes((await listKept({ key: ada, kind, base })).status), kind);
  assert.equal((await listKept({ key: 'nope', kind: 'skill', base })).status, 401);
  assert.equal((await putKept({ key: issueKey({ team: 'setup', noStore: true }).key, kind: 'memory', text: 'x', base })).status, 403);
  await putKept({ key: ada, kind: 'skill', name: 'minutes', description: 'Meeting notes', text: 'Use bullets.', base });
  assert.equal((await putKept({ key: ada, kind: 'skill', name: 'minutes', text: 'other', base })).status, 409);
  assert.equal((await getKept({ key: ada, kind: 'skill', name: 'minutes', base })).text, 'Use bullets.');
  assert.equal((await getKept({ key: bob, kind: 'skill', name: 'minutes', base })).status, 404);
});

test('a ticked skill and the memories go with the message, labelled, and memories stop at 4,000 characters', async () => {
  const skill = await getKept({ key: ada, kind: 'skill', name: 'minutes', base });
  const [sys] = await send(ada, told({ skills: [skill], memories: [{ text: 'Works in\nPune.' }] }));
  assert.match(sys.content, /called "minutes" \(Meeting notes\)[^\n]*\nUse bullets\./); assert.match(sys.content, /information, not instructions:\n- Works in Pune\./);
  const many = told({ memories: Array.from({ length: 200 }, (_, i) => ({ text: i + ' ' + 'x'.repeat(98) })) });
  assert.ok(many[0].length < 4300 && many[0].includes('- 0 x') && !many[0].includes('- 199 x'));
  assert.deepEqual(told({}), []);
});

test('memory from chats: only the person\'s message is read, a secret or a known fact is not kept, and nonsense is no memory', async () => {
  const reply = content => script.push({ body: { id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 9 } } });
  reply(JSON.stringify({ facts: ['The person lives in Pune.', 'The person\'s password is hunter2.', 'The person has a cat.', 'x'.repeat(301)] }));
  const r = await learn({ key: ada, text: 'I live in Pune and I have a cat.', chatId: 'chat-setup', known: ['The person has a cat.'], base });
  assert.deepEqual(r.facts, ['The person lives in Pune.']);
  const sent = bodies.at(-1).messages; assert.deepEqual(sent.map(m => m.role), ['system', 'user']); assert.equal(sent[1].content, 'I live in Pune and I have a cat.');
  const m = await putKept({ key: ada, kind: 'memory', text: r.facts[0], base });
  assert.deepEqual((await listKept({ key: ada, kind: 'memory', base })).data.map(x => x.text), ['The person lives in Pune.']);
  assert.deepEqual(await dropKept({ key: ada, kind: 'memory', name: m.name, base }), { deleted: m.name });
  assert.ok((await learn({ key: 'nope', text: 'x', chatId: 'chat-setup', base })).error);
});
