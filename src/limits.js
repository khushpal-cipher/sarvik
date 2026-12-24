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
