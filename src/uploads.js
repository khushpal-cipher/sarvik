import { createHash } from 'node:crypto';
import { db } from './db.js';
import { ingest, retrieve as byMeaning } from './ingest.js';
import { STOP } from './compress.js';
import { source, sync, allOf, readable } from './sources.js';
import { readPdf, asText, MAX_PDF_BYTES } from './tools/readpdf.js';
import { readScans } from './tools/scans.js';

// Files attached in the chat. Each file is its own source, upload/<team>/<chat>/<file name>, so it goes through ingest()
// with the same version and supersede rules as every other source: the same name uploaded again in the same chat
// replaces the old version (which loses its text and can never be retrieved), and other files in the chat stay.
// Upload sources belong to the team that made them: "*" never includes them, and only that team can name them.
// A file longer than one passage is kept as passages, each found by meaning on its own.
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const PASSAGE = 2000, SENT = 8; // characters of one passage, about what the embedder reads; passages of attached files in one request
const TEXT = ['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.html', '.htm', '.xml', '.yaml', '.yml', '.log'];
const bad = (status, message, code = 'invalid_request') => Object.assign(new Error(message), { status, code });
const safe = (s, what) => {
  const v = String(s ?? '').trim();
  if (!/^[\w][\w .()-]{0,99}$/.test(v)) throw bad(400, `${what} must be 1 to 100 letters, digits, spaces or . _ - ( )`);
  return v;
};
export const uploadPrefix = team => `upload/${createHash('sha256').update(String(team)).digest('hex').slice(0, 12)}/`;
export const uploadSource = (team, chat, name) => uploadPrefix(team) + `${chat}/${name}`;

// The text of a file, or a 400/413 that says why not. Only formats readable without a parser package are accepted.
export async function extractText(name, bytes, conn = {}) {
  const ext = /\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase();
  if (ext === '.pdf') return pdfText(name, bytes, conn);
  if (!TEXT.includes(ext)) throw bad(400, `cannot read "${name}": only text and PDF files can be attached (${TEXT.join(' ')} .pdf); Word, spreadsheet and image files need a parser this gateway does not have yet`, 'unsupported_file');
  if (bytes.length > MAX_UPLOAD_BYTES) throw bad(413, `"${name}" is ${bytes.length} bytes; the limit is ${MAX_UPLOAD_BYTES} bytes (5 MB)`, 'payload_too_large');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw bad(400, `cannot read "${name}": it is not UTF-8 text`, 'unsupported_file'); }
  if (text.includes('\0')) throw bad(400, `cannot read "${name}": it contains binary data`, 'unsupported_file');
  if (ext === '.html' || ext === '.htm') text = text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ');
  if (!text.trim()) throw bad(400, `"${name}" has no text in it`, 'unsupported_file');
  return text;
}

// conn.see(body) asks a model that reads images, for the scanned pages; conn.scans says afterwards what that did
async function pdfText(name, bytes, conn) {
  let pages;
  try { ({ pages } = readPdf(bytes)); } catch (e) { throw e.status ? bad(e.status, `cannot read "${name}": ${e.message}`, e.code) : e; }
  if (conn.see && pages.some(p => p.image)) conn.scans = await readScans(pages, conn.see);
  if (!pages.some(p => p.text)) throw bad(400, `cannot read "${name}": ${pages.some(p => p.image) ? 'it is a scan, pictures of text with no text in the file' : pages.find(p => p.unread)?.unread ?? 'it has no text in it'}`, 'unsupported_file');
  const text = asText(pages), size = Buffer.byteLength(text);
  if (size > MAX_UPLOAD_BYTES) throw bad(413, `the text in "${name}" is ${size} bytes; the limit is ${MAX_UPLOAD_BYTES} bytes (5 MB)`, 'payload_too_large');
  return text;
}

