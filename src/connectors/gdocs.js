import { docs } from '@googleapis/docs';
import { NORMALISE } from '../ingest.js';
import { SCOPES, googleOptions, googleError } from './google.js';

// Google Docs connector. The pattern every source connector copies:
//   auth     googleOptions(): read-only credentials, refused with what to create when there are none
//   fetch    documents.get for each listed document, normalised by NORMALISE.gdocs (the shape fixtures use)
//   change   the cheap check first: documents.get with fields=revisionId; same revision as the stored current
//            version -> { unchanged: true } and no body fetch. An empty revisionId (no edit access) means fetch
//            and let ingest compare the text hash.
//   re-sync  pull() returns the full current set; ingest() then versions changed ones, supersedes the old version
//            (its text and index entry go) and supersedes documents no longer listed.
// Source config: { "name": "returns-doc", "type": "gdocs", "documents": ["<document id>", ...] }
export async function pull(src, { env = process.env, known = new Map() } = {}) {
  if (!Array.isArray(src.documents) || !src.documents.length) throw new Error(`gdocs source "${src.name}" needs "documents": [document ids]`);
  const api = docs({ version: 'v1', ...googleOptions(env, SCOPES.docs) });
  const out = [];
  for (const id of src.documents) {
    try {
      const { data: head } = await api.documents.get({ documentId: id, fields: 'documentId,revisionId' });
      if (head.revisionId && known.get(id) === head.revisionId) { out.push({ ext_id: id, unchanged: true }); continue; }
      const { data } = await api.documents.get({ documentId: id });
      out.push(...NORMALISE.gdocs({ documents: [data] }));
    } catch (e) { throw e.status || e.code || e.errors ? googleError(e, `gdocs document ${id}`) : e; }
  }
  return out;
}
