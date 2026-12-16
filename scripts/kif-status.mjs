#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// Terminal view of the ledger: node scripts/kif-status.mjs [--db f] [--since 1h] [--tag pr=431] [--watch 5] [--oneline] [--json] [--no-color]
import { parseArgs } from 'node:util';
import { report, render, sinceMs } from '../src/status.js';
import { DB_FILE, SLUG } from '../src/brand.js';

const { values: o } = parseArgs({ options: {
  db: { type: 'string' }, since: { type: 'string' }, tag: { type: 'string' }, watch: { type: 'string' },
  oneline: { type: 'boolean' }, json: { type: 'boolean' }, 'no-color': { type: 'boolean' } } });

const since = o.since ? sinceMs(o.since) : 0;
if (since === null) { console.error('--since takes a number and s, m, h or d, e.g. 1h'); process.exit(2); }
if (o.tag && !o.tag.includes('=')) { console.error('--tag takes key=value, e.g. pr=431'); process.exit(2); }
const path = o.db || process.env.KIF_DB || DB_FILE;
const color = process.stdout.isTTY && !process.env.NO_COLOR && !o['no-color'];
// --oneline is also Claude Code's status line (one short line on stdout), so its empty state stays one line too
const HINT = o.oneline ? `${SLUG}: no requests yet` : `No requests in ${path} yet. Start the gateway (npm start), send a request, then run this again.`;

function show() {
  let d;
  try { d = report(path, { since, tag: o.tag }); }
  catch { return console.log(HINT); } // missing file or no ledger table yet
  if (o.json) return console.log(JSON.stringify(d, null, 2));
  if (!d.requests) return console.log(HINT);
  if (o.watch && process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
  console.log(render(d, { color, oneline: o.oneline }));
}

show();
if (o.watch) setInterval(show, Math.max(1, Number(o.watch) || 5) * 1000);
