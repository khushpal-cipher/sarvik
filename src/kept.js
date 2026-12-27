// What a person keeps here for their agents and for the chat page. All of it is named texts with one owner: the
// person the key belongs to, or the key itself when it belongs to no person. Nobody else's key can list, read or change them.
import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { teamId } from './ledger.js';

db.exec(`create table if not exists kept (id integer primary key, team text not null, owner text not null, key_id text not null, person_id text,
  kind text not null, name text not null, about text, body text not null, created integer not null, updated integer not null, unique (owner, kind, name));`);

const KB = 1024, TITLE = { name: /^(?!\s)[^\x00-\x1f\x7f]{1,80}$/, says: '1 to 80 characters' };
export const KINDS = { // the longest text of one, and how many one owner can have
  file: { max: 256 * KB, count: 200, name: /^(?!.*(^|\/)\.{1,2}(\/|$))[\w][\w .()\/-]{0,199}$/, says: '1 to 200 letters, digits, spaces or . _ - ( ) /, such as notes/plan.md' },
  memory: { max: 2 * KB, count: 200 },
  skill: { max: 64 * KB, count: 100, name: /^[a-z0-9][a-z0-9-]{0,63}$/, says: '1 to 64 small letters, digits or -' },
  // the chat page's own (public/assets/chat-setup.js), reached through /api/kept and not offered to a model as a tool
  instructions: { max: 8 * KB, count: 1, name: /^standing$/, says: '"standing"' },
  project: { max: 32 * KB, count: 50, ...TITLE }, assistant: { max: 16 * KB, count: 50, ...TITLE },
  image: { max: 4096 * KB, count: 50, name: /^img-[a-z0-9]{1,40}$/, says: '"img-" with letters and digits' }, // a picture as base64 (src/images.js)
  example: { max: 64 * KB, count: 500, name: /^ex-[a-z0-9]{1,40}$/, says: '"ex-" with letters and digits' }, // a question and answer its owner gave for tuning a model (scripts/tune-export.mjs)
  workflow: { max: 16 * KB, count: 50, ...TITLE }, prompt: { max: 16 * KB, count: 200, ...TITLE },
};
const bad = (status, message, code = 'invalid_request') => Object.assign(new Error(message), { status, code });
const owner = a => a.personId ?? 'k_' + a.keyId;
const one = db.prepare('select * from kept where owner=? and kind=? and name=?');
const iso = r => ({ created: new Date(r.created).toISOString(), updated: new Date(r.updated).toISOString() });
const checkName = (kind, name) => { const k = KINDS[kind]; if (typeof name !== 'string' || (k.name && !k.name.test(name))) throw bad(400, `the name of a ${kind} is ${k.says ?? 'its id'}`); return name; };

// Writes one. A memory gets its own id; a file or skill of the same name is replaced only when replace is set.
export function put(a, kind, { name, about = null, body, replace = false }, now = Date.now()) {
  if (a.noStore) throw bad(403, 'this key stores nothing (no-store)', 'permission_denied');
  const k = KINDS[kind], o = owner(a);
  if (typeof body !== 'string' || !body.trim()) throw bad(400, `a ${kind} needs some text`);
  if (body.includes('\0')) throw bad(400, `a ${kind} is text: it cannot hold binary data`);
  if (Buffer.byteLength(body) > k.max) throw bad(413, `a ${kind} can be ${k.max} bytes at most, and this is ${Buffer.byteLength(body)}`, 'payload_too_large');
  if (about != null && (typeof about !== 'string' || about.length > 500)) throw bad(400, 'the description is text of 500 characters at most');
  const same = kind === 'memory' && db.prepare('select * from kept where owner=? and kind=? and body=?').get(o, kind, body);
  if (same) return { name: same.name, bytes: Buffer.byteLength(body), replaced: false, ...iso(same) }; // told the same thing twice: remembered once
  const id = kind === 'memory' ? 'mem_' + randomBytes(6).toString('hex') : checkName(kind, name), old = one.get(o, kind, id);
  if (old && !replace) throw bad(409, `there is a ${kind} called "${id}" already: set replace to true to write over it`, 'conflict');
  if (!old && db.prepare('select count(*) n from kept where owner=? and kind=?').get(o, kind).n >= k.count) throw bad(429, `${k.count} is the most of one kind (${kind}) you can keep: delete one first`, 'quota_exceeded');
  if (old) db.prepare('update kept set about=?, body=?, updated=?, key_id=? where id=?').run(about ?? old.about, body, now, a.keyId, old.id);
  else db.prepare('insert into kept (team, owner, key_id, person_id, kind, name, about, body, created, updated) values (?,?,?,?,?,?,?,?,?,?)').run(teamId(a.team), o, a.keyId, a.personId ?? null, kind, id, about, body, now, now);
  return { name: id, bytes: Buffer.byteLength(body), replaced: !!old, ...iso({ created: old?.created ?? now, updated: now }) };
}

const LONG = ['file', 'skill', 'image', 'example'];
// All of one kind, newest change first. A file, a skill or a picture comes with its size only; the rest are short and come with their text.
export const list = (a, kind) => db.prepare(`select name, about, ${LONG.includes(kind) ? 'null' : 'body'} body, length(cast(body as blob)) bytes, created, updated from kept where owner=? and kind=? order by updated desc, id desc`).all(owner(a), kind)
  .map(({ body, about, bytes, ...r }) => ({ name: r.name, ...(about && { description: about }), ...(LONG.includes(kind) ? { bytes } : { text: body }), ...iso(r) }));

export function get(a, kind, name) {
  const r = one.get(owner(a), kind, checkName(kind, name));
  if (!r) throw bad(404, `you have no ${kind} called "${name}"`, 'not_found');
  return { name: r.name, ...(r.about && { description: r.about }), text: r.body, ...iso(r) };
}

export function drop(a, kind, name) {
  if (!db.prepare('delete from kept where owner=? and kind=? and name=?').run(owner(a), kind, checkName(kind, name)).changes) throw bad(404, `you have no ${kind} called "${name}"`, 'not_found');
  return { deleted: name };
}
