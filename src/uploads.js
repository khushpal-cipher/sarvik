import { createHash } from 'node:crypto';
import { db } from './db.js';
import { source, sync, allOf, readable } from './sources.js';
import { readPdf, asText, MAX_PDF_BYTES } from './tools/readpdf.js';
import { readScans } from './tools/scans.js';

// Files attached in the chat. Each file is its own source, upload/<team>/<chat>/<file name>, so it goes through ingest()
// with the same version and supersede rules as every other source: the same name uploaded again in the same chat
// replaces the old version (which loses its text and can never be retrieved), and other files in the chat stay.
// Upload sources belong to the team that made them: "*" never includes them, and only that team can name them.
export const MAX_UPLOAD_BYTES = 256 * 1024;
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
  if (bytes.length > MAX_UPLOAD_BYTES) throw bad(413, `"${name}" is ${bytes.length} bytes; the limit is ${MAX_UPLOAD_BYTES} bytes (256 KB)`, 'payload_too_large');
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
  if (size > MAX_UPLOAD_BYTES) throw bad(413, `the text in "${name}" is ${size} bytes; the limit is ${MAX_UPLOAD_BYTES} bytes (256 KB)`, 'payload_too_large');
  return text;
}

const current = db.prepare('select id, version from documents where source=? and ext_id=? and superseded is null');

// The chat upload as a source (src/sources.js). Each attached file is its own source, so its full current set is
// that one file; the bytes arrive in the request instead of being pulled from somewhere.
//   connect  check the base64 data and its size, decode it
//   list     the one file; no cheap version, so ingest compares the text hash
//   fetch    the file's text, or a 400/413 saying why not
//   retrieve every current document of the source, whole: the user picked the file, so no match score drops it
//   allowed  only the team that uploaded it (its source name starts with that team's prefix)
export const uploads = source({
  type: 'upload',
  connect(cfg) {
    const { file, data } = cfg;
    if (typeof data !== 'string' || !data) throw bad(400, '"data" must be the file, base64-encoded');
    const pdf = /\.pdf$/i.test(file), max = pdf ? MAX_PDF_BYTES : MAX_UPLOAD_BYTES;
    if (data.length > Math.ceil(max / 3) * 4 + 4) throw bad(413, `"${file}" is over the ${max} byte (${pdf ? '5 MB' : '256 KB'}) limit`, 'payload_too_large');
    return Object.assign(cfg, { bytes: Buffer.from(data, 'base64') }); // the config is the connection: ingestUpload reads bytes and chars back
  },
  list: ({ file }) => [{ ext_id: file }],
  fetch: async conn => { const text = await extractText(conn.file, conn.bytes, conn); conn.chars = text.length; return { ext_id: conn.file, title: conn.file, content: text }; },
  version: () => null,
  retrieve: name => allOf(name),
  allowed: (name, who) => String(name).startsWith(uploadPrefix(who.team)),
});

// { team, chat, name, data: base64, see? } -> what was stored. Throws a 400/413 the caller sends as it is.
export async function ingestUpload({ team, chat, name, data, keyId = null, see = null }) {
  const file = safe(name, 'the file name'), chatId = safe(chat, 'the chat id'), src = uploadSource(team, chatId, file);
  const cfg = { name: src, file, data, keyId, see }, n = await sync(uploads, cfg);
  const d = current.get(src, file);
  if (!d) throw bad(401, 'invalid API key', 'authentication_error'); // the key was erased while the file was read: nothing is kept
  return { source: src, name: file, bytes: cfg.bytes.length, chars: cfg.chars, document: d.id, version: d.version,
    replaced: n.updated === 1, unchanged: n.unchanged === 1, ...(cfg.scans && { scans: cfg.scans }) };
}

// The documents a request gets from its x-kif-sources header. Files attached in the chat are always sent, current
// version only (the upload adapter's retrieve), and only to the team that uploaded them. Every other source named, and
// "*" (every ingested source except uploads), is searched by meaning, but only the sources whose owner says this
// person ({ team, person }) may read them; a source name with no recorded owner is denied. Each retrieved document
// is checked against that list again by the source it came from.
export async function sourcesFor(want, who, question, retrieve) {
  const asked = String(want ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const files = asked.filter(s => uploads.allowed(s, who)).flatMap(s => uploads.retrieve(s));
  const search = new Set(asked.filter(s => s !== '*' && !s.startsWith('upload/')));
  if (asked.includes('*')) for (const { source } of db.prepare("select distinct source from documents where superseded is null and source not like 'upload/%'").all()) search.add(source);
  const ok = new Set(await readable([...search], who));
  return [...files, ...(ok.size ? retrieve(question, { sources: [...ok].join(',') }).filter(d => ok.has(d.source)) : [])];
}
