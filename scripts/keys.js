import crypto from 'node:crypto';
import { KEY_PREFIX } from '../src/brand.js';
import { parseArgs } from 'node:util';
import { db } from '../src/db.js';
import { personId } from '../src/ledger.js';

// node scripts/keys.js create <team> [--person <name>] [--cap <usd a month>] [--expires <YYYY-MM-DD or ISO time>]
// node scripts/keys.js budget <team> <person> <usd a month | none>
const { positionals: [cmd, team, person, amount], values: o } = parseArgs({ allowPositionals: true,
  options: { cap: { type: 'string' }, expires: { type: 'string' }, person: { type: 'string' } } });
const usage = m => { console.error(m + '\nusage: node scripts/keys.js create <team> [--person alice] [--cap 25] [--expires 2027-01-31]\n       node scripts/keys.js budget <team> <person> <usd a month | none>'); process.exit(1); };
const money = (v, what) => { const n = Number(v); if (v == null || v === '' || !(n >= 0)) usage(what + ' must be a number of USD, 0 or more'); return n; };
const addPerson = (t, p) => {
  if (!p.trim() || p.length > 100) usage('person must be 1 to 100 characters');
  const id = personId(t, p);
  db.prepare('insert or ignore into people (id, team, person, monthly_cap_usd, created) values (?,?,?,null,?)').run(id, t, p, Date.now());
  return id;
};

if (cmd === 'budget') {
  if (!team || !person) usage('missing team or person');
  const cap = amount === 'none' ? null : money(amount, 'the budget');
  const id = addPerson(team, person);
  db.prepare('update people set monthly_cap_usd=? where id=?').run(cap, id);
  console.log(cap == null ? `${person} in ${team}: no monthly budget` : `${person} in ${team}: $${cap} a month`);
} else if (cmd === 'create' && team) {
  const cap = o.cap == null ? null : money(o.cap, '--cap'), expires = o.expires == null ? null : Date.parse(o.expires);
  if (o.expires != null && !Number.isFinite(expires)) usage('--expires must be a date such as 2027-01-31');
  const pid = o.person == null ? null : addPerson(team, o.person);
  const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url'); // old kif_ keys still work: lookup is by hash
  db.prepare('insert into keys (hash,team,created,monthly_cap_usd,expires_at,person_id) values (?,?,?,?,?,?)')
    .run(crypto.createHash('sha256').update(key).digest('hex'), team, Date.now(), cap, expires, pid);
  console.log(key); // shown once; only the hash is stored
} else usage('missing command or team');
