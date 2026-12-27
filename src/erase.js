import { db } from './db.js';
import { teamId } from './ledger.js';
import { locked } from './orgs.js';
import { uploadPrefix } from './uploads.js';
import './billing.js';
import './made.js'; // makes its table
import './kept.js';
import './remote.js';

// Export and delete, for a whole organisation or one person, from one list of tables, so nothing is in one and not in
// the other. What belongs to a person is what their keys wrote. Ledger rows are not deleted: bills must still add up, so
// they keep the model, tokens and amounts and lose everything about who asked and what.
const KEYS = '(select value from json_each(:keys))', UP = c => `substr(${c}, 1, length(:prefix)) = :prefix`;
const BLANK = `person_id=null, key_id=null, session_id=null, correlation_id=null, tags='{}', features=null, sources=null, tool_trail=null,
  requested_model=null, route_reason=null, gates='{}', tier_path='[]'`;
const TABLES = {
  chats: { team: 'team=:tid', person: `json_extract(key_ids, '$[0]') in ${KEYS}` },
  documents: { team: UP('source'), person: `source in (select name from sources where key_id in ${KEYS})`, hide: ['embed', 'embedder'] }, // before sources
  sources: { team: UP('name'), person: `key_id in ${KEYS}` },
  answers: { team: 'team=:tid', person: `key_id in ${KEYS}`, hide: ['key', 'question', 'numbers', 'embed', 'embedder'] },
  idempotency: { team: 'team=:team', person: `key_id in ${KEYS}`, hide: ['hash', 'process'] },
  feedback: { team: 'request in (select id from requests where team=:tid)', person: `key_id in ${KEYS} or request in (select id from requests where person_id=:pid or key_id in ${KEYS})` },
  jobs: { team: 'team=:tid', person: `key_id in ${KEYS}` },
  made: { team: 'team=:tid', person: `person_id=:pid or key_id in ${KEYS}` },
  kept: { team: 'team=:tid', person: `person_id=:pid or key_id in ${KEYS}` },
  mcp_servers: { team: 'team=:tid', person: `person_id=:pid or key_id in ${KEYS}`, hide: ['sealed'] },
  requests: { team: 'team=:tid', person: `person_id=:pid or key_id in ${KEYS}`, blank: BLANK },
  reservations: { team: 'team=:tid', person: `person_id=:pid or key_id in ${KEYS}`, blank: `person_id='', key_id=null` }, // a running call's hold still counts for the organisation
  rate: { team: `id=:tid or id in (select 'k_' || value from json_each(:keys)) or id in (select id from people where team=:team)`, person: `id=:pid or id in (select 'k_' || value from json_each(:keys))` }, // before people
  invites: { team: 'team=:team', person: 'team=:team and person=:person', hide: ['hash'] },
  provider_keys: { team: 'team=:team', hide: ['sealed'] },
  people: { team: 'team=:team', person: 'id=:pid' },
  keys: { team: 'team=:team', person: 'person_id=:pid', hide: ['hash'], also: 'substr(hash,1,8) key_id' },
  accounts: { team: 'team=:team' },
  topups: { team: 'team=:tid' },
  plan_terms: { team: 'team=:tid', keep: true }, // like the ledger rows: amounts under a hash, so bills still add up
  credits: { team: 'team=:tid', keep: true },
  statements: { team: 'team=:tid', keep: true }, // as they were sent, names and all
  orgs: { team: 'team=:team' },
};
const JSON_COLS = new Set(['messages', 'files', 'summary', 'key_ids', 'tags', 'tier_path', 'gates', 'features', 'attempts', 'sources', 'tool_trail', 'compression', 'response', 'result', 'access', 'buyer']);

