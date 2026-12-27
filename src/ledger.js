import { db } from './db.js';
import { costByTag } from './status.js';
import { createHash } from 'node:crypto';
import { settled } from './billing.js';
// The ledger never holds a customer name: the team is stored as a short hash, like the key id.
export const personId = (team, person) => 'p_' + createHash('sha256').update(team + '\0' + person).digest('hex').slice(0, 12);
export const teamId = team => team == null ? null : 't_' + createHash('sha256').update(String(team)).digest('hex').slice(0, 12);

// Which conversation a call belongs to: the id the client sent, else its first user message, which stays the same from
// turn to turn. The gateway key is part of it, and only the hash is kept. null = nothing to go by.
// shortcut: two chats of one key that open with the same words and send no id count as one session
export function sessionId(body, ctx) {
  const by = ctx.session ? 'id:' + ctx.session : JSON.stringify(body.messages?.find(m => m.role === 'user')?.content);
  return by ? 's_' + createHash('sha256').update((ctx.keyId ?? '') + '\0' + by).digest('hex').slice(0, 12) : null;
}

// Tokens times published price (USD per 1M), nothing modelled. Rounded to 8 decimals where it is summed.
// long: the prices of the whole call once its prompt is over so many tokens. cached and written: the part of tin that came
// from the provider's prompt cache or went into it, which some models price apart.
export const cost = (price, tin, tout, { cached = 0, written = 0 } = {}) => {
  const p = price.long && tin > price.long.over ? price.long : price;
  return ((tin - cached - written) * p.in + cached * (p.cached ?? p.in) + written * (p.cache_write ?? p.in)) / 1e6 + tout * p.out / 1e6;
};
export const r8 = x => Math.round(x * 1e8) / 1e8;

// attempts: every model call made for this request (classifier, failed tries, judge), each {price, tin, tout}.
// final: tokens of the answer actually returned. Baseline prices the final answer only.
// correct: a real check said the answer is right (gates.js). Only then is the difference a proven saving.
export function settle({ attempts, final, baseline, factor = 1, correct, cacheHit }) {
  const actual = cacheHit ? 0 : r8(attempts.reduce((s, a) => s + cost(a.price, a.tin, a.tout, a), 0));
  const base = r8(cost(baseline, final.tin * factor, final.tout * factor, final));
  return { actual, baseline: base, saved: correct ? r8(base - actual) : 0 };
}

// The row and what it takes from an organisation's credit (billing.js) are written together or not at all.
export function record(r) {
  const ts = Date.now();
  db.exec('savepoint ledger_row');
  try { const id = insert({ ts, ...r }); settled(r.team, ts, id); db.exec('release ledger_row'); }
  catch (e) { db.exec('rollback to ledger_row; release ledger_row'); throw e; }
}
function insert(r) {
  return Number(db.prepare(`insert into requests (ts,team,key_id,tags,requested_model,baseline_model,tier_path,served_model,gates,
    tokens_in,tokens_out,actual_usd,cash_usd,baseline_usd,saved_usd,cache_hit,form_ok,correct_checked,escalations,gate_failed,latency_ms,upstream_ms,features,route_reason,correlation_id,attempts,person_id,sources,endpoint,tool_trail,compression,tokens_est,session_id)
    values (:ts,:team,:key_id,:tags,:requested_model,:baseline_model,:tier_path,:served_model,:gates,
    :tokens_in,:tokens_out,:actual_usd,0,:baseline_usd,:saved_usd,:cache_hit,:form_ok,:correct_checked,:escalations,:gate_failed,:latency_ms,:upstream_ms,:features,:route_reason,:correlation_id,:attempts,:person_id,:sources,:endpoint,:tool_trail,:compression,:tokens_est,:session_id)`)
    .run({ correlation_id: null, attempts: null, person_id: null, sources: null, endpoint: null, tool_trail: null, compression: null, tokens_est: null, session_id: null, correct_checked: 0, ...r }).lastInsertRowid);
}

// Two levels: form_ok (complete, valid, compiles) and correct_checked (a real check says the answer is right). A saving
// counts the second only; what was spent on the rest is reported next to it, never hidden.
const SAVED = 'sum(case when correct_checked then baseline_usd-actual_usd else 0 end)';

// Calendar month in UTC, the window every monthly limit uses.
export const monthStart = (now = new Date()) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
export const personSpent = (id, since = monthStart()) =>
  db.prepare('select coalesce(sum(actual_usd),0) s, count(*) n from requests where person_id=? and ts>=?').get(id, since);

// What a key, a person or an organisation has spent this month, and what its running calls still hold. An
// organisation's id is teamId(team). A hold older than ttl belongs to a request that died: it no longer counts.
const COL = { key: 'key_id', person: 'person_id', org: 'team' };
export const used = (kind, id, ttl, now = Date.now()) => db.prepare(`select
  (select coalesce(sum(actual_usd),0) from requests where ${COL[kind]}=:id and ts>=:start) spent,
  (select coalesce(sum(amount_usd),0) from reservations where ${COL[kind]}=:id and created>=:alive) held`)
  .get({ id, start: monthStart(new Date(now)), alive: now - ttl });

// An organisation's spend is every call of its team, whether the key belongs to a person or not.
export const orgSpent = (team, since = monthStart()) =>
  db.prepare('select coalesce(sum(actual_usd),0) s from requests where team=? and ts>=?').get(teamId(team), since).s;

