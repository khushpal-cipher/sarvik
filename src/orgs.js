import crypto from 'node:crypto';
import { db, temporary } from './db.js';
import { personId, monthStart, orgSpent } from './ledger.js';
import { KEY_PREFIX } from './brand.js';

// Organisations, built on what was already there: an organisation is a team (keys and people already carry
// one), with its own monthly cap on every call of that team. Its members are the people of that team,
// each with the person budget (people.monthly_cap_usd) the gateway already enforced. Both caps are checked
// together in reserve() under one write lock. Spend shown here is read from the ledger's own rows this month.
const bad = (status, message, code = status === 404 ? 'not_found' : 'invalid_request') => Object.assign(new Error(message), { status, code });
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
export const locked = f => { db.exec('begin immediate'); try { const r = f(); db.exec('commit'); return r; } catch (e) { db.exec('rollback'); throw e; } };
const NAME = /^[\w][\w .@+-]{0,99}$/; // @ and +: a member may be named by their email address, which is how a provider sign-in finds them
const name = (v, what) => { const s = String(v ?? '').trim(); if (!NAME.test(s)) throw bad(400, `${what} must be 1 to 100 letters, digits, spaces or . _ - @ +`); return s; };
const cap = v => {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw bad(400, '"monthly_cap_usd" must be a number of dollars, 0 or more, or null for no cap');
  if (temporary) throw bad(409, 'records are temporary on this host, so it would forget what was spent: a monthly limit needs a host that keeps the database file', 'temporary_records');
  return n;
};
// What a key may do. A key made before rights existed, or without naming any, gets the first two.
export const SCOPES = ['chat', 'usage:own', 'usage:team', 'admin'];
export const scopesOf = s => s ? s.split(',') : SCOPES.slice(0, 2);
const INCLUDES = { admin: ['usage:team', 'usage:own'], 'usage:team': ['usage:own'] }; // admin does not include chat: it spends money
export const allow = (a, scope) => a.scopes.some(s => s === scope || INCLUDES[s]?.includes(scope));
const scopeList = v => {
  const s = [].concat(v ?? []).flatMap(x => String(x).split(',')).map(x => x.trim()).filter(Boolean);
  const bad1 = s.find(x => !SCOPES.includes(x));
  if (bad1) throw bad(400, `unknown right "${bad1}": the rights are ${SCOPES.join(', ')}`);
  return s.length ? SCOPES.filter(x => s.includes(x)).join(',') : null;
};
// A minimum tier (0, 1 or 2) as a number, or null when none was given.
export const tier = (v, what = '"min_tier"') => { if (v == null || v === '') return null; if (!/^[012]$/.test(v)) throw bad(400, `${what} must be 0, 1 or 2`); return Number(v); };
const flag = (v, what) => { if (v != null && typeof v !== 'boolean') throw bad(400, `${what} must be true or false`); return v === true; };
// A new key: returned whole this once, stored as its hash and its first characters, so it can be told apart and revoked.
export function issueKey({ team, personId = null, cap = null, expires = null, scopes = null, minTier = null, noStore = false, cache = null }) {
  scopes = scopeList(scopes); minTier = tier(minTier);
  if (cache != null && cache !== 'exact') throw bad(400, '"cache" must be "exact" or left out');
  if (cache && noStore) throw bad(400, 'a key can keep answers ("cache") or store nothing ("no_store"), not both');
  const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url'), prefix = key.slice(0, KEY_PREFIX.length + 6);
  db.prepare('insert into keys (hash, team, created, monthly_cap_usd, expires_at, person_id, prefix, scopes, min_tier, no_store, cache) values (?,?,?,?,?,?,?,?,?,?,?)')
    .run(sha(key), team, Date.now(), cap, expires, personId, prefix, scopes, minTier, +flag(noStore, '"no_store"'), cache);
  return { key, prefix, scopes: scopesOf(scopes) };
}
// key_id is the start of the hash, the same id the ledger keeps; keys made before prefixes were kept have only that
const KEYS = `select k.prefix, substr(k.hash,1,8) key_id, k.team, p.person, k.created, k.expires_at, k.revoked, k.scopes from keys k left join people p on p.id = k.person_id`;
export const listKeys = team => team == null ? db.prepare(KEYS + ' order by k.created, k.rowid').all() : db.prepare(KEYS + ' where k.team=? order by k.created, k.rowid').all(team);

