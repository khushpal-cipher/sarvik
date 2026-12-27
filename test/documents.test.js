// Documents made here (items 123, 125, 130, 131): the PDF is one a reader accepts and holds the text, charts are drawn or refused
// with a reason, and the link opens only for the person who made it, for 15 minutes.
import { base, close, db, KEY, addKey } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePdf } from '../src/tools/pdf.js';
import { parse, draw } from '../src/tools/markup.js';
import { issueKey } from '../src/orgs.js';
import { personId } from '../src/ledger.js';
import { MAX_LIVE } from '../src/made.js';
test.after(close);

const mcp = async (name, args, key = KEY) => (await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
const get = (url, key) => fetch(url, { headers: key ? { authorization: 'Bearer ' + key } : {} });
const linkIn = r => /http:\S+\/v1\/documents\/\S+/.exec(r.result.content[0].text)[0];
// every object is where the table at the end says it is, and the page streams unpack; returns the text drawn
function read(pdf) {
  const s = pdf.toString('latin1'), at = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(s)[1]);
  const [, n] = /^xref\n0 (\d+)\n/.exec(s.slice(at)), rows = [...s.slice(at).matchAll(/^(\d{10}) 00000 n $/gm)];
  assert.equal(rows.length, n - 1);
  rows.forEach(([, off], i) => assert.ok(s.startsWith(`${i + 1} 0 obj\n`, Number(off)), `object ${i + 1}`));
  return [...s.matchAll(/\/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)].map(m => inflateSync(pdf.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1]))).toString()
    .replace(/<([0-9a-f]*)> Tj/g, (_, h) => Buffer.from(h, 'hex').toString('latin1') + '\u0001')).map(p => p.split('\u0001').map(x => x.split(' Td ').at(-1)).join('\n'));
}
const CHART = '```chart\n{"type":"bar","title":"Spend","labels":["Jan","Feb"],"series":[{"name":"List","values":[4,5]},{"name":"Paid","values":[3,-1]}]}\n```';

test('a PDF holds the text, the table and the chart, on as many pages as it needs', () => {
  const d = makePdf(`# Café report\n\nIt **fell** by 38%.\n\n| Model | Cost |\n|---|---|\n| small | $0.42 |\n\n${CHART}\n\n${'A longer paragraph. '.repeat(900)}`, { strict: true });
  const pages = read(d.body), all = pages.join('\n');
  assert.equal(pages.length, d.pages); assert.ok(d.pages >= 5);
  assert.equal(d.title, 'Café report'); assert.equal(d.missing, undefined);
  for (const t of ['Café report', 'fell', 'small', '$0.42', 'Spend', 'Jan', 'List', `1 / ${d.pages}`]) assert.ok(all.includes(t), t);
  assert.equal(all.match(/longer/g).length, 900, 'no line is lost at a page break');
});

test('a letter the fonts lack is counted and said, never lost in silence', () => {
  const d = makePdf('Total ₹500, नमस्ते');
  assert.match(read(d.body).join(), /Total Rs 500, \?+/);
  assert.match(d.missing, /^6 character\(s\).*न/);
});

test('a chart: bars stand on 0, a negative one hangs below it, and a chart that cannot be drawn says why', () => {
  const c = parse(CHART, { strict: true })[0].chart, shapes = draw(c, 400, 200, (s, z) => s.length * z / 2);
  const zero = shapes.find(s => s.k === 'line' && s.color === '#8c8b85').pts[0][1], bars = shapes.filter(s => s.k === 'rect' && s.w > 8);
  assert.equal(bars.length, 4);
  for (const b of bars) assert.ok(Math.abs(b.y + b.h - zero) < 0.01 || Math.abs(b.y - zero) < 0.01);
  assert.equal(bars.filter(b => Math.abs(b.y - zero) < 0.01).length, 1);
  const bad = j => () => parse('```chart\n' + j + '\n```', { strict: true });
  assert.throws(bad('{'), /must hold JSON/); assert.throws(bad('{"type":"donut","labels":["a"],"values":[1]}'), /bar, line or pie/);
  assert.throws(bad('{"labels":["a","b"],"values":[1]}'), /needs 2 numbers/); assert.throws(bad('{"type":"pie","labels":["a"],"values":[0]}'), /not all 0/);
  assert.equal(parse('```chart\n{\n```')[0].t, 'code', 'in an answer, a broken chart stays as its text');
});

