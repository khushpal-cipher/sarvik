// Item 62, free half: a pick in a blind comparison, and the scoreboard made of the picks.
import { base, chat, close, db, KEY } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { issueKey } from '../src/orgs.js';
const { mark, scoreboard, request, readReply, useSlug } = await import('../public/assets/chat-send.js');
const { SLUG } = await import('../src/brand.js'); useSlug(SLUG);
test.after(close);
const ask = async (model, key = KEY) => { const r = await chat({ model: 'kif/' + model, messages: [{ role: 'user', content: 'compare ' + Math.random() }] }, {}, key); assert.equal(r.status, 200); return r.headers.get('x-request-id'); };

test('a pick is one good mark that names the answer it beat, and the scoreboard counts both sides', async () => {
  const a = await ask('gpt-oss-20b'), b = await ask('gpt-oss-120b'), r = await mark({ key: KEY, id: b, good: true, over: a, base });
  assert.equal(r.picked, 'gpt-oss-120b'); assert.equal(r.not_picked, 'gpt-oss-20b');
  const rows = db.prepare('select f.good, w.served_model won, l.served_model lost from feedback f join requests w on w.id=f.request join requests l on l.id=f.versus').all().map(x => ({ ...x }));
  assert.deepEqual(rows, [{ good: 1, won: 'gpt-oss-120b', lost: 'gpt-oss-20b' }]); assert.equal(db.prepare('select count(*) n from feedback').get().n, 1, 'the other answer gets no bad mark');
  const c = await ask('gpt-oss-20b'), d = await ask('gpt-oss-120b'); await mark({ key: KEY, id: c, good: true, over: d, base });
  const e = await ask('gpt-oss-20b'), f = await ask('gpt-oss-120b'); await mark({ key: KEY, id: f, good: true, over: e, base });
  await mark({ key: KEY, id: await ask('gpt-oss-20b'), good: true, base }); // an ordinary mark is no comparison
  assert.deepEqual((await scoreboard({ key: KEY, base })).data, [{ model: 'gpt-oss-120b', picked: 2, compared: 3 }, { model: 'gpt-oss-20b', picked: 1, compared: 3 }]);
});

test('not over the same model, an unknown answer, another organisation\'s answer, or with a bad mark', async () => {
  const a = await ask('gpt-oss-20b'), b = await ask('gpt-oss-20b'), other = issueKey({ team: 'elsewhere' }).key, c = await ask('gpt-oss-120b', other);
  const post = body => fetch(base + '/v1/feedback', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.status);
  assert.deepEqual([await post({ request_id: a, good: true, over: b }), await post({ request_id: a, good: true, over: a }), await post({ request_id: a, good: true, over: 'nope' }), await post({ request_id: a, good: true, over: c }), await post({ request_id: a, good: false, over: c })], [400, 400, 404, 404, 404]);
  assert.deepEqual((await scoreboard({ key: other, base })).data, []);
});

test('the same message to two models gets two answers, not one kept answer twice', async () => {
  const go = async (model, fresh) => (await readReply(await fetch(base + '/v1/chat/completions', request({ key: KEY, model: SLUG + '/' + model, messages: [{ role: 'user', content: 'Which is better?' }], chatId: 'c', fresh }).init))).model;
  assert.deepEqual([await go('gpt-oss-20b', true), await go('gpt-oss-120b', true)], ['gpt-oss-20b', 'gpt-oss-120b']);
});
