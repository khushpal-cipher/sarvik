import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { db } from './db.js';

// Requests a minute, counted in the ledger file, so a restart keeps the count and every process on that file shares it.
// The minute before still weighs in for the part of it that lies within the last 60 seconds, so the change of minute
// does not let twice the number through. A refused request is not counted.
db.exec('create table if not exists rate (id text not null, minute integer not null, n integer not null, primary key (id, minute))');
const count = db.prepare('select n from rate where id=? and minute=?');
const add = db.prepare('insert into rate (id, minute, n) values (?,?,1) on conflict (id, minute) do update set n=n+1');
const old = db.prepare('delete from rate where minute<?');

// limits: [{ id, max }], max 0 = off. Counts one request against all of them, or against none: then returns the limit
// that refuses for longest, with wait = the seconds until a request passes it.
export function take(limits, now = Date.now()) {
  limits = limits.filter(l => l.max > 0);
  if (!limits.length) return null;
  const minute = Math.floor(now / 60_000), gone = now % 60_000 / 60_000, tiny = 1e-6; // tiny: rounding must not cost a caller a second
  db.exec('begin immediate'); // read and count under one write lock: two processes cannot both take the last place
  try {
    let no = null;
    for (const l of limits) {
      const cur = count.get(l.id, minute)?.n ?? 0, prev = count.get(l.id, minute - 1)?.n ?? 0;
      if (prev * (1 - gone) + cur + 1 <= l.max + tiny) continue;
      // the part of a minute that must have passed before n earlier requests weigh little enough
      const until = (n, room) => Math.max(0, 1 - room / n);
      const minutes = cur + 1 <= l.max ? until(prev, l.max - 1 - cur) - gone : 1 - gone + until(cur, l.max - 1);
      const wait = Math.max(1, Math.ceil(minutes * 60 - tiny));
      if (!no || wait > no.wait) no = { ...l, wait };
    }
    if (!no) { for (const l of limits) add.run(l.id, minute); old.run(minute - 1); }
    db.exec('commit');
    return no;
  } catch (e) { db.exec('rollback'); throw e; }
}

// Which gateway processes work on this file: each says so every 5 seconds. One that is gone (its number on this machine
// is free, or it has been silent for a minute) holds nothing: not a place among a key's running calls, not an Idempotency-Key.
// shortcut: a process that was asleep for over a minute counts as gone until its next sign, so one call too many can pass
db.exec(`create table if not exists processes (id text primary key, seen integer not null);
create table if not exists running (id integer primary key autoincrement, key_id text not null, process text not null)`);
export const ME = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
const seen = db.prepare('select seen from processes where id=?'), say = db.prepare('insert or replace into processes (id, seen) values (?,?)');
const beat = () => { try { say.run(ME, Date.now()); } catch { /* the file is locked or gone: the next one tells */ } };
db.prepare('delete from processes where seen<?').run(Date.now() - 864e5);
beat(); setInterval(beat, 5000).unref();
export function alive(id, now = Date.now()) {
  if (id === ME) return true;
  if (!id || !((seen.get(id)?.seen ?? 0) > now - 60_000)) return false;
  const [host, pid] = id.split(':');
  if (host !== hostname()) return true;
  if (+pid === process.pid) return false; // this process has its number now, as after every restart of a container
  try { process.kill(+pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// A place among the calls this key has running, counted over every process: { id } to give back with leave(), or { n } when
// all max are taken.
export function enterCall(keyId, max) {
  db.exec('begin immediate');
  try {
    const rows = db.prepare('select id, process from running where key_id=?').all(keyId), gone = new Set([...new Set(rows.map(r => r.process))].filter(p => !alive(p)));
    for (const p of gone) db.prepare('delete from running where process=?').run(p);
    const n = rows.filter(r => !gone.has(r.process)).length;
    const out = n >= max ? { n } : { id: db.prepare('insert into running (key_id, process) values (?,?)').run(keyId, ME).lastInsertRowid };
    db.exec('commit');
    return out;
  } catch (e) { db.exec('rollback'); throw e; }
}
export const leave = id => { db.prepare('delete from running where id=?').run(id); };