test('the tool returns a link: it needs the key that made it, or another key of the same person', async () => {
  const pid = personId('docs', 'ann'); db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,null,1)').run(pid, 'docs', 'ann');
  const [ann, ann2, team] = [{ personId: pid }, { personId: pid }, {}].map(x => issueKey({ team: 'docs', ...x }).key);
  const r = await mcp('make_pdf', { text: 'Hello ann', title: 'October "report" / é' }, ann), url = linkIn(r);
  assert.match(url, new RegExp(`^${base}/v1/documents/doc_[0-9a-f]{32}$`));
  const ok = await get(url, ann), body = Buffer.from(await ok.arrayBuffer());
  assert.deepEqual([ok.status, ok.headers.get('content-type'), ok.headers.get('content-disposition'), ok.headers.get('cache-control')], [200, 'application/pdf', 'attachment; filename="October-report-e.pdf"', 'private, no-store']);
  assert.match(read(body).join(), /Hello ann/);
  assert.equal((await get(url, ann2)).status, 200);
  assert.equal((await get(url)).status, 401);
  const others = await Promise.all([get(url, team), get(url, KEY), get(base + '/v1/documents/doc_nothing', ann)]);
  const said = await Promise.all(others.map(async x => [x.status, (await x.json()).error.message]));
  assert.equal(said[0][0], 404); assert.deepEqual(said[1], said[0]); assert.deepEqual(said[2], said[0], 'someone else\'s document looks like one that never was');
});

test('the link stops after 15 minutes and the file is deleted; a key holds 100 at most; no-store and no chat right are refused', async () => {
  const k = addKey('kif_docs_age', 'ages'), url = linkIn(await mcp('make_pdf', { text: 'short lived' }, k)), id = url.split('/').at(-1);
  const row = db.prepare('select created, expires from made where id=?').get(id);
  assert.equal(row.expires - row.created, 15 * 60_000);
  db.prepare('update made set expires=? where id=?').run(Date.now() - 1, id);
  assert.equal((await get(url, k)).status, 404);
  await mcp('make_pdf', { text: 'the next one' }, k);
  assert.equal(db.prepare('select count(*) n from made where id=?').get(id).n, 0);
  const add = db.prepare('insert into made (id, team, key_id, name, type, body, created, expires) select ? || id, team, key_id, name, type, body, created, expires from made where key_id=(select substr(hash,1,8) from keys where team=?) limit 1');
  for (let i = 1; i < MAX_LIVE; i++) add.run('x' + i, 'ages');
  const full = await mcp('make_pdf', { text: 'one too many' }, k);
  assert.equal(full.result.isError, true); assert.match(full.result.content[0].text, /already has 100/);
  const none = await mcp('make_pdf', { text: 'x' }, issueKey({ team: 'docs', noStore: true }).key);
  assert.equal(none.result.isError, true); assert.match(none.result.content[0].text, /stores nothing/);
  assert.match((await mcp('make_pdf', { text: 'x' }, issueKey({ team: 'docs', scopes: 'usage:own' }).key)).error.message, /right "chat"/);
  assert.equal((await mcp('make_pdf', {})).error.code, -32602);
});

test('over stdio the file is saved where the process runs, and never over another file', async () => {
  const { handle } = await import('../src/mcp.js'), dir = mkdtempSync(join(tmpdir(), 'kif-doc-')), was = process.cwd();
  try {
    process.chdir(dir);
    for (let i = 0; i < 2; i++) await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'make_pdf', arguments: { text: 'copy ' + i, title: '../../up' } } });
    assert.deepEqual(readdirSync(dir).sort(), ['up-1.pdf', 'up.pdf']);
    assert.match(read(readFileSync(join(dir, 'up.pdf'))).join(), /copy 0/);
  } finally { process.chdir(was); rmSync(dir, { recursive: true }); }
});