// A call that was running when its key was erased must not write the text back. The database itself sees to it, for every
// process on the file: what an erased key inserts is removed again, and its ledger row keeps the amounts only. The ids are
// kept for a day (expire() in semcache.js). A changed trigger needs a new name.
db.exec(`create table if not exists erased (key_id text primary key, created integer not null);
create trigger if not exists erased_requests_1 after insert on requests when new.key_id in (select key_id from erased) begin update requests set ${BLANK} where id=new.id; end;
create trigger if not exists erased_chats_1 after insert on chats when json_extract(new.key_ids, '$[0]') in (select key_id from erased) begin delete from chats where id=new.id; end;
create trigger if not exists erased_answers_1 after insert on answers when new.key_id in (select key_id from erased) begin delete from answers where id=new.id; end;
create trigger if not exists erased_idempotency_1 after insert on idempotency when new.key_id in (select key_id from erased) begin delete from idempotency where team=new.team and key=new.key; end;
create trigger if not exists erased_feedback_1 after insert on feedback when new.key_id in (select key_id from erased) begin delete from feedback where request=new.request and key_id=new.key_id; end;
create trigger if not exists erased_jobs_1 after insert on jobs when new.key_id in (select key_id from erased) begin delete from jobs where team=new.team and job=new.job; end;
create trigger if not exists erased_made_1 after insert on made when new.key_id in (select key_id from erased) begin delete from made where id=new.id; end;
create trigger if not exists erased_kept_1 after insert on kept when new.key_id in (select key_id from erased) begin delete from kept where id=new.id; end;
create trigger if not exists erased_mcp_servers_1 after insert on mcp_servers when new.key_id in (select key_id from erased) begin delete from mcp_servers where id=new.id; end;
create trigger if not exists erased_sources_1 after insert on sources when new.key_id in (select key_id from erased) begin delete from sources where name=new.name; end;
create trigger if not exists erased_documents_1 after insert on documents when new.source like 'upload/%' and not exists (select 1 from sources where name=new.source) begin delete from documents where id=new.id; end;`);

const bad = (status, message) => Object.assign(new Error(message), { status, code: status === 404 ? 'not_found' : 'invalid_request' });
const query = (sql, s) => { const q = db.prepare(sql); q.setAllowUnknownNamedParameters(true); return { all: () => q.all(s), get: () => q.get(s), run: () => Number(q.run(s).changes) }; };
const list = s => Object.entries(TABLES).filter(([, t]) => t[s.kind]).map(([name, t]) => ({ name, ...t, where: t[s.kind] }));

// Whose data: a team, or one person of it, by name or by id. Two people can have had the same name (one left, one joined).
function scope({ team, person = null, id = null }) {
  const kind = person == null && id == null ? 'team' : 'person';
  const people = kind === 'person' ? db.prepare('select id, person, removed from people where team=:team and (id=:id or (:id is null and (person=:person or id=:person)))').all({ team, person, id }) : [];
  if (kind === 'person' && !people.length) throw bad(404, `no person ${person ?? id} in ${team}`);
  if (people.length > 1) throw bad(409, `${people.length} people in ${team} have had the name ${person}: use one of their ids instead, ${people.map(p => p.id + (p.removed ? ' (removed)' : '')).join(' or ')}`);
  const p = people[0], keys = db.prepare(`select substr(hash,1,8) id from keys where ${p ? 'person_id' : 'team'}=?`).all(p ? p.id : team).map(k => k.id);
  return { kind, team, tid: teamId(team), prefix: uploadPrefix(team), person: p?.person ?? null, pid: p?.id ?? null, keys: JSON.stringify(keys) };
}

const counts = s => Object.fromEntries(list(s).map(t => [t.name, query(`select count(*) n from ${t.name} where ${t.where}`, s).get().n]));

