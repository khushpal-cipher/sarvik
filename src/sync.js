import { ingest, load, currentVersions } from './ingest.js';

// One source, one full sync: a fixture when the config names one, else the real connector for its type.
// Connectors load lazily, so the gateway never loads the Google or AWS libraries unless a sync asks for them.
const CONNECTORS = { gdocs: () => import('./connectors/gdocs.js'), gsheets: () => import('./connectors/gsheets.js'), s3: () => import('./connectors/s3.js') };

export async function syncSource(src, { env = process.env } = {}) {
  if (src.fixture || !CONNECTORS[src.type]) return ingest(src.name, load(src));
  const { pull } = await CONNECTORS[src.type]();
  return ingest(src.name, await pull(src, { env, known: currentVersions(src.name) }));
}
