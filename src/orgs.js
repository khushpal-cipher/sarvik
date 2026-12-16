import crypto from 'node:crypto';
import { db } from './db.js';
import { personId, monthStart } from './ledger.js';
import { KEY_PREFIX } from './brand.js';

// Organisations, built on what was already there: an organisation is a team (keys and people already carry
// one), with its own monthly cap on the sum of its members' spend. Its members are the people of that team,
// each with the person budget (people.monthly_cap_usd) the gateway already enforced. Both caps are checked
// together in reserve() under one write lock. Spend shown here is read from the ledger's own rows this month.
const bad = (status, message) => Object.assign(new Error(message), { status, code: status === 404 ? 'not_found' : 'invalid_request' });
const NAME = /^[\w][\w .-]{0,99}$/;
const name = (v, what) => { const s = String(v ?? '').trim(); if (!NAME.test(s)) throw bad(400, `${what} must be 1 to 100 letters, digits, spaces or . _ -`); return s; };
const cap = v => {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw bad(400, '"monthly_cap_usd" must be a number of dollars, 0 or more, or null for no cap');
  return n;
};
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
  const members = db.prepare('select id, person, monthly_cap_usd from people where team=? order by person').all(t)
    .map(p => ({ person: p.person, monthly_cap_usd: p.monthly_cap_usd, ...spend.get(p.id, start) }));
  return { name: o.team, monthly_cap_usd: o.monthly_cap_usd, spent_usd: +members.reduce((s, m) => s + m.spent_usd, 0).toFixed(8), members };
}

export const listOrgs = () => db.prepare('select team from orgs order by team').all().map(o => {
  const { name, monthly_cap_usd, spent_usd, members } = getOrg(o.team);
  return { name, monthly_cap_usd, spent_usd, members: members.length };
});

// POST /api/orgs/<name>/members { person, monthly_cap_usd }: adds the member or changes their budget. A member
// without a key gets one, returned this once (only its hash is stored), the same as scripts/keys.js create.
export function addMember(t, body = {}) {
  if (!org(t)) throw bad(404, `no organisation ${t}`);
  const person = name(body.person, 'the member name'), c = cap(body.monthly_cap_usd), id = personId(t, person);
  db.prepare('insert into people (id, team, person, monthly_cap_usd, created) values (?,?,?,?,?) on conflict(id) do update set monthly_cap_usd=excluded.monthly_cap_usd')
    .run(id, t, person, c, Date.now());
  let key = null;
  if (!db.prepare('select 1 from keys where person_id=?').get(id)) {
    key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
    db.prepare('insert into keys (hash, team, created, person_id) values (?,?,?,?)').run(crypto.createHash('sha256').update(key).digest('hex'), t, Date.now(), id);
  }
  return { organisation: t, person, monthly_cap_usd: c, ...spend.get(id, monthStart()), key };
}