// The lists that say who may read a shared source hold team names and people's names too.
function access(s, write) {
  let n = 0;
  for (const r of db.prepare('select name, access from sources where access is not null').all()) {
    const a = JSON.parse(r.access), was = JSON.stringify(a);
    if (s.kind === 'team' && a.teams) a.teams = a.teams.filter(t => t !== s.team);
    if (a.people) a.people = a.people.filter(p => p.team !== s.team || (s.kind === 'person' && p.person !== s.person));
    if (JSON.stringify(a) === was) continue;
    n++;
    if (write) db.prepare('update sources set access=? where name=?').run(JSON.stringify(a), r.name);
  }
  return n;
}

// What a person's own list cannot show: chats someone else started and they wrote in, and what was stored before the
// key was kept next to it. Both go only with the whole organisation, so they are named, never passed over.
const notCovered = s => s.kind === 'team' ? {} : {
  chats_started_by_others: query(`select count(*) n from chats where team=:tid and json_extract(key_ids,'$[0]') not in ${KEYS} and exists (select 1 from json_each(key_ids) where value in ${KEYS})`, s).get().n,
  chats_without_a_name: query(`select count(*) n from chats where team=:tid and json_extract(key_ids,'$[0]') is null`, s).get().n,
  files_without_a_name: query(`select count(distinct source) n from documents where ${UP('source')} and source not in (select name from sources where key_id is not null)`, s).get().n,
  answers_without_a_name: query('select (select count(*) from answers where team=:tid and key_id is null) + (select count(*) from idempotency where team=:team and key_id is null) n', s).get().n,
};

// Everything stored about them, as one JSON object. Never a key's hash, an invite's hash or a sealed provider key.
// shortcut: built in memory; stream it table by table once one organisation holds hundreds of MB
export function exportData(who) {
  return locked(() => {
    const s = scope(who), tables = {};
    for (const t of list(s)) tables[t.name] = query(`select *${t.also ? ', ' + t.also : ''} from ${t.name} where ${t.where}`, s).all().map(r => Object.fromEntries(Object.entries(r)
      .filter(([c]) => !t.hide?.includes(c)).map(([c, v]) => [c, JSON_COLS.has(c) && typeof v === 'string' ? JSON.parse(v) : v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v])));
    if (!Object.values(tables).some(r => r.length)) throw bad(404, `nothing is stored for ${s.team}`);
    return { exported: new Date().toISOString(), organisation: s.team, ...(s.person && { person: s.person }), not_covered: notCovered(s), tables };
  });
}

// Without confirm: only counts. With confirm, which must be the exact name: all of it, in one transaction, or none of it.
export function erase(who, confirm) {
  return locked(() => {
    const s = scope(who), name = s.person ?? s.team, rows = counts(s), lists = access(s, false);
    if (!lists && !Object.values(rows).some(Boolean)) throw bad(404, `nothing is stored for ${name}`);
    const { requests, reservations, ...rest } = rows, kept = list(s).filter(t => t.keep).map(t => t.name);
    const deleted = Object.fromEntries(Object.entries(rest).filter(([t]) => !kept.includes(t)));
    const out = { organisation: s.team, ...(s.person && { person: s.person }), deleted: { ...deleted, access_lists: lists }, ledger_rows_kept_without_names: requests, ...(kept.length && { billing_rows_kept: Object.fromEntries(kept.map(t => [t, rows[t]])) }), not_covered: notCovered(s),
      not_reached: 'copies made with scripts/backup.mjs, files you exported, what a model provider kept, and names in sources.json' };
    if (confirm == null) return { dry_run: true, ...out, to_erase: `send the same request with {"confirm": ${JSON.stringify(name)}}: it cannot be undone` };
    if (confirm !== name) throw bad(400, `"confirm" must be exactly ${JSON.stringify(name)}: nothing was erased`);
    db.prepare('insert or ignore into erased (key_id, created) select value, ? from json_each(?)').run(Date.now(), s.keys);
    access(s, true);
    for (const t of list(s)) if (!t.keep) query(t.blank ? `update ${t.name} set ${t.blank} where ${t.where}` : `delete from ${t.name} where ${t.where}`, s).run();
    return { dry_run: false, ...out };
  });
}
