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

// The figures every grouping shows. Spend that no check called correct stands next to the total, and only an answer
// that was checked correct counts as a saving (see SAVED in ledger.js).
const SUM = `count(*) calls, coalesce(sum(r.tokens_in),0) tokens_in, coalesce(sum(r.tokens_out),0) tokens_out, round(coalesce(sum(r.actual_usd),0),8) cost_usd,
  round(coalesce(sum(r.baseline_usd),0),8) list_price_usd, round(coalesce(sum(case when r.correct_checked is 1 then 0 else r.actual_usd end),0),8) not_checked_usd,
  round(coalesce(sum(case when r.correct_checked is 1 then r.baseline_usd-r.actual_usd else 0 end),0),8) saved_usd,
  coalesce(sum(r.cache_hit),0) cache_hits, coalesce(sum(r.form_ok is not 1 and r.cache_hit is not 1),0) failed, count(distinct r.session_id) sessions`;

// Sessions: the calls of one conversation or one agent task (ledger.js sessionId), the latest first.
export function sessions(a, q = {}) {
  const limit = q.limit ? whole(q.limit, 'limit', 200) : 50, before = q.before ? whole(q.before, 'before', Number.MAX_SAFE_INTEGER) : null, s = select(a, q);
  const rows = db.prepare(`select r.session_id, max(r.id) last_id, min(r.ts) t0, max(r.ts) t1, max(p.person) person, group_concat(distinct r.served_model) models, group_concat(distinct r.endpoint) endpoints, ${SUM}
    ${JOIN} ${s.where ? s.where + ' and' : 'where'} r.session_id is not null group by r.session_id ${before ? 'having max(r.id) < :before' : ''} order by last_id desc limit :n`).all({ ...s.p, ...(before && { before }), n: limit + 1 });
  return { scope: s.kind, data: rows.slice(0, limit).map(({ session_id, last_id, t0, t1, models, endpoints, sessions, ...x }) => ({ session: session_id, first: new Date(t0).toISOString(), last: new Date(t1).toISOString(),
    ...x, models: models?.split(',') ?? [], endpoints: endpoints?.split(',') ?? [] })), next: rows.length > limit ? rows[limit - 1].last_id : null };
}

// Totals and the same figures by model, day, door and tag. Days are UTC, like every monthly limit.
export function summary(a, q = {}) {
  const s = select(a, q), by = (name, expr, order = 'cost_usd desc, calls desc') => db.prepare(`select ${expr} ${name}, ${SUM} ${JOIN} ${s.where} group by 1 order by ${order} limit 400`).all(s.p);
  return { scope: s.kind, since: s.p.since ? new Date(s.p.since).toISOString() : null, until: s.p.until ? new Date(s.p.until).toISOString() : null,
    totals: { ...db.prepare(`select ${SUM} ${JOIN} ${s.where}`).get(s.p), list_price_models: db.prepare(`select distinct r.baseline_model m ${JOIN} ${s.where}`).all(s.p).map(x => x.m).filter(Boolean) },
    by_model: by('model', 'r.served_model'), by_day: by('day', `date(r.ts/1000,'unixepoch')`, 'day desc'), by_endpoint: by('endpoint', 'r.endpoint'),
    by_tag: db.prepare(`select j.key || '=' || j.value tag, ${SUM} ${JOIN}, json_each(r.tags) j ${s.where} group by 1 order by cost_usd desc, tag limit 400`).all(s.p) };
}

// The rule names in route_reason, in words. A part with no entry is shown as it was recorded.
const WORDS = [
  [/^override:(header|model)->(\S+)/, m => `The caller asked for ${m[2]} by name${m[1] === 'header' ? ' in a header' : ''}, so nothing was chosen for them.`],
  [/^policy:(\S+?)->auto \(task=(\S+), (\w+)\)/, m => `No model was named. The task was read as "${m[2]}" (${{ inferred: 'from the request itself', header: 'named in a header', model: 'named in the model field' }[m[3]] ?? m[3]}), and the task list leaves that to Auto.`],
  [/^policy:(\S+?)->(\S+) \(task=(\S+), (\w+)\)/, m => `The task was read as "${m[3]}" (${{ inferred: 'from the request itself', header: 'named in a header', model: 'named in the model field' }[m[4]] ?? m[4]}), and the task list starts that kind of work on ${m[2]}.`],
  [/^minimum tier (\d)/, m => `A minimum tier of ${m[1]} left out every model below it.`],
  [/^cache/, () => 'A stored answer was returned, so no model was called.'],
  [/^budget/, () => 'It stopped there: the next call could have cost more than was left of a monthly limit.'],
];
const explain = r => (r.route_reason ?? '').split('; ').map(part => { for (const [re, f] of WORDS) { const m = re.exec(part); if (m) return f(m); } return part && part[0].toUpperCase() + part.slice(1) + '.'; }).filter(Boolean);

// One call in full: why that model, what was tried before it, what each try cost. The request id is the x-request-id of the answer.
// A client may send the same id twice: the newest is shown and the others are counted.
export function one(a, id, q = {}) {
  const s = select(a, q), w = `${s.where ? s.where + ' and' : 'where'} r.correlation_id = :cid`, p = { ...s.p, cid: String(id) };
  const r = db.prepare(`select r.*, p.person, count(*) over () n ${JOIN} ${w} order by r.id desc limit 1`).get(p);
  if (!r) throw err(404, `no call with the request id ${String(id).slice(0, 128)} among the calls this key may see`);
  const read = v => v ? JSON.parse(v) : null, f = read(r.features) ?? {}, gates = read(r.gates) ?? {};
  return { ...call(r, s.kind), same_request_id: r.n, explained: explain(r),
    request: { kind: f.type ?? null, tokens: f.tokens ?? null, messages: f.depth ?? null, tools: f.tools ?? null, care: f.care ?? [] },
    tried: (read(r.tier_path) ?? []).map(t => ({ model: t.model, tier: t.tier, passed: !!t.ok, ...(t.reason && { reason: t.reason }), ...(t.lane && { lane: t.lane }) })),
    model_calls: read(r.attempts) ?? [], check: gates, tool_calls: read(r.tool_trail), compression: read(r.compression),
    ...(s.kind !== 'team' && { sources: read(r.sources) }) }; // a colleague may not be allowed to read those documents, so not even their titles
}