// Cut at the end of a paragraph, a line, a sentence or a word, the first of these found in the second half of a passage.
// A passage from the middle of a PDF page starts with that page's mark, so an answer can still name the page.
export function passages(text) {
  const out = []; let page = '';
  for (let at = 0; at < text.length;) {
    let end = Math.min(at + PASSAGE, text.length);
    if (end < text.length) {
      const cut = ['\n\n', '\n', '. ', ' '].map(s => { const i = text.lastIndexOf(s, end - s.length); return i > at + PASSAGE / 2 ? i + s.length : 0; }).find(Boolean);
      end = cut ?? (/[\uD800-\uDBFF]/.test(text[end - 1]) ? end - 1 : end); // never half a character
    }
    const part = text.slice(at, end).trim(); at = end;
    if (!part) continue;
    out.push(page && !/^\[page \d+ of \d+/.test(part) ? `${page}\n${part}` : part);
    page = [...part.matchAll(/^\[page \d+ of \d+/gm)].at(-1)?.[0].concat(', continued]') ?? page;
  }
  return out;
}

const first = db.prepare('select id from documents where source=? and superseded is null order by id limit 1');

// The chat upload as a source (src/sources.js). Each attached file is its own source, so its full current set is
// that one file, or its passages; the bytes arrive in the request instead of being pulled from somewhere.
//   connect  check the base64 data and its size, decode it
//   list     the one file; no cheap version, so ingest compares the text hash
//   fetch    the file's text, or a 400/413 saying why not
//   retrieve every current passage of the source; which of them a request gets is decided in sourcesFor
//   allowed  only the team that uploaded it (its source name starts with that team's prefix)
export const uploads = source({
  type: 'upload',
  connect(cfg) {
    const { file, data } = cfg;
    if (typeof data !== 'string' || !data) throw bad(400, '"data" must be the file, base64-encoded');
    const pdf = /\.pdf$/i.test(file), max = pdf ? MAX_PDF_BYTES : MAX_UPLOAD_BYTES;
    if (data.length > Math.ceil(max / 3) * 4 + 4) throw bad(413, `"${file}" is over the ${max} byte (5 MB) limit`, 'payload_too_large');
    return Object.assign(cfg, { bytes: Buffer.from(data, 'base64') }); // the config is the connection: ingestUpload reads bytes and chars back
  },
  list: ({ file }) => [{ ext_id: file }],
  fetch: async conn => { const text = await extractText(conn.file, conn.bytes, conn); conn.chars = text.length; conn.version = createHash('sha256').update(text.trim()).digest('hex').slice(0, 12);
    const parts = passages(text);
    return parts.length < 2 ? { ext_id: conn.file, title: conn.file, content: text } : parts.map((content, i) => ({ ext_id: `${conn.file}#${String(i + 1).padStart(5, '0')}`, title: `${conn.file} (part ${i + 1})`, content })); },
  version: () => null,
  retrieve: name => allOf(name),
  allowed: (name, who) => String(name).startsWith(uploadPrefix(who.team)),
});

// { team, chat, name, data: base64, see? } -> what was stored. Throws a 400/413 the caller sends as it is.
export async function ingestUpload({ team, chat, name, data, keyId = null, see = null }) {
  const file = safe(name, 'the file name'), chatId = safe(chat, 'the chat id'), src = uploadSource(team, chatId, file);
  const had = !!first.get(src), cfg = { name: src, file, data, keyId, see }, n = await sync(uploads, cfg);
  const d = first.get(src), same = had && !(n.added + n.updated + n.removed);
  if (!d) throw bad(401, 'invalid API key', 'authentication_error'); // the key was erased while the file was read: nothing is kept
  return { source: src, name: file, bytes: cfg.bytes.length, chars: cfg.chars, parts: n.added + n.updated + n.unchanged, document: d.id, version: cfg.version,
    replaced: had && !same, unchanged: same, ...(cfg.scans && { scans: cfg.scans }) };
}

// Takes one attached file away: its text is deleted, and an answer that used it is withdrawn like one from a replaced version.
export function dropUpload(team, name) {
  if (!uploads.allowed(name, { team }) || !db.prepare('select 1 from sources where name=?').get(name)) throw bad(404, 'no such file for this organisation', 'not_found');
  ingest(name, []); db.prepare('delete from sources where name=?').run(name);
  return { deleted: name };
}

// Of many passages, those that hold the question's own words, the rarest words counting most: up to half of what is sent. One line
// inside a passage of 40 hardly moves what the passage means as a whole, so by meaning alone it is not found.
function byWords(question, all) {
  const terms = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(w => !STOP.has(w)).slice(0, 50);
  const has = all.map(d => { const t = d.content.toLowerCase(); return terms.filter(w => t.includes(w)); }), n = Object.create(null);
  for (const w of has.flat()) n[w] = (n[w] ?? 0) + 1;
  return all.map((d, i) => ({ d, score: has[i].reduce((sum, w) => sum + Math.log(all.length / n[w]), 0) })).filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, SENT / 2).map(x => x.d);
}

// The documents a request gets from its x-kif-sources header. Files attached in the chat are sent whole while
// they are 8 passages or fewer together; from more, the 8 closest to the question, by its words and by meaning. Only the current version, and only to the
// team that uploaded them. Every other source named, and
// "*" (every ingested source except uploads), is searched by meaning, but only the sources whose owner says this
// person ({ team, person }) may read them; a source name with no recorded owner is denied. Each retrieved document
// is checked against that list again by the source it came from.
export async function sourcesFor(want, who, question, retrieve) {
  const asked = String(want ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const mine = asked.filter(s => uploads.allowed(s, who)), all = mine.flatMap(s => uploads.retrieve(s));
  const files = all.length > SENT ? [...new Map([...byWords(question, all), ...byMeaning(question, { sources: mine.join(','), k: SENT, min: -1, near: null })].map(d => [d.id, d])).values()].slice(0, SENT).sort((a, b) => a.id - b.id) : all;
  const search = new Set(asked.filter(s => s !== '*' && !s.startsWith('upload/')));
  if (asked.includes('*')) for (const { source } of db.prepare("select distinct source from documents where superseded is null and source not like 'upload/%'").all()) search.add(source);
  const ok = new Set(await readable([...search], who));
  return [...files, ...(ok.size ? retrieve(question, { sources: [...ok].join(',') }).filter(d => ok.has(d.source)) : [])];
}
