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
// failed: no answer, one that broke off, or one that did not pass its check. A raw stream that ran to its end was simply not checked.
const FAILED = `(r.cache_hit is not 1 and (r.served_model is null or r.gate_failed is 1 or json_extract(r.tier_path, '$[#-1].ok') is 0))`;
const outcome = r => r.failed ? r.served_model == null ? 'failed' : r.gate_failed ? 'failed its check' : 'broke off' : r.correct_checked ? 'checked correct' : r.form_ok ? 'form checked only' : 'not checked';
// One call as a reader sees it. Never a prompt or an answer: the ledger has none.
const call = (r, kind) => ({ id: r.id, request_id: r.correlation_id, time: new Date(r.ts).toISOString(), session: r.session_id, ...(kind === 'all' && { team: r.team }),
  person: r.person ?? null, key_id: r.key_id, endpoint: r.endpoint, requested_model: r.requested_model, model: r.served_model, tags: JSON.parse(r.tags),
  tokens_in: r.tokens_in, tokens_out: r.tokens_out, cost_usd: r8(r.actual_usd ?? 0), list_price_usd: r8(r.baseline_usd ?? 0), list_price_model: r.baseline_model,
  outcome: outcome(r), cache_hit: !!r.cache_hit, escalations: r.escalations ?? 0, seconds: +((r.latency_ms ?? 0) / 1000).toFixed(2), why: r.route_reason });

// The calls, newest first, a page at a time: next is the "before" of the following page, or null at the end.
export function calls(a, q = {}) {
  const limit = q.limit ? whole(q.limit, 'limit', 200) : 50, before = q.before ? whole(q.before, 'before', Number.MAX_SAFE_INTEGER) : null, s = select(a, q);
  const where = before ? `${s.where ? s.where + ' and' : 'where'} r.id < :before` : s.where;
  const rows = db.prepare(`select r.*, ${FAILED} failed, p.person ${JOIN} ${where} order by r.id desc limit :n`).all({ ...s.p, ...(before && { before }), n: limit + 1 });
  return { scope: s.kind, data: rows.slice(0, limit).map(r => call(r, s.kind)), next: rows.length > limit ? rows[limit - 1].id : null };
}

// The figures every grouping shows. Spend that no check called correct stands next to the total, and only an answer
// that was checked correct counts as a saving (see SAVED in ledger.js).
const SUM = `count(*) calls, coalesce(sum(r.tokens_in),0) tokens_in, coalesce(sum(r.tokens_out),0) tokens_out, round(coalesce(sum(r.actual_usd),0),8) cost_usd,
  round(coalesce(sum(r.baseline_usd),0),8) list_price_usd, round(coalesce(sum(case when r.correct_checked is 1 then 0 else r.actual_usd end),0),8) not_checked_usd,
  round(coalesce(sum(case when r.correct_checked is 1 then r.baseline_usd-r.actual_usd else 0 end),0),8) saved_usd,
  coalesce(sum(r.cache_hit),0) cache_hits, coalesce(sum(${FAILED}),0) failed, count(distinct r.session_id) sessions`;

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
    ...(s.kind === 'all' && { by_team: by('team', 'r.team').map(x => ({ ...x, team: teams(s)(x.team) })) }),
    // who spent it, for whoever may see more than their own; a key that belongs to nobody stands for itself
    ...(s.kind !== 'own' && { by_person: db.prepare(`select max(p.person) person, r.person_id, case when r.person_id is null then r.key_id end key_id, ${s.kind === 'all' ? 'r.team' : 'null'} team, ${SUM} ${JOIN} ${s.where} group by r.person_id, 3, 4 order by cost_usd desc, calls desc limit 400`).all(s.p)
      .map(({ team, ...x }) => ({ ...x, ...(s.kind === 'all' && { team: teams(s)(team) }) })) }),
    by_model: by('model', 'r.served_model'), by_day: by('day', `date(r.ts/1000,'unixepoch')`, 'day desc'), by_endpoint: by('endpoint', 'r.endpoint'),
    by_tag: db.prepare(`select j.key || '=' || j.value tag, ${SUM} ${JOIN}, json_each(r.tags) j ${s.where} group by 1 order by cost_usd desc, tag limit 400`).all(s.p) };
}