// ---- item 124: an answer made into a document because a header asked ----
const { chat, bodies, script } = await import('./helpers.js');
const reply = content => ({ body: { id: 'x', object: 'chat.completion', created: 1, model: 'gpt-oss-20b', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });
const ASK = { 'x-kif-document': 'pdf' }, Q = t => ({ model: 'kif/gpt-oss-20b', messages: [{ role: 'user', content: t }] });

test('x-kif-document: pdf leaves the answer and the prompt as they were and adds a link, on every door and on a cached answer', async () => {
  const text = '# Plan\n\nThree steps.\n\n```chart\nnot json\n```';
  script.push(reply(text));
  const r = await chat(Q('make a plan'), { ...ASK, 'x-kif-data-version': 'd1' }), j = await r.json();
  assert.equal(j.choices[0].message.content, text);
  assert.deepEqual(bodies.at(-1).messages, Q('make a plan').messages);
  assert.equal(r.headers.get('x-kif-document-url'), j.kif.document.url);
  assert.equal(j.kif.document.name, 'Plan.pdf');
  assert.match(read(Buffer.from(await (await get(j.kif.document.url, KEY)).arrayBuffer())).join(), /Three steps\.[^]*not json/);
  const again = await (await chat(Q('make a plan'), { ...ASK, 'x-kif-data-version': 'd1' })).json();
  assert.equal(again.kif.cache.hit, true); assert.notEqual(again.kif.document.url, j.kif.document.url);
  for (const [path, body] of [['/v1/messages', { ...Q('hello'), max_tokens: 50 }], ['/v1/responses', { model: 'kif/gpt-oss-20b', input: 'hello' }]]) {
    const d = await fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json', ...ASK }, body: JSON.stringify(body) });
    assert.equal(d.status, 200); assert.equal((await get(d.headers.get('x-kif-document-url'), KEY)).status, 200, path); await d.text();
  }
  assert.equal((await chat(Q('plain'))).headers.get('x-kif-document-url'), null);
});

test('on a stream the link comes in the last event; no text makes no document and says so; a wrong kind and a no-store key are refused before any call', async () => {
  const s = await (await chat({ ...Q('streamed'), stream: true }, ASK)).text();
  assert.match(s.split('\n\n').findLast(l => l.includes('"usage"')), /"document":\{"name":"Document\.pdf"/);
  script.push({ body: { ...reply(null).body, choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'go', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] } });
  const t = await (await chat({ ...Q('use the tool'), tools: [{ type: 'function', function: { name: 'go', parameters: { type: 'object', properties: {} } } }] }, ASK)).json();
  assert.equal(t.choices[0].message.tool_calls.length, 1); assert.equal(t.kif.document, undefined); assert.match(t.kif.warning, /no document was made: there is no text/);
  const n = bodies.length;
  assert.equal((await chat(Q('x'), { 'x-kif-document': 'exe' })).status, 400);
  assert.equal((await chat(Q('x'), ASK, issueKey({ team: 'docs', noStore: true }).key)).status, 403);
  assert.equal(bodies.length, n);
});

// ---- items 126, 127: slides ----
const { makeSlides } = await import('../src/tools/slides.js');
const { inflateRawSync, crc32 } = await import('node:zlib');
// the files in a zip, read from its own index, each one's checksum tested
function unzip(b) {
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])), out = {}; let at = b.readUInt32LE(end + 16);
  for (let i = b.readUInt16LE(end + 10); i--;) {
    const n = b.readUInt16LE(at + 28), name = b.toString('utf8', at + 46, at + 46 + n), off = b.readUInt32LE(at + 42), data = off + 30 + b.readUInt16LE(off + 26);
    const raw = inflateRawSync(b.subarray(data, data + b.readUInt32LE(at + 20))); assert.equal(crc32(raw), b.readUInt32LE(at + 16), name);
    out[name] = raw.toString(); at += 46 + n;
  }
  return out;
}
// every tag that opens closes, in order
const sound = xml => { const open = []; for (const [, close, n, self] of xml.replace(/<\?.*?\?>/, '').matchAll(/<(\/?)([\w:]+)(?:\s[^<>]*?)?(\/?)>/g)) { if (close) assert.equal(open.pop(), n); else if (!self) open.push(n); } assert.deepEqual(open, []); assert.doesNotMatch(xml.slice(60), /&(?!amp;|lt;|gt;|quot;)|NaN|undefined|="-?\d+\.\d/); };

test('slides: headings start slides, long content goes on, nothing is lost, and every part is there and well formed', () => {
  const words = Array.from({ length: 900 }, (_, i) => 'w' + i), d = makeSlides(`# Deck & <more>\n\nA subtitle\n\n## One\n\n- a \`b\` हिन्दी\n\n3. third\n\n${CHART}\n\n---\n\n${words.join(' ')}\n\n## Table\n\n|H1|H2|\n|-|-|\n${Array.from({ length: 40 }, (_, i) => `|r${i}|x|`).join('\n')}\n|long|${words.map(w => 'c' + w).join(' ')}|`, { strict: true });
  const f = unzip(d.body), slides = Array.from({ length: d.pages }, (_, i) => f[`ppt/slides/slide${i + 1}.xml`]), all = slides.join('');
  for (const [n, x] of Object.entries(f)) { sound(x); if (n.endsWith('.rels')) for (const [, t] of x.matchAll(/Target="([^"]+)"/g)) assert.ok(f[new URL(t, 'http://x/' + n.replace('_rels/', '')).pathname.slice(1)], `${n} -> ${t}`); }
  assert.match(slides[0], /Deck &amp; &lt;more&gt;.*A subtitle/); assert.match(slides[1], /हिन्दी.*startAt="3"/); assert.match(slides.find(s => s.includes('Chart')), /descr="bar chart: Spend\. List: Jan 4, Feb 5; Paid: Jan 3, Feb -1"/);
  const said = new Set([...all.matchAll(/<a:t>([^<]*)/g)].flatMap(m => m[1].split(' ')));
  for (const w of [...words, ...words.map(w => 'c' + w), 'r39']) assert.ok(said.has(w), w);
  assert.ok(slides.filter(s => s.includes('Table (continued)')).every(s => s.includes('>H1<')), 'the table head is on every slide it reaches');
  for (const s of slides) { const ids = [...s.matchAll(/<p:cNvPr id="(\d+)"/g)].map(m => m[1]); assert.equal(new Set(ids).size, ids.length); }
});

test('slides over MCP and by header come as a .pptx', async () => {
  const url = linkIn(await mcp('make_slides', { text: '## Hi', title: 'My deck' })), r = await get(url, KEY);
  assert.deepEqual([r.headers.get('content-type'), r.headers.get('content-disposition')], ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'attachment; filename="My-deck.pptx"']);
  assert.match(unzip(Buffer.from(await r.arrayBuffer()))['ppt/slides/slide1.xml'], /My deck/);
  assert.match((await (await chat(Q('hello'), { 'x-kif-document': 'pptx' })).json()).kif.document.name, /\.pptx$/);
});

// ---- item 128: reading a PDF ----
const { readPdf, MAX_READ_PAGES } = await import('../src/tools/readpdf.js');
const { deflateSync } = await import('node:zlib');
const stm = (n, dict, body) => { const b = deflateSync(Buffer.from(body, 'latin1')); return Buffer.concat([Buffer.from(`${n} 0 obj<<${dict}/Filter/FlateDecode/Length ${b.length}>>stream\n`), b, Buffer.from('\nendstream endobj\n')]); };
const pdfOf = (content, { font = '/Subtype/Type1/BaseFont/Helvetica', more = [], kids = '3 0 R' } = {}) => Buffer.concat([Buffer.from(`%PDF-1.5\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Kids[${kids}]>>endobj 3 0 obj<</Type/Page/Contents 4 0 R/Resources<</Font<</F 5 0 R>>/XObject<</X 6 0 R>>>>>>endobj 5 0 obj<</Type/Font${font}>>endobj\n`), stm(4, '', content), ...more]);
const says = (...x) => readPdf(pdfOf(...x)).pages[0].text;

test('a PDF made here reads back: every word, in order, pages counted', () => {
  const words = Array.from({ length: 900 }, (_, i) => 'w' + i).join(' '), { pages } = readPdf(makePdf(`# Café “quoted”\n\n${words}`).body);
  assert.ok(pages.length > 1); assert.match(pages[0].text, /^Café “quoted”\n/);
  assert.equal(pages.map(p => p.text.replace(/^\d+ \/ \d+$|^\d+$/gm, '')).join(' ').replace(/\s+/g, ' ').match(/w\d+/g).join(' '), words);
});

test('what other programs write: maps to letters, two-byte codes, renamed glyphs, gaps as spaces, objects packed in a stream', () => {
  assert.equal(says('BT /F 10 Tf 9 0 Td [(Wo)20(rd)-400(two)]TJ 0 -12 Td (a\\(b\\)\\101) Tj ET'), 'Word two\na(b)A');
  assert.equal(says('BT /F 10 Tf <00010002> Tj ET', { font: '/Subtype/Type0/DescendantFonts[<</DW 500>>]/ToUnicode 7 0 R', more: [stm(7, '', '1 begincodespacerange <0000><ffff> endcodespacerange 1 beginbfrange <0001><0002><0928> endbfrange')] }), 'नऩ');
  assert.equal(says('BT /F 10 Tf (\\001\\002\\003) Tj ET', { font: '/Subtype/Type1/Encoding<</Differences[1/eacute/fi/uni20B9]>>' }), 'éfi₹');
  const packed = '1 0 2 33 <</Type/Catalog/Pages 2 0 R>>    <</Kids[3 0 R]>>'; // object 1 at 0, object 2 at 33
  const b = Buffer.concat([Buffer.from('%PDF-1.5\n'), stm(9, '/Type/ObjStm/N 2/First 9', packed), Buffer.from('3 0 obj<</Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj 5 0 obj<</Subtype/Type1>>endobj\n'), stm(4, '', 'BT /F 10 Tf (packed) Tj ET')]);
  assert.equal(readPdf(b).pages[0].text, 'packed');
});

test('a PDF that is locked, damaged, too long or built to exhaust the reader is a plain 400 or 413, quickly', () => {
  const no = (b, re, status = 400) => { const t = Date.now(); assert.throws(() => readPdf(b), e => e.status === status && re.test(e.message)); assert.ok(Date.now() - t < 5000); };
  no(Buffer.from('hello'), /not a PDF/); no(Buffer.from('%PDF-1.4'), /no pages/); no(Buffer.alloc(5 * 1024 * 1024 + 1), /limit is 5242880/, 413);
  no(Buffer.concat([pdfOf(''), Buffer.from('trailer<</Encrypt 8 0 R>>')]), /password/);
  no(pdfOf('', { kids: '3 0 R', more: [Buffer.from(`2 0 obj<</Kids[${Array.from({ length: MAX_READ_PAGES + 1 }, (_, i) => `${i + 10} 0 R`).join(' ')}]>>endobj ${Array.from({ length: MAX_READ_PAGES + 1 }, (_, i) => `${i + 10} 0 obj<</Type/Page>>endobj`).join(' ')}`)] }), /more than 200 pages/, 413);
  no(pdfOf(' '.repeat(7e7)), /unpacks to more/); no(pdfOf('/X Do '.repeat(1e5), { more: [stm(6, '/Subtype/Form/Resources<</XObject<</X 6 0 R>>>>', '/X Do '.repeat(1e4))] }), /more on its pages|unpacks/); no(pdfOf('['.repeat(1e5)), /nested too deeply/);
  no(pdfOf('BT /F 1 Tf (a) Tj', { font: '/Subtype/Type1/ToUnicode 7 0 R', more: [stm(7, '', '<0000><ffff><0041> endbfrange '.repeat(1e4))] }), /more on its pages/);
});

const toldBy = async (...x) => { const r = await mcp(...x); return r.result?.content[0].text ?? r.error.message; };
test('read_pdf over MCP: chosen pages, and no reading of the gateway\'s own disk', async () => {
  const data = makePdf('# One\n\nfirst\n\n' + 'x\n\n'.repeat(120)).body.toString('base64');
  assert.match(await toldBy('read_pdf', { data }), /^\[page 1 of \d\]\nOne\n[^]*\[page 2 of/);
  assert.doesNotMatch(await toldBy('read_pdf', { data, pages: '2' }), /One|page 1 of/);
  assert.match(await toldBy('read_pdf', { data, pages: '9' }), /pages must be like/); assert.match(await toldBy('read_pdf', { path: '/etc/hosts' }), /only when this server runs as a local process/);
});

// ---- item 129: scanned pages ----
const { MAX_SCANS } = await import('../src/tools/scans.js');
const { crc32: crc } = await import('node:zlib');
// one page per picture: a 200 x 200 grey image of the given brightness, as a scanner's PDF holds it
const scan = (...shades) => Buffer.concat([Buffer.from(`%PDF-1.5\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Kids[${shades.map((_, i) => `${10 + i * 3} 0 R`).join(' ')}]>>endobj\n`),
  ...shades.flatMap((s, i) => { const n = 10 + i * 3; return [Buffer.from(`${n} 0 obj<</Type/Page/Contents ${n + 1} 0 R/Resources<</XObject<</X ${n + 2} 0 R>>>>>>endobj\n`), stm(n + 1, '', 'q 595 0 0 842 0 0 cm /X Do Q'), stm(n + 2, '/Subtype/Image/Width 200/Height 200/BitsPerComponent 8/ColorSpace/DeviceGray', String.fromCharCode(s).repeat(40_000))]; })]);

test('a scan becomes a sound PNG, and is read by a model only when asked', async () => {
  const data = scan(7).toString('base64'), { image } = readPdf(scan(7)).pages[0], b = image.data; let at = 8; const parts = {};
  while (at < b.length) { const n = b.readUInt32BE(at); assert.equal(crc(b.subarray(at + 4, at + 8 + n)), b.readUInt32BE(at + 8 + n)); parts[b.toString('latin1', at + 4, at + 8)] = b.subarray(at + 8, at + 8 + n); at += 12 + n; }
  assert.deepEqual([image.mime, parts.IHDR.readUInt32BE(0), parts.IHDR.readUInt32BE(4), parts.IHDR[8], parts.IHDR[9]], ['image/png', 200, 200, 8, 0]);
  const n = bodies.length;
  assert.match(await toldBy('read_pdf', { data }), /no text: this page is a scan/); assert.equal(bodies.length, n, 'no model was called');
  const said = await toldBy('read_pdf', { data, scans: true });
  assert.match(said, /read from a picture by a model[^]*A perfectly fine answer[^]*1 scanned page\(s\) read by a model, cost \$0\.\d+/);
  assert.equal(bodies.at(-1).messages[0].content[1].image_url.url, 'data:image/png;base64,' + b.toString('base64'));
});

test('no more than the first pages of a long scan are sent, and a chosen page only', async () => {
  const data = scan(...Array.from({ length: MAX_SCANS + 2 }, (_, i) => i)).toString('base64'); let n = bodies.length;
  const said = await toldBy('read_pdf', { data, scans: true }); const sent = bodies.slice(n).filter(b => Array.isArray(b.messages[0].content)).length;
  assert.equal(sent, MAX_SCANS); assert.match(said, /page 12 of 12\]\n\(no text: a scan: only the first 10/);
  n = bodies.length; await toldBy('read_pdf', { data, scans: true, pages: '12' }); assert.equal(bodies.length - n, 1);
});

test('a scan attached in the chat is read under the key, and a key over its cap is refused before any call', async () => {
  const { attach } = await import('../public/assets/chat-send.js'), up = key => attach({ key, chatId: 'scan', name: 'receipt.pdf', bytes: scan(9), base });
  const r = await up(KEY); assert.deepEqual([r.error, r.scans], [undefined, { read: 1, cost_usd: 0 }]); // the local image model, which is free
  addKey('kif_scan_capped', 'capped', { cap: 0 }); const n = bodies.length, no = await up('kif_scan_capped');
  assert.match(no.error, /monthly cap/); assert.equal(bodies.length, n);
});
