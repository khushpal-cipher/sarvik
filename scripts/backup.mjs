// A copy of the ledger file, safe to take while the gateway is running: one consistent moment, never half a write.
//   node --env-file-if-exists=.env scripts/backup.mjs [FILE]     default FILE: next to the ledger, with the date and time in its name
// Restore: stop every gateway process on that ledger, put the copy where KIF_DB points, start again.
// The copy holds what the ledger holds (chats, files, hashed keys, sealed provider keys): only its owner can read it.
// KIF_SECRET is not in it; without that value the sealed provider keys in a restored copy cannot be opened.
// shortcut: writers wait while the copy is made (up to 5 s each, see src/db.js); for a ledger of many GB copy with node:sqlite's backup() instead
import { chmodSync, existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from '../src/brand.js';

export function backup(from, to) {
  if (!existsSync(from)) throw new Error(`no ledger at ${from}: set KIF_DB to the file the gateway uses`);
  if (existsSync(to)) throw new Error(`${to} exists already: nothing was written`);
  const old = process.umask(0o077); // the file is private from its first byte
  try {
    const db = new DatabaseSync(from, { readOnly: true });
    try { db.exec('pragma busy_timeout = 5000'); db.prepare('vacuum into ?').run(to); } finally { db.close(); }
  } finally { process.umask(old); }
  chmodSync(to, 0o600);
  const copy = new DatabaseSync(to, { readOnly: true });
  try {
    const ok = copy.prepare('pragma integrity_check').get().integrity_check;
    if (ok !== 'ok') throw new Error(`the copy at ${to} is damaged: ${ok}`);
    return { file: to, bytes: statSync(to).size, ...copy.prepare('select count(*) requests, coalesce(sum(actual_usd), 0) usd from requests').get() };
  } finally { copy.close(); }
}

if (import.meta.main) {
  const from = process.env.KIF_DB || DB_FILE, stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  try {
    const r = backup(from, process.argv[2] || `${from.replace(/\.db$/, '')}-${stamp}.db`);
    console.log(`${r.file}: ${r.bytes} bytes, ${r.requests} requests, $${r.usd.toFixed(6)} spent`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