// POST /api/keys { team, scopes, monthly_cap_usd, min_tier }: a key that belongs to a team and to no person. This is how the
// first admin key is made, with KIF_ADMIN_KEY.
export function createKey(body = {}) {
  const team = name(body.team, 'the team name');
  return { team, ...issueKey({ team, cap: cap(body.monthly_cap_usd), scopes: body.scopes, minTier: body.min_tier, noStore: body.no_store, cache: body.cache }) };
}

// Revokes the one key with this prefix or key_id. Its row and its ledger rows stay; a call already running finishes.
export function revokeKey(id) {
  const rows = db.prepare(KEYS + ' where k.prefix=:id or substr(k.hash,1,8)=:id').all({ id: String(id) });
  if (!rows.length) throw bad(404, 'no key with that prefix or id');
  if (rows.length > 1) throw bad(409, 'more than one key starts like that: use its key_id');
  const revoked = rows[0].revoked ?? Date.now();
  db.prepare('update keys set revoked=? where substr(hash,1,8)=?').run(revoked, rows[0].key_id);
  return { ...rows[0], revoked };
}

// The person of that name now in the team, or a new one. A name whose person was removed gets a fresh id, so the old
// spend, budget and keys stay with the person who left.
export function personFor(team, person) {
  const now = db.prepare('select id from people where team=? and person=? and removed is null').get(team, person);
  if (now) return now.id;
  const base = personId(team, person), id = db.prepare('select 1 from people where id=?').get(base) ? personId(team, `${person}\0${crypto.randomUUID()}`) : base;
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,null,?)').run(id, team, person, Date.now());
  return id;
}

const spend = db.prepare('select count(*) requests, coalesce(sum(actual_usd),0) spent_usd from requests where person_id=? and ts>=?');
const org = t => db.prepare('select team, monthly_cap_usd from orgs where team=?').get(t);

// POST /api/orgs { name, monthly_cap_usd }: creates the organisation, or sets the cap of an existing one.
export function saveOrg(body = {}) {
  const t = name(body.name, 'the organisation name'), c = cap(body.monthly_cap_usd);
  db.prepare('insert into orgs (team, monthly_cap_usd, created) values (?,?,?) on conflict(team) do update set monthly_cap_usd=excluded.monthly_cap_usd').run(t, c, Date.now());
  return getOrg(t);
}

// GET /api/orgs/<name>: the cap, and each member's budget and spend this month from the ledger.
export function getOrg(t) {
  const o = org(t);
  if (!o) throw bad(404, `no organisation ${t}`);
  const start = monthStart();
  const people = db.prepare('select id, person, monthly_cap_usd, removed from people where team=? order by person').all(t).map(p => ({ ...p, ...spend.get(p.id, start) }));
  const sum = list => +list.reduce((s, m) => s + m.spent_usd, 0).toFixed(8);
  const keysOf = db.prepare('select prefix, substr(hash,1,8) key_id, created, revoked, scopes from keys where person_id=? order by created, rowid');
  // people who left are not listed, but what they spent this month still counts against the cap
  const spent = +orgSpent(t).toFixed(8);
  return { name: o.team, monthly_cap_usd: o.monthly_cap_usd, spent_usd: spent, team_keys_spent_usd: +(spent - sum(people)).toFixed(8), removed_spent_usd: sum(people.filter(p => p.removed)),
    members: people.filter(p => !p.removed).map(({ id, removed, ...m }) => ({ ...m, keys: keysOf.all(id).map(k => ({ ...k, scopes: scopesOf(k.scopes) })) })),
    invites: db.prepare(`select substr(hash,1,8) id, person, monthly_cap_usd, created, expires from invites
      where team=? and used is null and withdrawn is null and expires>? order by created, rowid`).all(t, Date.now()) };
}

