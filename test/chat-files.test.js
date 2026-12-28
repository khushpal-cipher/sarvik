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

test('an attached PDF is read page by page and the answer gets its text', async () => {
  const { makePdf } = await import('../src/tools/pdf.js');
  const r = await up('contract.pdf', makePdf('# Contract\n\nThe notice period is 45 days.').body);
  assert.deepEqual([r.error, r.unchanged], [undefined, false]);
  const { used } = await ask('What is the notice period?', [r.source]);
  assert.deepEqual(used.map(u => u.title), ['contract.pdf']);
  assert.match(JSON.stringify(bodies.at(-1)), /\[page 1 of 1\].*The notice period is 45 days\./);
});

test('refused with a clear message, never silently ignored: other formats, binary, not UTF-8, too large, bad name, no key', async () => {
  assert.match((await up('brief.docx', 'PK')).error, /cannot read "brief.docx": only text and PDF files can be attached .*Word, spreadsheet and image files need a parser/);
  assert.match((await up('brief.pdf', 'hello')).error, /cannot read "brief.pdf": this is not a PDF file/);
  assert.match((await up('notes.txt', new Uint8Array([104, 105, 0, 1, 2]))).error, /contains binary data/);
  assert.match((await up('latin.txt', new Uint8Array([0xff, 0xfe, 0x41]))).error, /not UTF-8 text/);
  assert.match((await up('empty.md', '   \n')).error, /has no text in it/);
  const big = new Uint8Array(MAX_UPLOAD_BYTES + 1).fill(97);
  const n = bodies.length;
  assert.match((await up('big.txt', big)).error, /limit is 5242880 bytes \(5 MB\)/, 'the page refuses before sending');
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

// ---- items 27 and 28: which lane may see an image ----
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const look = (model, headers = {}, key = KEY) => fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model, max_tokens: 50, messages: [{ role: 'user', content: [{ type: 'text', text: 'What colour?' }, { type: 'image_url', image_url: { url: PNG } }] }] }) });

test('vision belongs to a lane: the Groq lane of qwen3.8-27b sees images, no OpenRouter lane does', async () => {
  const { available } = await import('../src/upstream.js');
  const { forImages } = await import('../src/pipeline.js');
  const { FAKE_UPSTREAM_URL: _, ...none } = { KIF_KEYLESS: '0' };
  const lanes = env => forImages(available({ ...none, ...env }, null)).flatMap(m => m.providers.map(p => `${m.id}@${p.name}`));
  assert.deepEqual(lanes({ GROQ_API_KEY: 'k' }), ['qwen3.8-27b@groq']);
  assert.deepEqual(lanes({ GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'k' }), ['qwen3.8-27b@groq'], 'no OpenRouter lane is added');
  assert.deepEqual(lanes({ OPENROUTER_API_KEY: 'k' }), []);
});

test('an image counts 2,048 tokens in the hold on that lane', async () => {
  const { callMax, imageTokens } = await import('../src/pipeline.js');
  const { config, available } = await import('../src/upstream.js');
  const m = available().find(x => x.id === 'qwen3.8-27b');
  assert.equal(imageTokens(m), 2048);
  // a budget that covers the bytes but not the image: refused; one that covers both: answered
  const body = { model: 'x', max_tokens: 50, messages: [{ role: 'user', content: [{ type: 'text', text: 'What colour?' }, { type: 'image_url', image_url: { url: PNG } }] }] };
  const price = config().models.find(x => x.id === 'qwen3.8-27b').price, bytes = callMax(price, body), withImage = callMax(price, body, 2048);
  assert.ok(withImage - bytes >= 2048 * price.in / 1e6 - 1e-7);
  const { personId } = await import('../src/ledger.js');
  const n = bodies.length;
  for (const [who, cap, status] of [['img-low', (bytes + withImage) / 2, 429], ['img-ok', withImage * 1.1, 200]]) {
    const pid = personId('web', who), k = addKey('kif_' + who);
    db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?)').run(pid, 'web', who, cap, Date.now());
    db.prepare("update keys set person_id=? where hash=?").run(pid, (await import('node:crypto')).createHash('sha256').update(k).digest('hex'));
    assert.equal((await look('kif/qwen3.8-27b', {}, k)).status, status, who);
  }
  assert.equal(bodies.length, n + 1);
});