// The rule names in route_reason, in words. A part with no entry is shown as it was recorded.
const WORDS = [
  [/^web search: (.+)/, m => `A web search, not a model call: ${m[1]}.`],
  [/^override:(header|model)->(\S+)/, m => `The caller asked for ${m[2]} by name${m[1] === 'header' ? ' in a header' : ''}, so nothing was chosen for them.`],
  [/^policy:(\S+?)->auto \(task=(\S+), (\w+)\)/, m => `No model was named. The task was read as "${m[2]}" (${{ inferred: 'from the request itself', header: 'named in a header', model: 'named in the model field' }[m[3]] ?? m[3]}), and the task list leaves that to Auto.`],
  [/^policy:(\S+?)->(\S+) \(task=(\S+), (\w+)\)/, m => `The task was read as "${m[3]}" (${{ inferred: 'from the request itself', header: 'named in a header', model: 'named in the model field' }[m[4]] ?? m[4]}), and the task list starts that kind of work on ${m[2]}.`],
  [/^(\w+): (\S+) was (right on .*)/, m => `What was measured decided instead: for this kind of work (${m[1]}), ${m[2]} was ${m[3]}.`],
  [/^minimum tier (\d)/, m => `A minimum tier of ${m[1]} left out every model below it.`],
  [/^cache/, () => 'A stored answer was returned, so no model was called.'],
  [/^budget/, () => 'It stopped there: the next call could have cost more than was left of a monthly limit.'],
];
const explain = r => (r.route_reason ?? '').split('; ').map(part => { for (const [re, f] of WORDS) { const m = re.exec(part); if (m) return f(m); } return part && part[0].toUpperCase() + part.slice(1) + '.'; }).filter(Boolean);

// One call in full: why that model, what was tried before it, what each try cost. The request id is the x-request-id of the answer.
// A client may send the same id twice: the newest is shown and the others are counted.
export function one(a, id, q = {}) {
  const s = select(a, q), w = `${s.where ? s.where + ' and' : 'where'} r.correlation_id = :cid`, p = { ...s.p, cid: String(id) };
  const r = db.prepare(`select r.*, ${FAILED} failed, p.person, count(*) over () n ${JOIN} ${w} order by r.id desc limit 1`).get(p);
  if (!r) throw err(404, `no call with the request id ${String(id).slice(0, 128)} among the calls this key may see`);
  const read = v => v ? JSON.parse(v) : null, f = read(r.features) ?? {}, gates = read(r.gates) ?? {};
  return { ...call(r, s.kind), same_request_id: r.n, explained: explain(r),
    request: { kind: f.type ?? null, tokens: f.tokens ?? null, messages: f.depth ?? null, tools: f.tools ?? null, care: f.care ?? [] },
    tried: (read(r.tier_path) ?? []).map(t => ({ model: t.model, tier: t.tier, passed: !!t.ok, ...(t.reason && { reason: t.reason }), ...(t.lane && { lane: t.lane }) })),
    model_calls: read(r.attempts) ?? [], check: gates, tool_calls: read(r.tool_trail), compression: read(r.compression),
    ...(s.kind !== 'team' && { sources: read(r.sources) }) }; // a colleague may not be allowed to read those documents, so not even their titles
}

