// Items 132 to 136 and 144 to 149: what a person keeps here (files, memories, skills), their connections and settings, over MCP.
import { base, close, db, KEY, addKey } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { issueKey } from '../src/orgs.js';
import { personId } from '../src/ledger.js';
import { KINDS } from '../src/kept.js';
import { NAMES, explain } from '../src/settings.js';
test.after(close);

const call = async (name, args = {}, key = KEY) => {
  const r = await (await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
  if (r.error || r.result.isError) return { no: r.error?.message ?? r.result.content[0].text };
  return JSON.parse(r.result.content[0].text);
};
const person = name => { const id = personId('kept', name); db.prepare('insert or ignore into people (id, team, person, created) values (?,?,?,?)').run(id, 'kept', name, Date.now()); return id; };
const ada = person('ada'), one = issueKey({ team: 'kept', personId: ada }).key, two = issueKey({ team: 'kept', personId: ada }).key, bob = issueKey({ team: 'kept', personId: person('bob') }).key;

test('a file is written, listed, read back, not overwritten by accident, and deleted; every key of the person sees it and nobody else', async () => {
  const w = await call('file_write', { name: 'notes/plan.md', text: 'first ₹' }, one);
  assert.deepEqual([w.name, w.bytes, w.replaced], ['notes/plan.md', 9, false]);
  assert.match((await call('file_write', { name: 'notes/plan.md', text: 'second' }, two)).no, /already: set replace to true/);
  assert.equal((await call('file_read', { name: 'notes/plan.md' }, two)).text, 'first ₹');
  assert.equal((await call('file_write', { name: 'notes/plan.md', text: 'second', replace: true }, two)).replaced, true);
  assert.deepEqual((await call('files_list', {}, one)).map(f => [f.name, f.bytes]), [['notes/plan.md', 6]]);
  for (const k of [bob, KEY]) { assert.deepEqual(await call('files_list', {}, k), []); assert.match((await call('file_read', { name: 'notes/plan.md' }, k)).no, /you have no file/); assert.match((await call('kept_delete', { kind: 'file', name: 'notes/plan.md' }, k)).no, /you have no file/); }
  assert.deepEqual(await call('kept_delete', { kind: 'file', name: 'notes/plan.md' }, one), { deleted: 'notes/plan.md' }); assert.deepEqual(await call('files_list', {}, one), []);
});

test('memories and skills: added, listed, read; the same fact twice is one memory', async () => {
  const m = await call('memory_add', { text: 'Invoices go out on the 5th.' }, one); await call('memory_add', { text: 'Invoices go out on the 5th.' }, two);
  assert.deepEqual((await call('memory_list', {}, one)).map(x => [x.name, x.text]), [[m.name, 'Invoices go out on the 5th.']]);
  await call('skill_put', { name: 'release-notes', description: 'When a version is released', text: '# Steps\n1. Read the log' }, one);
  assert.deepEqual((await call('skills_list', {}, two)).map(s => [s.name, s.description, s.text]), [['release-notes', 'When a version is released', undefined]]);
  assert.match((await call('skill_get', { name: 'release-notes' }, two)).text, /Read the log/); assert.deepEqual([await call('skills_list', {}, bob), await call('memory_list', {}, bob)], [[], []]);
});

test('bad names, too much, binary and missing text are refused; a no-store key keeps nothing; the count is limited', async () => {
  for (const name of ['../x', 'a/../b', '/etc/passwd', '', 'a\nb', 'x'.repeat(201)]) assert.ok((await call('file_write', { name, text: 'x' }, one)).no, JSON.stringify(name));
  assert.match((await call('file_write', { name: 'a', text: 'x'.repeat(KINDS.file.max + 1) }, one)).no, /262144 bytes at most/); assert.match((await call('memory_add', { text: 'a\0b' }, one)).no, /binary/);
  assert.match((await call('memory_add', {}, one)).no, /text is required/); for (const kind of ['chats', 'constructor']) assert.match((await call('kept_delete', { kind, name: 'x' }, one)).no, /kind is file, memory or skill/);
  const quiet = issueKey({ team: 'kept', noStore: true }).key; assert.match((await call('memory_add', { text: 'x' }, quiet)).no, /stores nothing/);
  addKey('kif_kept_full', 'full'); for (let i = 0; i < KINDS.memory.count; i++) await call('memory_add', { text: 'fact ' + i }, 'kif_kept_full');
  assert.match((await call('memory_add', { text: 'one more' }, 'kif_kept_full')).no, /200 is the most/);
});

test('connections: only the sources this person may read, never the files of a chat', async () => {
  const add = db.prepare('insert into sources (name, type, access, updated) values (?,?,?,?)');
  add.run('handbook', 's3', JSON.stringify({ teams: ['kept'] }), 1000); add.run('secret', 's3', JSON.stringify({ teams: ['other'] }), 1000); add.run('nobody', 's3', null, 1000); add.run('upload/x/y/z', 'upload', null, 1000);
  assert.deepEqual(await call('connections_list', {}, one), [{ name: 'handbook', type: 's3', updated: '1970-01-01T00:00:01.000Z', documents: 0 }]); assert.deepEqual(await call('connections_list'), []);
});

test('settings: the values in force, each explained, and no secret even when asked for by name', async () => {
  const all = await call('settings_get', {}, one); assert.deepEqual(all.map(s => s.name), NAMES);
  assert.deepEqual([all.find(s => s.name === 'KIF_JUDGE_RATE').value, all.find(s => s.name === 'KIF_RPM').value, all.find(s => s.name === 'scopes').value], ['0', null, 'chat, usage:own']);
  for (const name of ['KIF_ADMIN_KEY', 'KIF_SECRET_KEY', 'KIF_DB', 'GROQ_API_KEY', 'constructor']) for (const t of ['settings_get', 'settings_explain']) assert.match((await call(t, { name }, one)).no, /no setting called/);
  assert.ok(!JSON.stringify(all).includes('admin-secret')); assert.match((await call('settings_explain', { name: 'KIF_RPM' }, one)).what, /Requests a minute/);
  const src = readdirSync('src').filter(f => f.endsWith('.js') && f !== 'settings.js').map(f => readFileSync('src/' + f, 'utf8')).join('');
  for (const n of NAMES.filter(n => n.startsWith('KIF_'))) { assert.ok(src.includes('env.' + n), n + ' is not read anywhere'); assert.ok(explain({ scopes: [] }, n).what); }
});
