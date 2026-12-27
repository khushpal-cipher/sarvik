import { ingest, currentVersions, retrieve as byMeaning, claim, ownerRow } from './ingest.js';
import { db } from './db.js';

// The one interface every knowledge source implements. An adapter is a plain object:
//
//   type                              the source type named in sources.json ("gdocs", "s3", ...)
//   connect(config, { env })    req.  check the config and credentials and build the client; throws, before any
//                                     call, with what to create when something is missing. Returns a connection.
//   list(conn)                  req.  every item the source holds now: [{ ext_id, version?, ...what fetch needs }]
//   fetch(conn, item)           opt.  the item's text: { ext_id, title, content, version } (or an array of them).
//                                     Default: the listed item itself, for sources whose listing already has the text.
//   version(item)               opt.  the cheap version id from the listing, or null when the source has none.
//                                     Same as the stored current version -> the item is kept and never fetched.
//                                     Default: item.version.
//   retrieve(name, question, o) opt.  current documents of the source `name` close in meaning to the question.
//                                     Default: the shared embedding search, limited to that source.
//   allowed(name, who)          opt.  may this person ({ team, person }) read the source `name`? Default: the
//                                     source's access list from its config (see allowedByAccess).
//
// Versioning is not the adapter's job: sync() hands the full current set to ingest(), which keeps the rules every
// source shares (a changed text is a new version, the old one loses its text and index entry, a missing item is
// superseded). An adapter only says what exists, what changed cheaply, and how to read it.
export const source = a => ({
  fetch: (conn, item) => item,
  version: item => item.version ?? null,
  retrieve: (name, question, o = {}) => byMeaning(question, { ...o, sources: name }),
  allowed: allowedByAccess,
  ...a,
});

// The access list a source config may carry: { "teams": ["<team>"], "people": [{ "team": "<team>", "person": "<name>" }] }.
// A listed team lets every key of that team read; a listed person lets only that person's keys read. A source whose
// config has no access list is closed to everyone until one is set, the same as a name with no recorded owner.
export function allowedByAccess(name, who = {}) {
  const row = ownerRow(name);
  if (!row || row.access == null) return false;
  const { teams = [], people = [] } = JSON.parse(row.access);
  return teams.includes(who.team) || (who.person != null && people.some(p => p.team === who.team && p.person === who.person));
}

// Which adapter owns a source name, from the row its sync recorded: adapters synced in this process first, then the
// built-in types (loaded only when asked for). Fixture-only types are checked by their access list. null: no owner.
const synced = new Map();
export const BUILT_IN = { gdocs: () => import('./connectors/gdocs.js'), gsheets: () => import('./connectors/gsheets.js'), s3: () => import('./connectors/s3.js') };
const FIXTURE_ONLY = new Set(['postgres', 'mongo']);
export async function ownerOf(name) {
  const row = ownerRow(name);
  if (!row) return null;
  if (synced.has(row.type)) return synced.get(row.type);
  if (BUILT_IN[row.type]) return source((await BUILT_IN[row.type]()).default);
  if (FIXTURE_ONLY.has(row.type)) return source({ type: row.type });
  return null;
}

// The source names a person may read, each asked of its owner; a name with no owner is denied.
export async function readable(names, who) {
  const out = [];
  for (const n of names) if ((await ownerOf(n))?.allowed(n, who) === true) out.push(n);
  return out;
}

// One full sync of one configured source: connect, list, fetch what the cheap version says changed, ingest.
export async function sync(adapter, config, { env = process.env } = {}) {
  const a = source(adapter);
  // ownership and access are recorded first, so a tightened access list holds even if this sync then fails
  if (adapter.type) { claim(config.name, adapter.type, config.access, config.keyId); synced.set(adapter.type, a); }
  const conn = await a.connect(config, { env });
  const known = currentVersions(config.name), docs = [];
  for (const item of await a.list(conn)) {
    const v = a.version(item);
    if (v && known.get(String(item.ext_id)) === v) docs.push({ ext_id: item.ext_id, unchanged: true });
    else docs.push(...[].concat(await a.fetch(conn, item)));
  }
  return ingest(config.name, docs);
}

// Every current document of one source with its text, unranked (score null): for sources whose documents are
// always sent whole, such as a file attached in the chat.
const whole = db.prepare('select id, source, ext_id, version, title, content from documents where source=? and superseded is null and content is not null');
export const allOf = name => whole.all(name).map(d => ({ ...d, score: null }));

// The shared sources this person may read, for connections_list. Files attached in a chat are not among them.
export async function connections(who) {
  const rows = db.prepare(`select s.name, s.type, s.updated, (select count(*) from documents d where d.source=s.name and d.superseded is null) documents
    from sources s where s.type <> 'upload' order by s.name`).all();
  const ok = who.scopes?.includes('admin') ? rows.map(r => r.name) : await readable(rows.map(r => r.name), who);
  return rows.filter(r => ok.includes(r.name)).map(r => ({ ...r, updated: new Date(r.updated).toISOString() }));
}