// ---------- by one tag: a workflow, a pull request, a feature, a job ----------
const TAG = k => `(select t.value from json_each(r.tags) t where t.key = ${k})`;
const SHARED = `('main','master','develop','trunk')`; // branches that many pull requests end up on
// pr: a call made before the pull request was opened has a branch and no number. It counts for the pull request that
// later came from that branch of that repository, when there was exactly one. Numbers of two repositories never mix.
const PR = where => `with one as (select r.team, ${TAG("'repo'")} repo, ${TAG("'branch'")} branch, min(${TAG("'pr'")}) pr from requests r ${where ? where + ' and' : 'where'} ${TAG("'pr'")} is not null
  and ${TAG("'branch'")} not in ${SHARED} group by 1,2,3 having count(distinct ${TAG("'pr'")}) = 1)`;

export function byTag(a, key, q = {}) {
  const s = select(a, q), own = scope(a, q), pr = key === 'pr';
  const value = pr ? `coalesce(${TAG("'pr'")}, one.pr)` : TAG(':key');
  const from = `${JOIN}${pr ? ` left join one on one.team is r.team and one.repo is ${TAG("'repo'")} and one.branch = ${TAG("'branch'")}` : ''} ${s.where}`;
  const st = db.prepare(`${pr ? PR(own.w.length ? 'where ' + own.w.join(' and ') : '') : ''} select ${value} value, ${pr ? TAG("'repo'") : 'null'} repo, ${s.kind === 'all' ? 'r.team' : 'null'} team, ${pr ? `coalesce(sum(${TAG("'pr'")} is null), 0)` : 0} from_branch,
    ${key === 'job' ? '(select status from jobs where jobs.team = r.team and jobs.job = ' + TAG("'job'") + ')' : 'null'} status, ${SUM} ${from} group by 1,2,3 order by cost_usd desc, value limit 1000`);
  st.setAllowUnknownNamedParameters(true);
  const rows = st.all({ ...s.p, key }), named = teams(s), none = rows.filter(r => r.value == null);
  const data = rows.filter(r => r.value != null).map(({ repo, team, from_branch, status, ...r }) => ({ ...r, cost_per_session_usd: r.sessions ? r8(r.cost_usd / r.sessions) : null,
    ...(pr && { repo, calls_before_it_was_opened: from_branch }), ...(s.kind === 'all' && { team: named(team) }), ...(key === 'job' && { status: status ?? 'open' }) }));
  const sum = (l, f) => r8(l.reduce((n, r) => n + r[f], 0));
  const out = { scope: s.kind, tag: key, data, without_this_tag: { calls: none.reduce((n, r) => n + r.calls, 0), cost_usd: sum(none, 'cost_usd') } };
  if (key === 'job') { // what a finished job really cost: the ones that failed or were given up were paid for too
    const n = st => data.filter(r => r.status === st).length, done = n('done');
    out.jobs = { done, failed: n('failed'), open: n('open'), cost_usd: sum(data, 'cost_usd'), cost_of_done_usd: sum(data.filter(r => r.status === 'done'), 'cost_usd'), cost_per_finished_job_usd: done ? r8(sum(data, 'cost_usd') / done) : null };
  }
  return out;
}

// A job is what the caller names with the tag job=<name>. Whoever ran it says how it ended; nothing here guesses that.
export function endJob(a, { job, status } = {}) {
  if (typeof job !== 'string' || !job || job.length > 100 || !['done', 'failed'].includes(status)) throw err(400, 'send job (the name in the tag job=<name>) and status ("done" or "failed")');
  const team = teamId(a.team);
  if (!db.prepare(`select 1 from requests r where r.team = ? and ${TAG("'job'")} = ? limit 1`).get(team, job)) throw err(404, 'no call of this organisation has the tag job=' + job);
  db.prepare('insert or replace into jobs (team, job, status, key_id, created) values (?,?,?,?,?)').run(team, job, status, a.keyId, Date.now());
  return { job, status };
}

// The ledger has a hash for each organisation; an admin who reads them all gets the names.
const teams = s => { const m = s.kind === 'all' ? new Map(db.prepare('select team from keys union select team from orgs').all().map(t => [teamId(t.team), t.team])) : null; return id => m?.get(id) ?? id; };

