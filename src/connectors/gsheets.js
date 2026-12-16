import { sheets } from '@googleapis/sheets';
import { NORMALISE } from '../ingest.js';
import { SCOPES, googleOptions, googleError } from './google.js';

// Google Sheets connector, the same pattern as gdocs.js:
//   auth     googleOptions() with the spreadsheets.readonly scope
//   fetch    spreadsheets.get (title only) and values.get for the range; NORMALISE.gsheets makes one document per
//            row, keyed by the first column, the header row naming each field
//   change   the Sheets API has no revision id (that needs the Drive API and a Drive scope), so every listed range
//            is read each sync and ingest compares each row's text hash: an unchanged row is no new version
//   re-sync  the full current rows go to ingest(): a changed row replaces its old version, a deleted row is superseded
// Source config: { "name": "store-hours", "type": "gsheets", "spreadsheets": [{ "id": "<spreadsheet id>", "range": "Sheet1" }] }
export async function pull(src, { env = process.env } = {}) {
  if (!Array.isArray(src.spreadsheets) || !src.spreadsheets.length) throw new Error(`gsheets source "${src.name}" needs "spreadsheets": [{ id, range }]`);
  const api = sheets({ version: 'v4', ...googleOptions(env, SCOPES.sheets) });
  const out = [];
  for (const { id, range = 'Sheet1' } of src.spreadsheets) {
    try {
      const { data: meta } = await api.spreadsheets.get({ spreadsheetId: id, fields: 'properties.title' });
      const { data } = await api.spreadsheets.values.get({ spreadsheetId: id, range });
      out.push(...NORMALISE.gsheets({ spreadsheetId: id, title: meta.properties?.title, values: data.values }));
    } catch (e) { throw e.status || e.code || e.response ? googleError(e, `gsheets spreadsheet ${id}`) : e; }
  }
  return out;
}
