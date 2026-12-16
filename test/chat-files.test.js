// Files attached in the chat: extracted, ingested with the usual version rules, used as that chat's sources.
import { base, bodies, chat, close, addKey, KEY, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
const { attach, request, MAX_UPLOAD_BYTES, useSlug } = await import('../public/assets/chat-send.js');
useSlug((await import('../src/brand.js')).SLUG); // the page passes its slug the same way
const { uploadPrefix } = await import('../src/uploads.js');
test.after(close);

const enc = s => new TextEncoder().encode(s);
const up = (name, text, o = {}) => attach({ key: o.key ?? KEY, chatId: o.chat ?? 'chat-files', name, bytes: typeof text === 'string' ? enc(text) : text, base });
// what the model was sent: the system message the gateway built from the sources
const sentContext = () => bodies.at(-1).messages.find(m => m.role === 'system')?.content ?? '';
const ask = async (question, files, key = KEY) => {
  const q = request({ key, model: 'kif/auto', messages: [{ role: 'user', content: question }], chatId: 'chat-files', files });
  const r = await fetch(base + '/v1/chat/completions', q.init);
  return { r, used: JSON.parse(r.headers.get('x-kif-sources-used') || '[]') };
};
let src;

test('upload: a text file is extracted and ingested as a source of that chat', async () => {
  const r = await up('returns.md', '# Returns\nUnused items can be returned within 14 days of delivery.');
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.name, 'returns.md');
  assert.ok(r.source.startsWith(uploadPrefix('web') + 'chat-files/'));
  assert.ok(r.chars > 0 && r.version && r.document);
  assert.equal(r.replaced, false);
  src = r.source;
  const row = db.prepare('select title, content, superseded from documents where id=?').get(r.document);
  assert.equal(row.title, 'returns.md');
  assert.match(row.content, /within 14 days/);
  assert.equal(row.superseded, null);
});

test('use as a source: the chat that attached it answers from it, and the reply names it', async () => {
  const { r, used } = await ask('How long do I have to return an item?', [src]);
  assert.equal(r.status, 200);
  assert.match(sentContext(), /within 14 days/);
  assert.deepEqual(used.map(u => u.title), ['returns.md']);
});

test('a second upload of the same file replaces the first: the old version is dropped and never sent again', async () => {
  const first = db.prepare('select id from documents where source=? and superseded is null').get(src).id;
  const r = await up('returns.md', '# Returns\nUnused items can be returned within 30 days of delivery.');
  assert.equal(r.source, src);
  assert.equal(r.replaced, true);
  const old = db.prepare('select superseded, superseded_reason, content from documents where id=?').get(first);
  assert.ok(old.superseded);
  assert.equal(old.superseded_reason, 'replaced by a newer version');
  assert.equal(old.content, null, 'the old version holds no text');
  await ask('How long do I have to return an item?', [src]);
  assert.match(sentContext(), /within 30 days/);
  assert.doesNotMatch(sentContext(), /14 days/);
  const same = await up('returns.md', '# Returns\nUnused items can be returned within 30 days of delivery.');
  assert.equal(same.unchanged, true, 'identical content is not a new version');
});

test('another file in the same chat is its own source: both are used, neither replaces the other', async () => {
  const r = await up('delivery.txt', 'Standard delivery to Harbourtown takes 3 working days.');
  assert.notEqual(r.source, src);
  const { used } = await ask('What are the delivery and returns rules?', [src, r.source]);
  assert.deepEqual(used.map(u => u.title).sort(), ['delivery.txt', 'returns.md']);
  assert.equal(db.prepare('select count(*) n from documents where source=? and superseded is null').get(src).n, 1);
});

test('refused with a clear message, never silently ignored: other formats, binary, not UTF-8, too large, bad name, no key', async () => {
  assert.match((await up('brief.pdf', '%PDF-1.7 ...')).error, /cannot read "brief.pdf": only text files can be attached .*PDF, Word, spreadsheet and image files need a parser/);
  assert.match((await up('notes.txt', new Uint8Array([104, 105, 0, 1, 2]))).error, /contains binary data/);
  assert.match((await up('latin.txt', new Uint8Array([0xff, 0xfe, 0x41]))).error, /not UTF-8 text/);
  assert.match((await up('empty.md', '   \n')).error, /has no text in it/);
  const big = new Uint8Array(MAX_UPLOAD_BYTES + 1).fill(97);
  const n = bodies.length;
  assert.match((await up('big.txt', big)).error, /limit is 262144 bytes \(256 KB\)/, 'the page refuses before sending');
  const direct = await fetch(base + '/api/chat/files', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ chat: 'chat-files', name: 'big.txt', data: Buffer.from(big).toString('base64') }) });
  assert.equal(direct.status, 413, 'the gateway refuses it too');
  assert.match((await up('../etc/passwd.txt', 'x')).error, /file name must be/);
  const nokey = await up('ok.txt', 'hello', { key: 'kif_wrong' });
  assert.equal(nokey.status, 401);
  assert.equal(bodies.length, n, 'no refusal reached the model');
});

test('an upload belongs to its team: another team cannot name it, and "*" never includes uploads', async () => {
  const other = addKey('kif_other_team', 'other');
  const named = await ask('How long do I have to return an item?', [src], other);
  assert.deepEqual(named.used, [], 'another team naming the source gets nothing');
  assert.doesNotMatch(sentContext(), /30 days/);
  const q = request({ key: KEY, model: 'kif/auto', messages: [{ role: 'user', content: 'returns within 30 days of delivery' }], chatId: 'c', docs: true });
  const all = JSON.parse((await fetch(base + '/v1/chat/completions', q.init)).headers.get('x-kif-sources-used') || '[]');
  assert.ok(all.every(u => !['returns.md', 'delivery.txt'].includes(u.title)), '"*" is every ingested source except uploads');
});
