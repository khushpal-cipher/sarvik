// Reading the ledger back: every call a key may see, not only the last 50 and not only with the admin key.
import { db } from './db.js';
import { teamId, r8 } from './ledger.js';
import { sinceMs } from './status.js';
import { allow } from './orgs.js';

const err = (status, message, code = status === 404 ? 'not_found' : status === 403 ? 'permission_denied' : 'invalid_request') => Object.assign(new Error(message), { status, code });
const NEEDS = { own: 'usage:own', team: 'usage:team', all: 'admin' };

// The one rule for whose rows a reader gets; every query below is built on it.
// own: this key's person over all their keys, or the key alone when it belongs to nobody. team: the key's organisation.
// all: every organisation, or one with team=<name>. The team is part of "own" too, so no id can ever match across teams.
function scope(a, q) {
  const kind = q.scope ?? (a.team == null ? 'all' : 'own'), need = NEEDS[kind];
  if (!need) throw err(400, `scope must be one of ${Object.keys(NEEDS).join(', ')}`);
  if (!allow(a, need)) throw err(403, `this key does not have the right "${need}"`);
  if (q.team != null && kind !== 'all') throw err(400, 'team= goes with scope=all, for an admin');
  if (kind === 'all') return { kind, w: q.team != null ? ['r.team = :team'] : [], p: q.team != null ? { team: teamId(q.team) } : {} };
  if (a.team == null) throw err(400, 'the admin key belongs to no organisation: leave scope out, or name one with team=');
  const team = teamId(a.team);
  if (kind === 'team') return { kind, w: ['r.team = :team'], p: { team } };
  return a.personId ? { kind, w: ['r.team = :team', 'r.person_id = :pid'], p: { team, pid: a.personId } } : { kind, w: ['r.team = :team', 'r.key_id = :kid'], p: { team, kid: a.keyId } };
}

const time = (v, name) => { const t = sinceMs(v) ?? (/^\d{4}-\d\d-\d\d/.test(v) ? Date.parse(v) : NaN);
  if (Number.isNaN(t)) throw err(400, `${name} takes 24h, 7d or a date such as 2026-12-01`); return t; };
const whole = (v, name, max) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > max) throw err(400, `${name} must be a whole number from 1 to ${max}`); return n; };

// scope plus the filters every list takes: since, until, model, session, tag=key=value
function select(a, q) {
  const s = scope(a, q);
  if (q.since) { s.w.push('r.ts >= :since'); s.p.since = time(q.since, 'since'); }
  if (q.until) { s.w.push('r.ts < :until'); s.p.until = time(q.until, 'until'); }
  if (q.model) { s.w.push('r.served_model = :model'); s.p.model = q.model; }
  if (q.session) { s.w.push('r.session_id = :session'); s.p.session = q.session; }
  if (q.tag) {
    const i = q.tag.indexOf('=');
    if (i < 1) throw err(400, 'tag takes key=value, for example pr=431');
    s.w.push('exists (select 1 from json_each(r.tags) t where t.key = :tk and t.value = :tv)');
    Object.assign(s.p, { tk: q.tag.slice(0, i), tv: q.tag.slice(i + 1) });
  }
  return { ...s, where: s.w.length ? 'where ' + s.w.join(' and ') : '' };
}

const JOIN = 'from requests r left join people p on p.id = r.person_id';
const outcome = r => r.served_model == null && !r.cache_hit ? 'failed' : r.correct_checked ? 'checked correct' : r.form_ok ? 'form checked only' : 'failed its check';
// One call as a reader sees it. Never a prompt or an answer: the ledger has none.
const call = (r, kind) => ({ id: r.id, request_id: r.correlation_id, time: new Date(r.ts).toISOString(), session: r.session_id, ...(kind === 'all' && { team: r.team }),
  person: r.person ?? null, key_id: r.key_id, endpoint: r.endpoint, requested_model: r.requested_model, model: r.served_model, tags: JSON.parse(r.tags),
  tokens_in: r.tokens_in, tokens_out: r.tokens_out, cost_usd: r8(r.actual_usd ?? 0), list_price_usd: r8(r.baseline_usd ?? 0), list_price_model: r.baseline_model,
  outcome: outcome(r), cache_hit: !!r.cache_hit, escalations: r.escalations ?? 0, seconds: +((r.latency_ms ?? 0) / 1000).toFixed(2), why: r.route_reason });

// The calls, newest first, a page at a time: next is the "before" of the following page, or null at the end.
export function calls(a, q = {}) {
  const limit = q.limit ? whole(q.limit, 'limit', 200) : 50, before = q.before ? whole(q.before, 'before', Number.MAX_SAFE_INTEGER) : null, s = select(a, q);
  const where = before ? `${s.where ? s.where + ' and' : 'where'} r.id < :before` : s.where;
  const rows = db.prepare(`select r.*, p.person ${JOIN} ${where} order by r.id desc limit :n`).all({ ...s.p, ...(before && { before }), n: limit + 1 });
  return { scope: s.kind, data: rows.slice(0, limit).map(r => call(r, s.kind)), next: rows.length > limit ? rows[limit - 1].id : null };
}