test('a text-only model asked to read an image: a vision model answers and says so; strict refuses', async () => {
  const r = await look('kif/gpt-oss-20b'), j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(bodies.at(-1).model, j.kif.served_by.model);
  assert.ok(['gemma3-4b', 'qwen3.8-27b'].includes(j.kif.served_by.model));
  assert.deepEqual(j.kif.fallback, { used: true, from: 'gpt-oss-20b', reason: 'needs_vision' });
  const n = bodies.length, s = await look('kif/gpt-oss-20b', { 'x-kif-gate': 'strict' });
  assert.equal(s.status, 400);
  assert.match((await s.json()).error.message, /gpt-oss-20b cannot take images/);
  assert.equal(bodies.length, n);
});

test('a file longer than one request can carry is kept in parts: the closest ones are sent, in order, and nothing is cut silently', async () => {
  const { passages, MAX_UPLOAD_BYTES: max } = await import('../src/uploads.js');
  assert.equal(max, MAX_UPLOAD_BYTES, 'the page and the gateway have one limit');
  const text = Array.from({ length: 400 }, (_, i) => `Shop ${i} sells ordinary household goods and opens in the morning.`).join('\n\n');
  const parts = passages(text); assert.ok(parts.length > 8 && parts.every(p => p.length <= 2000)); assert.equal(parts.join('\n\n'), text, 'no character is lost');
  const paged = passages(['[page 1 of 2]', 'a '.repeat(1500), '[page 2 of 2]', 'b '.repeat(1500)].join('\n'));
  assert.match(paged[1], /^\[page 1 of 2, continued\]\na/); assert.match(paged.at(-1), /^\[page 2 of 2, continued\]\nb/);
  const odd = passages('😀'.repeat(2100)); assert.equal(odd.join(''), '😀'.repeat(2100), 'a character is never halved');

  const long = text.replace('Shop 300 sells ordinary household goods and opens in the morning.', 'The zebra umbrella warranty lasts nineteen months.');
  const r = await up('long.txt', long); assert.deepEqual([r.error, r.parts, r.replaced], [undefined, passages(long).length, false]);
  const { used } = await ask('How long does the zebra umbrella warranty last?', [r.source]);
  assert.equal(used.length, 8); assert.match(sentContext(), /nineteen months/);
  const order = used.map(u => Number(/part (\d+)/.exec(u.title)[1])); assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.deepEqual([(await up('long.txt', long)).unchanged, (await up('long.txt', long)).replaced], [true, false]);
  const short = await up('long.txt', 'Now it is short.'); assert.deepEqual([short.replaced, short.parts], [true, 1]);
  assert.equal(db.prepare('select count(*) n from documents where source=? and superseded is null').get(r.source).n, 1, 'the parts of the old version are gone');

  // one line among many alike is found by its words, though it hardly changes what its part means
  const rows = Array.from({ length: 12_000 }, (_, i) => `Entry ${i}: crate ${i} holds ${i * 7919 % 1000} boxes of screws and nothing else of note.`);
  rows[7440] = 'The harbour lighthouse was painted green in 1987 by Tomas Reed.';
  const crates = await up('crates.txt', rows.join('\n')); assert.equal((await ask('What colour was the harbour lighthouse painted, and by whom?', [crates.source])).used.length, 8);
  assert.match(sentContext(), /painted green in 1987/);

  // 3 to 8 parts: all of them, also past the 4,000 characters one document may have
  const mid = await up('mid.txt', text.slice(0, 9000) + ' The last word is marmalade.'); await ask('hello', [mid.source]); assert.match(sentContext(), /marmalade/);

  const { dropFile } = await import('../public/assets/chat-send.js');
  assert.equal((await dropFile({ key: addKey('kif_other_team2', 'other2'), source: mid.source, base })).status, 404);
  assert.deepEqual(await dropFile({ key: KEY, source: mid.source, base }), { deleted: mid.source });
  assert.equal(db.prepare('select count(*) n from documents where source=? and content is not null').get(mid.source).n, 0);
  assert.deepEqual((await ask('hello', [mid.source])).used, []);
});