// ---------- one session, step by step ----------
const rowsOf = (a, id, q) => { const s = select(a, { ...q, session: String(id) });
  const rows = db.prepare(`select r.*, ${FAILED} failed, p.person ${JOIN} ${s.where} order by r.id limit 1001`).all(s.p);
  if (!rows.length) throw err(404, `no session ${String(id).slice(0, 64)} among the calls this key may see`);
  return { s, rows: rows.slice(0, 1000), more: rows.length > 1000 }; };

export function trace(a, id, q = {}) {
  const { s, rows, more } = rowsOf(a, id, q), t0 = Math.min(...rows.map(r => r.ts - (r.latency_ms ?? 0))); let sum = 0;
  const trails = rows.map(r => r.tool_trail ? JSON.parse(r.tool_trail) : null);
  const steps = rows.map((r, i) => { sum = r8(sum + (r.actual_usd ?? 0)); const started = r.ts - (r.latency_ms ?? 0);
    return { step: i + 1, starts_after_seconds: +((started - t0) / 1000).toFixed(2), ...call(r, s.kind), cost_so_far_usd: sum,
      model_calls: r.attempts ? JSON.parse(r.attempts) : [],
      // a tool call is answered by the step whose request brought its result back
      tools_called: (trails[i]?.called ?? []).map(c => { const j = trails.findIndex((t, k) => k > i && t?.results.some(x => x.id === c.id)); return { ...c, result_in_step: j < 0 ? null : j + 1 }; }),
      tool_results: trails[i]?.results ?? [] }; });
  return { scope: s.kind, session: String(id), person: rows[0].person ?? null, first: steps[0].time, last: steps.at(-1).time, seconds: +((rows.at(-1).ts - t0) / 1000).toFixed(2), calls: steps.length, more, cost_usd: sum, steps, review: findings(steps) };
}

// What stands out in one session, by fixed rules over the recorded figures. No model is asked, so a review costs nothing.
function findings(steps) {
  const out = [], total = steps.at(-1).cost_so_far_usd, ids = l => l.map(s => s.step), usd = l => r8(l.reduce((n, x) => n + x, 0));
  const add = (kind, text, st, cost_usd) => out.push({ kind, text, steps: ids(st), ...(cost_usd != null && { cost_usd }) });
  const bad = steps.filter(s => ['failed', 'failed its check', 'broke off'].includes(s.outcome));
  if (bad.length) add('failed', `${bad.length} of ${steps.length} calls failed or did not pass the check.`, bad, usd(bad.map(s => s.cost_usd)));
  const again = steps.filter(s => s.model_calls.length > 1);
  if (again.length) add('extra_model_calls', `${again.length} ${again.length === 1 ? 'call' : 'calls'} needed more than one model call; the cost here is what went to the ones before the last.`, again, usd(again.flatMap(s => s.model_calls.slice(0, -1).map(c => c.usd ?? 0))));
  const live = steps.filter(s => !s.cache_hit && s.tokens_in > 0), a = live[0], z = live.at(-1);
  if (live.length > 2 && z.tokens_in > 4000 && z.tokens_in >= 3 * a.tokens_in) add('growing_context', `The input grew from ${a.tokens_in} to ${z.tokens_in} tokens, and every step pays for all of it again. A new session, compression or tool search makes it shorter.`, [a, z]);
  const big = steps.reduce((m, s) => s.cost_usd > m.cost_usd ? s : m);
  if (steps.length > 2 && big.cost_usd > total / 2) add('one_expensive_call', `Step ${big.step} (${big.model}) is ${Math.round(100 * big.cost_usd / total)}% of the cost.`, [big], big.cost_usd);
  const tools = Map.groupBy(steps.flatMap(s => s.tools_called.map(c => ({ name: c.name, s }))), x => x.name);
  for (const [name, l] of tools) if (l.length >= 10) add('one_tool_many_times', `${name} was called ${l.length} times.`, [...new Set(l.map(x => x.s))]);
  const open = steps.filter(s => s.tools_called.some(c => c.result_in_step == null));
  if (open.length) add('no_tool_result', `${open.length} ${open.length === 1 ? 'step' : 'steps'} asked for a tool whose result never came back here.`, open);
  const un = steps.filter(s => s.outcome !== 'checked correct' && !s.cache_hit && s.cost_usd > 0);
  if (un.length) add('not_checked', `No check called the answer correct in ${un.length} of ${steps.length} calls, so nothing is counted as saved for them.`, un, usd(un.map(s => s.cost_usd)));
  return out;
}

