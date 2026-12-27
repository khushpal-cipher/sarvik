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
