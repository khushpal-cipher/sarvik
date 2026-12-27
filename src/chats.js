import { db } from './db.js';
import { teamId } from './ledger.js';
import { costByTag } from './status.js';

// Saved chats: one row per chat, per team, in the ledger file. The chat page makes the id when a chat starts and saves
// after every reply, so a new chat is always a new row and never overwrites an older one. A chat's cost is not stored
// here: it is read from the ledger rows tagged feature=<chat id>, the same figure the page shows while chatting.
const bad = (status, message) => Object.assign(new Error(message), { status, code: status === 404 ? 'not_found' : 'invalid_request' });
const ID = /^chat-[\w-]{1,40}$/;
const MAX_MESSAGES_BYTES = 2_000_000;
export const titleOf = messages => {
  const first = messages.find(m => m.role === 'user')?.content;
  const t = (typeof first === 'string' ? first : '').replace(/\s+/g, ' ').trim();
  return t ? (t.length > 60 ? t.slice(0, 59) + '…' : t) : 'New chat';
};
const cost = (team, id) => {
  const t = costByTag(db, { team: teamId(team), tags: ['feature=' + id] })[0];
  return { requests: t?.requests ?? 0, cost_usd: t?.cost_usd ?? 0 };
};
const row = db.prepare('select id, team, title, created, updated, messages, files, key_ids, project from chats where id=?');

// PUT /api/chats/<id>: create the chat on its first save, then update it. Another team's id is a 404, never an overwrite.
// key_ids: every key that saved it, the one that started it first (null when that is not known).
export function saveChat(team, id, { messages, files = [], title, project } = {}, keyId = null) {
  if (!ID.test(id)) throw bad(400, 'a chat id is "chat-" and up to 40 letters, digits, _ or -');
  if (!Array.isArray(messages)) throw bad(400, '"messages" must be an array');
  if (!Array.isArray(files) || files.some(f => typeof f !== 'string')) throw bad(400, '"files" must be an array of source names');
  if (project != null && !/^project-[\w-]{1,40}$/.test(project)) throw bad(400, '"project" is "project-" and up to 40 letters, digits, _ or -');
  const json = JSON.stringify(messages);
  if (json.length > MAX_MESSAGES_BYTES) throw bad(413, `a saved chat is limited to ${MAX_MESSAGES_BYTES} bytes of messages`);
  const old = row.get(id), now = Date.now(), t = teamId(team);
  if (old && old.team !== t) throw bad(404, `no chat ${id}`);
  const name = typeof title === 'string' && title.trim() ? title.trim().slice(0, 100) : old?.title && old.title !== 'New chat' ? old.title : titleOf(messages);
  const keys = JSON.stringify([...new Set([...(old ? JSON.parse(old.key_ids ?? '[null]') : []), keyId])]);
  if (old) db.prepare('update chats set title=?, updated=?, messages=?, files=?, key_ids=?, project=? where id=?').run(name, now, json, JSON.stringify(files), keys, project ?? old.project, id);
  else db.prepare('insert into chats (id, team, title, created, updated, messages, files, key_ids, project) values (?,?,?,?,?,?,?,?,?)').run(id, t, name, now, now, json, JSON.stringify(files), keys, project ?? null);
  return { id, title: name, created: old?.created ?? now, updated: now, ...cost(team, id) };
}

// GET /api/chats: this team's chats, newest first, each with its request count and cost from the ledger.
export const listChats = team => db.prepare('select id, title, created, updated, project from chats where team=? order by updated desc, rowid desc limit 200')
  .all(teamId(team)).map(c => ({ ...c, ...cost(team, c.id) }));

// GET /api/chats/<id>: one chat with its messages, its attached files and its cost.
export function getChat(team, id) {
  const c = ID.test(id) && row.get(id);
  if (!c || c.team !== teamId(team)) throw bad(404, `no chat ${id}`);
  return { id: c.id, title: c.title, created: c.created, updated: c.updated, messages: JSON.parse(c.messages), files: JSON.parse(c.files), project: c.project, ...cost(team, id) };
}

// The summary of a long chat's old turns, kept with the chat (compress.js). Nothing is kept for a chat that was never saved.
export const getSummary = (team, id) => { const r = db.prepare('select summary from chats where id=? and team=?').get(id, teamId(team)); return r?.summary ? JSON.parse(r.summary) : null; };
export const keepSummary = (team, id, summary) => { db.prepare('update chats set summary=? where id=? and team=?').run(JSON.stringify(summary), id, teamId(team)); };
