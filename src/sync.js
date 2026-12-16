import { ingest, load } from './ingest.js';
import { sync } from './sources.js';

// One source, one full sync: a fixture when the config names one, else the adapter for its type (src/sources.js).
// Adapters load lazily, so the gateway never loads the Google or AWS libraries unless a sync asks for them.
export const ADAPTERS = { gdocs: () => import('./connectors/gdocs.js'), gsheets: () => import('./connectors/gsheets.js'), s3: () => import('./connectors/s3.js') };

export async function syncSource(src, { env = process.env } = {}) {
  if (src.fixture || !ADAPTERS[src.type]) return ingest(src.name, load(src));
  return sync((await ADAPTERS[src.type]()).default, src, { env });
}
