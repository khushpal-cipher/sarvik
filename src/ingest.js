import { createHash } from 'node:crypto';
import { SLUG } from './brand.js';
import { readFileSync } from 'node:fs';
import { db } from './db.js';
import { embedder } from './embed.js';

// Versioned document store. One row per version. The current version of a document has superseded = null;
// an older version keeps its row (source, id, version, hash, times) but loses its text and its index entry,
// so nothing can retrieve it again. A document missing from a full sync of its source is superseded too.
const sha = s => createHash('sha256').update(s).digest('hex');
const cur = db.prepare('select id, hash, version from documents where source=? and ext_id=? and superseded is null');
const drop = db.prepare('update documents set superseded=?, superseded_reason=?, content=null, embed=null where id=?');
const add = db.prepare(`insert into documents (source, ext_id, version, hash, title, content, embed, embedder, ingested)
  values (?,?,?,?,?,?,?,?,?)`);
const docText = d => `${d.title ?? ''}\n${d.content}`;

// Ownership: every sync records which source type owns the source name and its access list from the config,
// so the gateway can ask that source, per person, whether a document may be read. A name with no row has no owner.
const ACCESS_KEYS = ['teams', 'people'];
export function claim(name, type, access, keyId = null) {
  if (access != null && (typeof access !== 'object' || Array.isArray(access) || Object.keys(access).some(k => !ACCESS_KEYS.includes(k))
    || (access.teams != null && !(Array.isArray(access.teams) && access.teams.every(t => typeof t === 'string')))
    || (access.people != null && !(Array.isArray(access.people) && access.people.every(p => typeof p?.team === 'string' && typeof p?.person === 'string')))))
    throw new Error(`source "${name}": "access" must be { "teams": ["<team>"], "people": [{ "team": "<team>", "person": "<name>" }] }`);
  db.prepare('insert into sources (name, type, access, updated, key_id) values (?,?,?,?,?) on conflict(name) do update set type=excluded.type, access=excluded.access, updated=excluded.updated, key_id=excluded.key_id')
    .run(name, type, access == null ? null : JSON.stringify(access), Date.now(), keyId);
}
export const ownerRow = name => db.prepare('select name, type, access from sources where name=?').get(name) ?? null;

// docs: [{ ext_id, title, content, version? }] is the full current set of one source. A connector that saw the
// same version as currentVersions() sends { ext_id, unchanged: true } instead of the text: kept as is, not refetched.
export function ingest(source, docs, now = Date.now()) {
  const n = { added: 0, updated: 0, unchanged: 0, removed: 0 };
  db.exec('begin immediate');
  try {
    const seen = new Set();
    for (const d of docs) {
      if (d.unchanged) { if (!seen.has(String(d.ext_id)) && cur.get(source, String(d.ext_id))) { seen.add(String(d.ext_id)); n.unchanged++; } continue; }
      const ext = String(d.ext_id), content = String(d.content ?? '').trim();
      if (!content || seen.has(ext)) continue;
      seen.add(ext);
      const hash = sha(content), old = cur.get(source, ext);
      if (old?.hash === hash) { n.unchanged++; continue; }
      if (old) drop.run(now, 'replaced by a newer version', old.id);
      const e = embedder();
      add.run(source, ext, String(d.version ?? hash.slice(0, 12)), hash, String(d.title ?? ext).slice(0, 300), content,
        JSON.stringify(e.vec(docText({ title: d.title, content }))), e.name, now);
      n[old ? 'updated' : 'added']++;
    }
    for (const r of db.prepare('select id, ext_id from documents where source=? and superseded is null').all(source))
      if (!seen.has(r.ext_id)) { drop.run(now, 'removed at source', r.id); n.removed++; }
    db.exec('commit');
  } catch (e) { db.exec('rollback'); throw e; }
  return n;
}

// ext_id -> version of every current document of one source: what a connector compares its cheap check against.
export const currentVersions = source => new Map(db.prepare('select ext_id, version from documents where source=? and superseded is null')
  .all(source).map(r => [r.ext_id, r.version]));

const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
// Current documents close in meaning to the question: at most k, each at least min and within `near` of the
// best match (near: null for no such limit). Only rows with text are searched, so a superseded version can never match. A row indexed by
// another embedder (the model was added or removed since) is re-indexed here, once.
const reindex = db.prepare('update documents set embed=?, embedder=? where id=?');
// Thresholds differ by embedder: word hashing scores low even on a good match.
const CUT = { 'potion-base-8M': { min: 0.3, near: 0.75 }, hash512: { min: 0.08, near: 0 } };
export function retrieve(question, { sources = '*', k = 3, ...o } = {}) {
  const only = sources === '*' ? null : JSON.stringify(sources.split(',').map(s => s.trim()).filter(Boolean));
  const e = embedder(), q = e.vec(question), { min, near } = { ...CUT[e.name], ...o };
  const hits = db.prepare('select id, source, ext_id, version, title, content, embed, embedder from documents where superseded is null and content is not null and (:only is null or source in (select value from json_each(:only)))').all({ only })
    .map(r => {
      let v = JSON.parse(r.embed);
      if (r.embedder !== e.name) { v = e.vec(docText(r)); reindex.run(JSON.stringify(v), e.name, r.id); }
      return { ...r, score: +dot(q, v).toFixed(3) };
    })
    .filter(r => r.score >= min).sort((a, b) => b.score - a.score);
  return hits.filter(r => near == null || r.score >= hits[0].score * near).slice(0, k).map(({ embed, embedder, ...r }) => r);
}