// Check and hold under the write lock (BEGIN IMMEDIATE), so two requests, even from two processes on one
// ledger, can never both take the same remaining budget. Holds older than ttl belong to a request that died
// before settling; they stop counting and are cleared. The person (pid, cap), org { team, cap } and key { id, cap }
// are checked together; a cap of null is no cap. org.room (billing.js) is what a plan and credit leave. The hold names all three, so it counts wherever a cap is looked at next.
export function reserve(pid, cap, amount, ttl, now = Date.now(), org = null, key = null) {
  db.exec('begin immediate');
  try {
    db.prepare('delete from reservations where created < ?').run(now - ttl);
    const team = teamId(org?.team);
    let least = { left: Infinity };
    for (const [scope, id, max] of [['person', pid, cap], ['org', team, org?.cap], ['key', key?.id, key?.cap]]) {
      if (max == null) continue;
      const u = used(scope, id, ttl, now), left = Math.max(0, max - u.spent - u.held);
      if (left < least.left) least = { left, scope, held: u.held };
    }
    if (org?.room) {
      const { held } = used('org', team, ttl, now), left = org.room.left(held, now);
      if (left < least.left) least = { left, scope: 'account', held };
    }
    // the reads and the insert share one write lock, so no other hold can land between them
    const out = amount <= least.left
      ? { id: Number(db.prepare('insert into reservations (person_id, key_id, team, amount_usd, created) values (?,?,?,?,?)').run(pid ?? '', key?.id ?? null, team, amount, now).lastInsertRowid) }
      : least;
    db.exec('commit');
    return out;
  } catch (e) { db.exec('rollback'); throw e; }
}
// Settling is the ledger row the pipeline already wrote; this drops the hold that stood in for it.
export const release = id => db.prepare('delete from reservations where id=?').run(id);

export function stats() {
  const t = db.prepare(`select count(*) n, sum(actual_usd) actual, sum(baseline_usd) baseline, ${SAVED} saved,
    sum(case when correct_checked then baseline_usd else 0 end) vbase, sum(cache_hit) hits,
    sum(case when escalations>0 then 1 else 0 end) esc, sum(case when cache_hit=0 then 1 else 0 end) live,
    sum(case when correct_checked is not 1 then actual_usd else 0 end) unverified_cost, sum(correct_checked is not 1) unverified, sum(form_ok=0) form_failed, sum(case when form_ok=0 then actual_usd else 0 end) form_failed_cost, group_concat(distinct baseline_model) baselines,
    avg(case when cache_hit=0 then latency_ms-upstream_ms end) overhead,
    sum(case when correct_checked and cache_hit=0 then baseline_usd-actual_usd else 0 end) by_routing,
    sum(case when correct_checked and cache_hit=1 then baseline_usd-actual_usd else 0 end) by_cache,
    sum(json_extract(compression,'$.net_usd')) comp_net, count(compression) comp_n,
    sum(case when json_extract(compression,'$.outcome')='loss' then 1 else 0 end) comp_loss from requests`).get();
  const pct = (a, b) => b ? +(100 * a / b).toFixed(1) : 0;
  const group = `count(*) n, sum(actual_usd) actual, sum(case when correct_checked is not 1 then actual_usd else 0 end) unchecked, ${SAVED} saved`;
  return {
    totals: { requests: t.n, actual_usd: t.actual ?? 0, baseline_usd: t.baseline ?? 0, saved_usd: t.saved ?? 0,
      avg_overhead_ms: Math.round(t.overhead ?? 0), unverified_cost_usd: t.unverified_cost ?? 0,
      failed_requests: t.form_failed ?? 0, failed_spend_pct: pct(t.form_failed_cost, t.actual),
      // failed, or not checked for correctness: never shown apart from the figures it qualifies
      unverified_requests: t.unverified ?? 0, unverified_spend_pct: pct(t.unverified_cost, t.actual), baseline_models: t.baselines?.split(',') ?? [],
      saving_pct: pct(t.saved, t.vbase), cache_hit_pct: pct(t.hits, t.n), escalation_pct: pct(t.esc, t.live) },
    // Three levers. Routing and cache make up saved_usd; compression is separate (its tokens never reach the routing
    // baseline, which is priced on the tokens actually sent), so the three never count the same dollar twice.
    levers: { routing_usd: t.by_routing ?? 0, cache_usd: t.by_cache ?? 0,
      compression: { requests: t.comp_n, losses: t.comp_loss ?? 0, net_usd_est: r8(t.comp_net ?? 0) } },
    compressed: db.prepare(`select id, ts, served_model, compression from requests where compression is not null order by id desc limit 20`).all(),
    by_model: db.prepare(`select served_model model, ${group} from requests group by served_model order by saved desc`).all(),
    by_tag: costByTag(db),
    people: db.prepare(`select p.team, p.person, p.monthly_cap_usd, count(r.id) requests, coalesce(sum(r.actual_usd),0) spent_usd
      from people p left join requests r on r.person_id = p.id and r.ts >= ? group by p.id order by p.team, p.person`).all(monthStart()),
    recent: db.prepare(`select id,ts,correlation_id,team,tags,sources,endpoint,tool_trail,served_model,route_reason,tier_path,actual_usd,baseline_usd,
      case when correct_checked then baseline_usd-actual_usd else 0 end saved_usd,form_ok,correct_checked,cache_hit,gate_failed,escalations,latency_ms,upstream_ms
      from requests order by id desc limit 50`).all(),
  };
}
