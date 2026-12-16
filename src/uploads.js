import { createHash } from 'node:crypto';
import { db } from './db.js';
import { ingest } from './ingest.js';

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
export function extractText(name, bytes) {
  const ext = /\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase();
  if (!TEXT.includes(ext)) throw bad(400, `cannot read "${name}": only text files can be attached (${TEXT.join(' ')}); PDF, Word, spreadsheet and image files need a parser this gateway does not have yet`, 'unsupported_file');
  if (bytes.length > MAX_UPLOAD_BYTES) throw bad(413, `"${name}" is ${bytes.length} bytes; the limit is ${MAX_UPLOAD_BYTES} bytes (256 KB)`, 'payload_too_large');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw bad(400, `cannot read "${name}": it is not UTF-8 text`, 'unsupported_file'); }
  if (text.includes('\0')) throw bad(400, `cannot read "${name}": it contains binary data`, 'unsupported_file');
  if (ext === '.html' || ext === '.htm') text = text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ');
  if (!text.trim()) throw bad(400, `"${name}" has no text in it`, 'unsupported_file');
  return text;
}

const current = db.prepare('select id, version from documents where source=? and ext_id=? and superseded is null');
// { team, chat, name, data: base64 } -> what was stored. Throws a 400/413 the caller sends as it is.
export function ingestUpload({ team, chat, name, data }) {
  const file = safe(name, 'the file name'), chatId = safe(chat, 'the chat id');
  if (typeof data !== 'string' || !data) throw bad(400, '"data" must be the file, base64-encoded');
  if (data.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 4) throw bad(413, `"${file}" is over the ${MAX_UPLOAD_BYTES} byte (256 KB) limit`, 'payload_too_large');
  const bytes = Buffer.from(data, 'base64');
  const text = extractText(file, bytes), source = uploadSource(team, chatId, file);
  const n = ingest(source, [{ ext_id: file, title: file, content: text }]);
  const d = current.get(source, file);
  return { source, name: file, bytes: bytes.length, chars: text.length, document: d.id, version: d.version,
    replaced: n.updated === 1, unchanged: n.unchanged === 1 };
}

// The documents a request gets from its x-kif-sources header. Files attached in the chat are always sent, current
// version only: the user picked them, so a low match score must not drop one silently. Every other source named, and
// "*" (every ingested source except uploads), is searched by meaning as before. An upload source is used only if it is
// the caller's own team's; another team naming it gets nothing.
const attachedDocs = db.prepare('select id, source, ext_id, version, title, content from documents where source=? and superseded is null and content is not null');
export function sourcesFor(want, team, question, retrieve) {
  const asked = String(want ?? '').split(',').map(s => s.trim()).filter(Boolean), mine = uploadPrefix(team);
  const files = asked.filter(s => s.startsWith(mine)).flatMap(s => attachedDocs.all(s).map(d => ({ ...d, score: null })));
  const search = new Set(asked.filter(s => s !== '*' && !s.startsWith('upload/')));
  if (asked.includes('*')) for (const { source } of db.prepare("select distinct source from documents where superseded is null and source not like 'upload/%'").all()) search.add(source);
  return [...files, ...(search.size ? retrieve(question, { sources: [...search].join(',') }) : [])];
}
