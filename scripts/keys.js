import { parseArgs } from 'node:util';
import { db, temporary } from '../src/db.js';
import { issueKey, listKeys, revokeKey, personFor, scopesOf } from '../src/orgs.js';

// node scripts/keys.js create <team> [--person <name>] [--cap <usd a month>] [--expires <YYYY-MM-DD or ISO time>] [--scopes chat,usage:own,usage:team,admin] [--min-tier 0|1|2] [--no-store | --cache exact]
// node scripts/keys.js budget <team> <person> <usd a month | none>
// node scripts/keys.js list [team]
// node scripts/keys.js revoke <prefix or key id from the list>
const { positionals: [cmd, team, person, amount], values: o } = parseArgs({ allowPositionals: true,
  options: { cap: { type: 'string' }, expires: { type: 'string' }, person: { type: 'string' }, scopes: { type: 'string' }, 'min-tier': { type: 'string' }, 'no-store': { type: 'boolean' }, cache: { type: 'string' } } });
const orExit = f => { try { return f(); } catch (e) { console.error(e.message); process.exit(1); } };
const usage = m => { console.error(m + '\nusage: node scripts/keys.js create <team> [--person alice] [--cap 25] [--expires 2027-01-31] [--scopes chat,usage:own] [--min-tier 1] [--no-store | --cache exact]\n       node scripts/keys.js budget <team> <person> <usd a month | none>\n       node scripts/keys.js list [team]\n       node scripts/keys.js revoke <prefix or key id>'); process.exit(1); };
const money = (v, what) => { const n = Number(v); if (v == null || v === '' || !(n >= 0)) usage(what + ' must be a number of USD, 0 or more');
  if (temporary) { console.error('records are temporary on this host, so it would forget what was spent: a monthly limit needs a host that keeps the database file'); process.exit(1); }
  return n; };
const addPerson = (t, p) => {
  if (!p.trim() || p.length > 100) usage('person must be 1 to 100 characters');
  return personFor(t, p);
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
  console.log(orExit(() => issueKey({ team, personId: pid, cap, expires, scopes: o.scopes, minTier: o['min-tier'], noStore: o['no-store'], cache: o.cache })).key); // shown once; only its hash and first characters are stored
} else if (cmd === 'list') {
  const day = t => new Date(t).toISOString().slice(0, 10);
  for (const k of listKeys(team)) console.log([k.key_id, k.prefix ?? '-', k.team, k.person ?? '-', day(k.created),
    k.revoked ? 'revoked ' + day(k.revoked) : k.expires_at != null && k.expires_at <= Date.now() ? 'expired ' + day(k.expires_at) : 'active', scopesOf(k.scopes).join(',')].join('  '));
} else if (cmd === 'revoke' && team) {
  const k = orExit(() => revokeKey(team));
  console.log(`${k.prefix ?? k.key_id} (${k.team}${k.person ? ', ' + k.person : ''}): revoked`);
} else usage('missing command or team');