export const listOrgs = () => db.prepare('select team from orgs order by team').all().map(o => {
  const { name, monthly_cap_usd, spent_usd, members } = getOrg(o.team);
  return { name, monthly_cap_usd, spent_usd, members: members.length };
});

// POST /api/orgs/<name>/members { person, monthly_cap_usd }: adds the member or changes their budget. A member
// without a key gets one, returned this once (only its hash is stored), the same as scripts/keys.js create.
export function addMember(t, body = {}) {
  if (!org(t)) throw bad(404, `no organisation ${t}`);
  const person = name(body.person, 'the member name'), c = cap(body.monthly_cap_usd), id = personFor(t, person);
  db.prepare('update people set monthly_cap_usd=? where id=?').run(c, id);
  const key = db.prepare('select 1 from keys where person_id=? and revoked is null').get(id) ? null : issueKey({ team: t, personId: id }).key;
  return { organisation: t, person, monthly_cap_usd: c, ...spend.get(id, monthStart()), key };
}

// POST /api/orgs/<name>/invites { person, monthly_cap_usd }: a link, valid 7 days and good once. Whoever opens it gets
// the key, so the admin never sees it. The token sits after the # and so never reaches a server log.
const member = (t, person) => db.prepare('select 1 from people where team=? and person=? and removed is null').get(t, person);
export function invite(t, body = {}) {
  if (!org(t)) throw bad(404, `no organisation ${t}`);
  const person = name(body.person, 'the member name'), c = cap(body.monthly_cap_usd), token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  if (member(t, person)) throw bad(409, `${person} is already a member of ${t}`);
  db.prepare('insert into invites (hash, team, person, monthly_cap_usd, created, expires) values (?,?,?,?,?,?)').run(sha(token), t, person, c, now, now + 7 * 864e5);
  return { id: sha(token).slice(0, 8), organisation: t, person, monthly_cap_usd: c, expires: now + 7 * 864e5, path: '/join#' + token };
}
export function withdrawInvite(t, id) {
  const { changes } = db.prepare('update invites set withdrawn=? where team=? and substr(hash,1,8)=? and used is null and withdrawn is null').run(Date.now(), t, id);
  if (!changes) throw bad(404, 'no open invite with that id');
  return { id, organisation: t, withdrawn: true };
}
// POST /api/join { token }: the member and their key, made in one transaction with marking the link used.
export const join = (body = {}) => locked(() => {
  const now = Date.now(), i = db.prepare('select * from invites where hash=?').get(sha(String(body.token ?? '')));
  if (!i) throw bad(404, 'this is not an invite link: check that you copied all of it');
  if (i.used) throw bad(410, 'this invite was already used: ask for a new one', 'invite_used');
  if (i.withdrawn) throw bad(410, 'this invite was withdrawn: ask for a new one', 'invite_withdrawn');
  if (i.expires <= now) throw bad(410, 'this invite has expired: ask for a new one', 'invite_expired');
  if (member(i.team, i.person)) throw bad(409, `${i.person} is already a member of ${i.team}`);
  db.prepare('update invites set used=? where hash=?').run(now, i.hash);
  const personId = personFor(i.team, i.person);
  db.prepare('update people set monthly_cap_usd=? where id=?').run(i.monthly_cap_usd, personId);
  return { organisation: i.team, person: i.person, monthly_cap_usd: i.monthly_cap_usd, key: issueKey({ team: i.team, personId }).key };
});

// DELETE /api/orgs/<name>/members/<person>: the person is marked removed and all their keys are revoked, in one
// transaction. Their ledger rows stay under their id, so the organisation's spend does not change.
export function removeMember(t, person) {
  if (!org(t)) throw bad(404, `no organisation ${t}`);
  const p = db.prepare('select id from people where team=? and person=? and removed is null').get(t, person), now = Date.now();
  if (!p) throw bad(404, `no member ${person} in ${t}`);
  return locked(() => {
    db.prepare('update people set removed=? where id=?').run(now, p.id);
    const { changes } = db.prepare('update keys set revoked=? where person_id=? and revoked is null').run(now, p.id);
    return { organisation: t, person, removed: now, keys_revoked: Number(changes) };
  });
}