// The sessions that cost the most in a window, each with what stands out in it.
export function reviews(a, q = {}) {
  const limit = q.limit ? whole(q.limit, 'limit', 50) : 10, s = select(a, q);
  const top = db.prepare(`select r.session_id id, sum(r.actual_usd) c ${JOIN} ${s.where ? s.where + ' and' : 'where'} r.session_id is not null group by 1 order by c desc, max(r.id) desc limit :n`).all({ ...s.p, n: limit });
  return { scope: s.kind, data: top.map(({ id }) => { const { session, person, first, last, calls, cost_usd, review } = trace(a, id, q); return { session, person, first, last, calls, cost_usd, review }; }) };
}

// ---------- live ----------
// Calls finished since the id last, oldest first. last null: only where the ledger stands now.
export function newer(a, q, last) {
  const s = select(a, q);
  if (last == null) return { rows: [], last: db.prepare('select coalesce(max(id),0) m from requests').get().m };
  const rows = db.prepare(`select r.*, ${FAILED} failed, p.person ${JOIN} ${s.where ? s.where + ' and' : 'where'} r.id > :last order by r.id limit 200`).all({ ...s.p, last }).map(r => call(r, s.kind));
  return { rows, last: rows.at(-1)?.id ?? last };
}

// ---------- one month ----------
export function report(a, q = {}) {
  const month = q.month ?? new Date().toISOString().slice(0, 7);
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw err(400, 'month takes a month such as 2026-12');
  const at = n => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + n, 1)).toISOString().slice(0, 10);
  const { since, until, ...rest } = q, cut = { ...rest, since: at(0), until: at(1) }, now = summary(a, cut), before = summary(a, { ...rest, since: at(-1), until: at(0) }).totals;
  return { month, ...now, month_before: { month: at(-1).slice(0, 7), calls: before.calls, cost_usd: before.cost_usd }, by_pr: byTag(a, 'pr', cut).data, by_workflow: byTag(a, 'workflow', cut).data, by_job: byTag(a, 'job', cut), costliest_sessions: reviews(a, cut).data };
}
// The report as one table for a spreadsheet. A cell that a spreadsheet would run as a formula gets an apostrophe in front.
export function reportCsv(r) {
  const cell = v => { v = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(v) && !/^-?[\d.]+$/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v; };
  const cols = ['calls', 'tokens_in', 'tokens_out', 'cost_usd', 'not_checked_usd', 'list_price_usd', 'saved_usd', 'failed'], line = (part, name, x) => [r.month, part, name, ...cols.map(c => x[c])].map(cell).join(',');
  return [['month', 'part', 'name', ...cols].join(','), line('total', '', r.totals), ...(r.by_team ?? []).map(x => line('organisation', x.team, x)), ...(r.by_person ?? []).map(x => line('person', x.person ?? `key ${x.key_id}`, x)),
    ...r.by_model.map(x => line('model', x.model ?? 'failed', x)), ...r.by_day.map(x => line('day', x.day, x)), ...r.by_tag.map(x => line('tag', x.tag, x)),
    ...r.by_pr.map(x => line('pull request', `${x.repo ?? ''}#${x.value}`, x))].join('\r\n') + '\r\n';
}
