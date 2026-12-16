// The product name lives here and nowhere else. Everything that shows it reads these constants:
// the server (HTML pages, model owner, startup line), the response metadata, the MCP server, the terminal view,
// tagging's user agent, the bench report, and README.md (rendered from README.template.md by `npm run readme`).
export const NAME = 'Sarvik';
export const TAGLINE = 'AI cost gateway';
export const SLUG = NAME.toLowerCase();
// Model ids are "<slug>/<id>". kif/ was the prefix before the rename and stays accepted as an alias, so old requests,
// harness configs and ledgers keep working; it is never written back out.
export const MODEL_PREFIX = SLUG + '/';
export const OLD_MODEL_PREFIXES = ['kif/'];
// API names: x-<slug>-* headers, the <slug> response field (and <slug>_* fields), <slug>_ key prefix, <slug>_sources.
// The kif names from before the rename are still read and still written, so old keys and clients keep working;
// inside the code everything keeps the kif names, and only the edges translate (README: "Compatibility after the rename").
export const KEY_PREFIX = SLUG + '_';
export const HEADER_PREFIX = `x-${SLUG}-`;
// JSON.stringify replacer: every kif or kif_* key also goes out under the new name, same value.
export function withAliases(k, v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  let out = null;
  for (const key of Object.keys(v)) if (key === 'kif' || key.startsWith('kif_')) (out ??= { ...v })[SLUG + key.slice(3)] = v[key];
  return out ?? v;
}
// The default ledger file keeps its first name (the product was called Kifayat) so a rename never starts an empty ledger.
export const DB_FILE = './kifayat.db';
