import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { syncSource } from '../src/sync.js';

// node scripts/ingest.js <sources.json>
// sources.json: [{ "name": "help-centre", "type": "postgres|mongo|gdocs|gsheets|s3", "fixture": "path.json" }]
// Without a fixture, gdocs, gsheets and s3 use their real connector; see each file in src/connectors for its config.
// Each run is a full sync of every listed source: new and changed documents get a new version, the old version
// loses its text, and documents no longer in the source are superseded.
const file = process.argv[2];
if (!file) { console.error('usage: node scripts/ingest.js <sources.json>'); process.exit(1); }
const sources = JSON.parse(readFileSync(file, 'utf8'));
let failed = 0;
for (const s of sources) {
  try {
    const n = await syncSource({ ...s, fixture: s.fixture && resolve(dirname(file), s.fixture) });
    console.log(`${s.name} (${s.type}): ${n.added} added, ${n.updated} updated, ${n.unchanged} unchanged, ${n.removed} removed`);
  } catch (e) { failed++; console.error(`${s.name} (${s.type}): ${e.message}`); }
}
process.exit(failed ? 1 : 0);
