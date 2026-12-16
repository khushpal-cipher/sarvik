import { ingest, currentVersions, retrieve as byMeaning } from './ingest.js';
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
//   allowed(name, who)          opt.  may this person ({ team, person }) read the source `name`? Default: yes.
//
// Versioning is not the adapter's job: sync() hands the full current set to ingest(), which keeps the rules every
// source shares (a changed text is a new version, the old one loses its text and index entry, a missing item is
// superseded). An adapter only says what exists, what changed cheaply, and how to read it.
export const source = a => ({
  fetch: (conn, item) => item,
  version: item => item.version ?? null,
  retrieve: (name, question, o = {}) => byMeaning(question, { ...o, sources: name }),
  allowed: () => true,
  ...a,
});

// One full sync of one configured source: connect, list, fetch what the cheap version says changed, ingest.
export async function sync(adapter, config, { env = process.env } = {}) {
  const a = source(adapter), conn = await a.connect(config, { env });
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