// The retrieved text goes in as a system message, so the cache key (which covers every message but the
// last) changes whenever a document version changes: an answer cached from an old version cannot be served.
export function withSources(body, docs) {
  if (!docs.length) return body;
  const text = 'Answer from these documents. If they do not contain the answer, say so.\n\n' +
    docs.map((d, i) => `[${i + 1}] ${d.title} (${d.source}, version ${d.version})\n${d.content.slice(0, 4000)}`).join('\n\n');
  return { ...body, messages: [{ role: 'system', content: text }, ...body.messages] };
}
// An earlier reply in the conversation that was built from a document version since superseded must not keep
// steering the model. Clients echo each reply's document ids back as <slug>_sources (or the older kif_sources) on that
// assistant message; such a reply's text is replaced by a short note before anything goes upstream. Neither goes upstream.
const SOURCES = SLUG + '_sources';
const versionOf = db.prepare('select id, title, version, superseded from documents where id=?');
export function withdrawStale(body) {
  if (!body.messages?.some(m => SOURCES in m || 'kif_sources' in m)) return { body, withdrawn: [] };
  const withdrawn = [];
  const messages = body.messages.map((m, turn) => {
    const { [SOURCES]: ids0, kif_sources: ids1, ...msg } = m, ids = ids0 ?? ids1;
    if (msg.role !== 'assistant' || !Array.isArray(ids)) return msg;
    const old = ids.map(id => versionOf.get(Number(id))).filter(d => d?.superseded);
    if (!old.length) return msg;
    withdrawn.push({ turn, replaced: old.map(d => ({ title: d.title, version: d.version })) });
    return { ...msg, content: `[Earlier answer withdrawn: it was based on ${old.map(d => `"${d.title}" version ${d.version}`).join(' and ')}, which has since been replaced. Do not rely on it.]` };
  });
  return { body: { ...body, messages }, withdrawn };
}

export const trace = docs => docs.map(d => ({ doc: d.id, source: d.source, id: d.ext_id, title: d.title, version: d.version, score: d.score }));

export const history = (source, ext) => db.prepare(`select id, version, hash, ingested, superseded, superseded_reason,
  content is not null has_text from documents where source=? and ext_id=? order by id`).all(source, ext);

// Each source's native shape, normalised to { ext_id, title, content, version }. Fixtures and the real connectors
// (src/connectors/gdocs.js, gsheets.js, s3.js, run through src/sync.js) feed these same mappers.
const text = v => typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);
export const NORMALISE = {
  // rows from: select id, title, body, updated_at from <table>
  postgres: f => f.rows.map(r => ({ ext_id: r.id, title: r.title, content: text(r.body), version: r.updated_at })),
  // documents as mongoexport --jsonArray writes them (extended JSON: {$oid}, {$date})
  mongo: f => f.documents.map(d => ({ ext_id: d._id?.$oid ?? d._id, title: d.title, content: text(d.body),
    version: d.updatedAt?.$date ?? d.updatedAt })),
  // documents.get responses from the Google Docs API
  gdocs: f => f.documents.map(d => ({ ext_id: d.documentId, title: d.title, version: d.revisionId,
    content: (d.body?.content ?? []).flatMap(c => c.paragraph?.elements ?? []).map(e => e.textRun?.content ?? '').join('') })),
  // a spreadsheets.values.get response: header row, then one document per row keyed by its first column
  gsheets: f => { const [head = [], ...rows] = f.values ?? [];
    return rows.filter(r => r[0]).map(r => ({ ext_id: `${f.spreadsheetId}:${r[0]}`, title: `${f.title ?? f.spreadsheetId} ${r[0]}`,
      content: head.map((h, i) => `${h}: ${r[i] ?? ''}`).join('\n') })); },
  // a ListObjectsV2 XML body plus each listed object's text; the ETag is the version
  s3: f => [...f.listXml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, c]) => {
    const key = /<Key>([^<]+)<\/Key>/.exec(c)?.[1], etag = /<ETag>(?:&quot;|")?([^<"&]+)/.exec(c)?.[1];
    return { ext_id: `${f.bucket}/${key}`, title: key, content: f.objects[key], version: etag };
  }),
};

// Sources with no real connector yet. The adapter refuses rather than half-working.
export const NEEDS = { postgres: 'the "pg" package (node-postgres)', mongo: 'the "mongodb" package (official driver)' };

// Adapter: { name, type, fixture? } -> full current set of that source.
export function load(src) {
  if (!NORMALISE[src.type]) throw new Error(`unknown source type "${src.type}" (use ${Object.keys(NORMALISE).join(', ')})`);
  if (!src.fixture) throw new Error(NEEDS[src.type] ? `the real ${src.type} connector for "${src.name}" needs ${NEEDS[src.type]}, which is not installed; give a fixture instead`
    : `the ${src.type} source "${src.name}" has a real connector: sync it with syncSource() in src/sync.js, or give a fixture`);
  const docs = NORMALISE[src.type](JSON.parse(readFileSync(src.fixture, 'utf8')));
  if (src.name != null) claim(src.name, src.type, src.access); // the fixture path owns its source too
  return docs;
}
