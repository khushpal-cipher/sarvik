import { docs } from '@googleapis/docs';
import { NORMALISE } from '../ingest.js';
import { SCOPES, googleOptions, googleError } from './google.js';

// Google Docs, on the source interface (src/sources.js):
//   connect  googleOptions(): read-only credentials, refused with what to create when there are none
//   list     documents.get with fields=revisionId for each listed document: the cheap check. An empty revisionId
//            (no edit access) has no version, so the document is fetched and ingest compares the text hash.
//   version  the revisionId: same as the stored current version -> kept, no body fetch
//   fetch    documents.get, normalised by NORMALISE.gdocs (the shape fixtures use)
// Source config: { "name": "returns-doc", "type": "gdocs", "documents": ["<document id>", ...] }
const wrap = (e, id) => e.status || e.code || e.errors ? googleError(e, `gdocs document ${id}`) : e;
export default {
  type: 'gdocs',
  connect(src, { env = process.env } = {}) {
    if (!Array.isArray(src.documents) || !src.documents.length) throw new Error(`gdocs source "${src.name}" needs "documents": [document ids]`);
    return { src, api: docs({ version: 'v1', ...googleOptions(env, SCOPES.docs) }) };
  },
  async list({ src, api }) {
    const out = [];
    for (const id of src.documents) {
      try {
        const { data: head } = await api.documents.get({ documentId: id, fields: 'documentId,revisionId' });
        out.push({ ext_id: id, version: head.revisionId || null });
      } catch (e) { throw wrap(e, id); }
    }
    return out;
  },
  async fetch({ api }, { ext_id: id }) {
    try { return NORMALISE.gdocs({ documents: [(await api.documents.get({ documentId: id })).data] }); }
    catch (e) { throw wrap(e, id); }
  },
};
