// Documents the gateway makes (src/tools/): kept for 15 minutes, then deleted. The link holds 128 random bits, and it still
// opens only with the key that made the document, or another key of the same person: a link that leaks opens nothing.
import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { teamId } from './ledger.js';

export const LIFE_MS = 15 * 60_000, MAX_LIVE = 100; // documents one key can have at a time
db.exec(`create table if not exists made (id text primary key, team text not null, key_id text not null, person_id text, name text not null,
  type text not null, body blob not null, created integer not null, expires integer not null);
create index if not exists made_key on made (key_id);`);
const TYPES = { pdf: 'application/pdf', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
const bad = (status, message, code) => Object.assign(new Error(message), { status, code });

// A plain ASCII file name from a title: it goes into a header and onto someone's disk
export const fileName = (title, ext) => (title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'document') + '.' + ext;
export const clean = (now = Date.now()) => db.prepare('delete from made where expires<=?').run(now);

export function keep(a, { title, ext, body }, now = Date.now()) {
  if (a.noStore) throw bad(403, 'this key stores nothing (no-store), and a document has to be kept for 15 minutes to be fetched', 'permission_denied');
  clean(now);
  if (db.prepare('select count(*) n from made where key_id=?').get(a.keyId).n >= MAX_LIVE) throw bad(429, `this key already has ${MAX_LIVE} documents waiting: each one goes 15 minutes after it was made`, 'rate_limited');
  const id = 'doc_' + randomBytes(16).toString('hex'), name = fileName(title, ext), expires = now + LIFE_MS;
  db.prepare('insert into made (id, team, key_id, person_id, name, type, body, created, expires) values (?,?,?,?,?,?,?,?,?)').run(id, teamId(a.team), a.keyId, a.personId ?? null, name, TYPES[ext], body, now, expires);
  return { name, path: '/v1/documents/' + id, bytes: body.length, expires_at: new Date(expires).toISOString() };
}

// One answer for a wrong id, an old link and somebody else's document, so none of them can be told apart
export function open(a, id, now = Date.now()) {
  const d = db.prepare('select * from made where id=? and expires>?').get(String(id), now);
  if (!d || (d.key_id !== a.keyId && !(a.personId && d.person_id === a.personId))) throw bad(404, 'no such document for this key: a link works for 15 minutes, with the key that made it', 'not_found');
  return d;
}
