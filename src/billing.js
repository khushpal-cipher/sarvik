import { db, temporary } from './db.js';
import { teamId, monthStart } from './ledger.js';
import { locked } from './orgs.js';
import { makePdf } from './tools/pdf.js';
import { NAME } from './brand.js';

// Plans, credit and statements, on top of the ledger and in whole micro-dollars. What an organisation used in a month is the
// sum of its ledger rows and nothing else. It is paid for in this order: the plan's allowance, then prepaid credit, then
// spending past the plan up to a set limit. No money moves here: src/server.js has no payment provider, only a stand-in.
db.exec(`
create table if not exists plans (name text primary key, fee integer not null, included integer not null, max_over integer, created integer not null);
create table if not exists accounts (team text primary key, id text not null unique, over integer, below integer, top integer, month_max integer, rule_since integer, commission real not null default 0, buyer text not null default '{}');
-- which plan holds from when, with its figures as they were, so changing a plan does not change a month that is over
create table if not exists plan_terms (id integer primary key autoincrement, team text not null, plan text, fee integer not null, included integer not null, max_over integer, start integer not null);
create table if not exists credits (id integer primary key autoincrement, team text not null, amount integer not null, kind text not null, note text, month integer not null, request integer, created integer not null);
create index if not exists credits_team on credits (team, month);
create table if not exists topups (id integer primary key autoincrement, team text not null, amount integer not null, month integer not null, state text not null, tries integer not null, tried integer not null, created integer not null);
create unique index if not exists topups_one on topups (team) where state='running';
create table if not exists statements (number integer primary key, team text not null, month integer not null, body text not null, sent integer not null, unique (team, month));
create trigger if not exists credits_fixed_1 before update on credits begin select raise(abort, 'a credit row is never changed: add another'); end;
create trigger if not exists credits_fixed_2 before delete on credits begin select raise(abort, 'a credit row is never deleted: add another'); end;
create trigger if not exists statements_fixed_1 before update on statements begin select raise(abort, 'a sent statement is never changed'); end;
create trigger if not exists statements_fixed_2 before delete on statements begin select raise(abort, 'a sent statement is never deleted'); end;`);

const bad = (status, message, code = status === 404 ? 'not_found' : 'invalid_request') => Object.assign(new Error(message), { status, code });
const M = 1e6, usd = n => n == null ? null : n / M;
const nextMonth = m => { const d = new Date(m); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
const money = (v, what, { none = false, min = 0 } = {}) => {
  if (none && (v == null || v === '')) return null;
  const n = typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n) || n < min || Math.abs(n) > 1e8) throw bad(400, `${what} must be a number of dollars${min === 0 ? ', 0 or more' : ''}${none ? ', or null' : ''}`);
  return Math.round(n * M);
};
const text = (v, what, max = 300) => { if (v != null && (typeof v !== 'string' || v.length > max)) throw bad(400, `${what} must be a text of at most ${max} characters`); return v?.trim() ?? ''; };
const keeps = () => { if (temporary) throw bad(409, 'records are temporary on this host, so it would forget what was spent and paid: billing needs a host that keeps the database file', 'temporary_records'); };

const q = sql => { let s; return (...a) => (s ??= db.prepare(sql)).get(...a); };
const accountOf = q('select * from accounts where id=?');
const anyCredit = q('select 1 from credits where team=? limit 1');
const termsAt = q('select * from plan_terms where team=? and start<? order by start desc, id desc limit 1');
const spentIn = q('select coalesce(sum(actual_usd),0) s from requests where team=? and ts>=? and ts<?');
const drawnIn = q(`select coalesce(-sum(amount),0) n from credits where team=? and month=? and kind='used'`);
const sumOf = q('select coalesce(sum(amount),0) n from credits where team=?');
const balance = id => sumOf(id).n;

// One month of one organisation. over: used past the allowance and not paid from credit.
function monthOf(id, month) {
  const t = termsAt(id, nextMonth(month)), plan = t?.plan == null ? null : t, a = accountOf(id);
  const used = Math.round(spentIn(id, month, nextMonth(month)).s * M), included = plan?.included ?? 0, drawn = drawnIn(id, month).n;
  return { plan, used, included, drawn, credit: balance(id), over: Math.max(0, used - included - drawn), overMax: plan ? Math.min(a?.over ?? 0, plan.max_over ?? Infinity) : 0 };
}
// Billed at all: an organisation with a plan, or with credit. Any other one is as before, with its caps only.
const billed = (id, now) => !!(termsAt(id, nextMonth(monthStart(new Date(now))))?.plan || anyCredit(id));

// For the door (server.js) and reserve() in ledger.js, which calls left() under the write lock: what the organisation can
// still spend this month after its running calls. undefined when it is not billed.
export function roomOf(team, now = Date.now()) {
  const id = teamId(team);
  if (!billed(id, now)) return undefined;
  const at = t => monthOf(id, monthStart(new Date(t)));
  return {
    left: (heldUsd, t = Date.now()) => { const m = at(t); return Math.max(0, m.included + m.drawn + m.credit + m.overMax - m.used - Math.ceil(heldUsd * M)) / M; },
    note() {
      const m = at(Date.now());
      if (!m.included || m.used < m.included * 0.8) return null;
      const share = `${team} has used ${m.used >= m.included ? 'all' : Math.floor(100 * m.used / m.included) + '%'} of this month's allowance of $${usd(m.included)}`;
      return m.used < m.included ? share : share + (m.credit ? '; calls are now paid from its credit' : `; calls now count past the plan, up to $${usd(m.overMax)}`);
    },
    spent: () => `the organisation ${team} has nothing left to spend this month: its plan's allowance${at(Date.now()).overMax ? ', its credit and its limit past the plan are' : ' and its credit are'} used up`,
    topUp: () => void setImmediate(() => topUp(id).catch(() => {})),
  };
}

// Brings the credit list in line with the month's use, in the same transaction as the ledger row: what the allowance does not
// cover is taken from credit while there is any. A larger allowance later in the month gives credit back.
function square(id, now, request = null) {
  const month = monthStart(new Date(now)), m = monthOf(id, month), due = Math.max(0, m.used - m.included) - m.drawn, take = Math.min(due, m.credit);
  if (take) db.prepare(`insert into credits (team, amount, kind, note, month, request, created) values (?,?,'used',?,?,?,?)`).run(id, -take, take < 0 ? 'given back: the allowance grew' : null, month, request, now);
}
export function settled(id, now, request) {
  if (!id || !billed(id, now)) return;
  square(id, now, request);
  if (accountOf(id)?.top) setImmediate(() => topUp(id).catch(() => {}));
}

// ---- plans ----
export const listPlans = () => db.prepare('select * from plans order by fee, name').all().map(p => ({ name: p.name, monthly_fee_usd: usd(p.fee), included_usd: usd(p.included), max_over_usd: usd(p.max_over) }));
export function savePlan(b = {}) {
  keeps();
  const name = text(b.name, 'the plan name', 60);
  if (!/^[\w][\w .+-]*$/.test(name)) throw bad(400, 'the plan name must be 1 to 60 letters, digits, spaces or . _ - +');
  db.prepare('insert into plans (name, fee, included, max_over, created) values (?,?,?,?,?) on conflict(name) do update set fee=excluded.fee, included=excluded.included, max_over=excluded.max_over')
    .run(name, money(b.monthly_fee_usd, '"monthly_fee_usd"'), money(b.included_usd, '"included_usd"'), money(b.max_over_usd, '"max_over_usd"', { none: true }), Date.now());
  return listPlans().find(p => p.name === name);
}

const known = team => { if (!db.prepare('select 1 from orgs where team=?').get(team)) throw bad(404, `no organisation ${team}`); return teamId(team); };
const asPlan = t => t?.plan == null ? null : { name: t.plan, monthly_fee_usd: usd(t.fee), included_usd: usd(t.included), max_over_usd: usd(t.max_over) };

// GET /api/orgs/<name>/billing
export function billing(team, now = Date.now()) {
  const id = known(team), m = monthOf(id, monthStart(new Date(now))), a = accountOf(id), later = db.prepare('select * from plan_terms where team=? and start>? order by id desc limit 1').get(id, now);
  return { organisation: team, plan: asPlan(m.plan), ...(later && { from_next_month: asPlan(later) }), used_usd: usd(m.used), allowance_left_usd: usd(Math.max(0, m.included - m.used)),
    over_limit_usd: usd(a?.over ?? 0), over_usd: usd(m.over), credit_usd: usd(m.credit),
    top_up: a?.top ? { below_usd: usd(a.below), add_usd: usd(a.top), month_max_usd: usd(a.month_max), stopped: refusals(id, a) >= TRIES } : null, payments: payments() ?? null,
    commission_pct: a?.commission ?? 0, buyer: JSON.parse(a?.buyer ?? '{}'),
    credit_rows: db.prepare('select amount, kind, note, created from credits where team=? order by id desc limit 50').all(id).map(r => ({ ...r, amount: undefined, amount_usd: usd(r.amount) })),
    statements: db.prepare('select number, month, sent from statements where team=? order by month desc').all(id).map(s => ({ number: s.number, month: label(s.month), sent: s.sent })) };
}

// POST /api/orgs/<name>/billing: only what is sent is changed.
// A plan that costs more, or the first one, holds at once and for the whole month; a cheaper one, or none, from the next month.
const BUYER = ['name', 'address', 'tax_number'];
export function saveBilling(team, b = {}, now = Date.now()) {
  keeps();
  const id = known(team), set = {};
  if ('over_limit_usd' in b) set.over = money(b.over_limit_usd, '"over_limit_usd"', { none: true });
  if ('commission_pct' in b) { const n = b.commission_pct; if (typeof n !== 'number' || !(n >= 0 && n <= 100)) throw bad(400, '"commission_pct" must be a number from 0 to 100'); set.commission = n; }
  if ('buyer' in b) { const x = b.buyer ?? {}; if (typeof x !== 'object') throw bad(400, '"buyer" must be an object'); set.buyer = JSON.stringify({ ...Object.fromEntries(BUYER.map(k => [k, text(x[k], `"buyer.${k}"`)])), reverse_charge: x.reverse_charge === true }); }
  if ('top_up' in b) {
    const t = b.top_up;
    if (t && !payments()) throw bad(409, 'no payment service is connected, so nothing could be topped up. KIF_PAYMENTS=stand-in connects one that moves no money, for trying this out', 'not_configured');
    Object.assign(set, t ? { below: money(t.below_usd, '"top_up.below_usd"'), top: money(t.add_usd, '"top_up.add_usd"', { min: 0.01 }), month_max: money(t.month_max_usd, '"top_up.month_max_usd"', { min: 0.01 }) } : { below: null, top: null, month_max: null }, { rule_since: now });
    if (t && set.month_max < set.top) throw bad(400, '"top_up.month_max_usd" must be at least "top_up.add_usd"');
  }
  const p = b.plan == null ? null : db.prepare('select * from plans where name=?').get(String(b.plan));
  if (b.plan != null && !p) throw bad(404, `no plan ${String(b.plan).slice(0, 60)}`);
  locked(() => {
    db.prepare('insert or ignore into accounts (team, id) values (?,?)').run(team, id);
    for (const [c, v] of Object.entries(set)) db.prepare(`update accounts set ${c}=? where team=?`).run(v, team); // the names are the ones above
    if ('plan' in b) {
      const month = monthStart(new Date(now)), cur = termsAt(id, nextMonth(month)), up = p && (cur?.plan == null || p.fee > cur.fee || (p.fee === cur.fee && p.included >= cur.included));
      db.prepare('delete from plan_terms where team=? and start>?').run(id, now); // a change that had not begun
      if (p || cur?.plan != null) db.prepare('insert into plan_terms (team, plan, fee, included, max_over, start) values (?,?,?,?,?,?)').run(id, p?.name ?? null, p?.fee ?? 0, p?.included ?? 0, p?.max_over ?? null, up ? now : nextMonth(month));
      square(id, now);
    }
  });
  if (b.top_up) setImmediate(() => topUp(id).catch(() => {}));
  return billing(team, now);
}

// POST /api/orgs/<name>/credit { usd, note }: by hand. Below 0 corrects a mistake, down to an empty balance.
export function addCredit(team, b = {}, now = Date.now()) {
  keeps();
  const id = known(team), amount = money(b.usd, '"usd"', { min: -1e8 }), note = text(b.note, '"note"', 200) || null;
  if (!amount) throw bad(400, '"usd" must not be 0');
  return locked(() => {
    if (balance(id) + amount < 0) throw bad(409, `the credit is $${usd(balance(id))}, so $${usd(-amount)} cannot be taken from it`);
    db.prepare(`insert into credits (team, amount, kind, note, month, created) values (?,?,'added',?,?,?)`).run(id, amount, note, monthStart(new Date(now)), now);
    square(id, now);
    return { organisation: team, credit_usd: usd(balance(id)) };
  });
}

// ---- automatic top-up: below X add Y, at most Z a month ----
// charge({ id, usd, team }) answers { paid: true } or { paid: false, why }. The same id must never be charged twice: a try whose end
// is not known (a timeout, a crash) stays open and is asked again under its own id, and no other one starts before that.
// shortcut: a stand-in that moves no money; a real payment provider goes in here, with its own idempotency key set to id
const TRIES = 3, AGAIN_MS = 120_000;
export const payments = (env = process.env) => ['stand-in', 'stand-in-refuses'].includes(env.KIF_PAYMENTS) ? env.KIF_PAYMENTS : null;
export const service = { charge: async () => payments() === 'stand-in-refuses' ? { paid: false, why: 'the stand-in refuses every payment' } : { paid: true } };
const refusals = (id, a) => db.prepare(`select count(*) n from topups where team=:id and state='refused' and created>=:since and id > coalesce((select max(id) from topups where team=:id and state='paid'), 0)`).get({ id, since: a.rule_since ?? 0 }).n;

export async function topUp(id, now = Date.now()) {
  const job = locked(() => {
    const a = accountOf(id), month = monthStart(new Date(now));
    if (!a?.top || !payments()) return null;
    const open = db.prepare(`select * from topups where team=? and state='running'`).get(id);
    if (open) {
      if (now - open.tried < AGAIN_MS || open.tries >= TRIES) return null;
      db.prepare('update topups set tries=tries+1, tried=? where id=?').run(now, open.id);
      return { ...open, name: a.team };
    }
    const month_so_far = db.prepare(`select coalesce(sum(amount),0) n from topups where team=? and month=? and state='paid'`).get(id, month).n;
    if (balance(id) >= a.below || month_so_far + a.top > a.month_max || refusals(id, a) >= TRIES) return null;
    const { lastInsertRowid } = db.prepare(`insert into topups (team, amount, month, state, tries, tried, created) values (?,?,?,'running',1,?,?)`).run(id, a.top, month, now, now);
    return { id: Number(lastInsertRowid), amount: a.top, name: a.team };
  });
  if (!job) return null;
  const r = await service.charge({ id: `topup-${job.id}`, usd: usd(job.amount), team: job.name }); // throws: not known, so it stays open
  if (typeof r?.paid !== 'boolean') return null;
  return locked(() => {
    if (!db.prepare(`update topups set state=? where id=? and state='running'`).run(r.paid ? 'paid' : 'refused', job.id).changes) return null;
    if (r.paid) {
      const at = Date.now();
      db.prepare(`insert into credits (team, amount, kind, note, month, created) values (?,?,'topped up',?,?,?)`).run(id, job.amount, `top-up ${job.id} by the stand-in: no money moved`, monthStart(new Date(at)), at);
      square(id, at);
    }
    return r.paid;
  });
}

// ---- monthly statements ----
const label = m => new Date(m).toISOString().slice(0, 7);
const monthFrom = s => { const m = /^(20\d\d)-(0[1-9]|1[0-2])$/.exec(s ?? ''); if (!m) throw bad(400, 'the month must look like 2026-11'); return Date.UTC(m[1], m[2] - 1, 1); };
const cents = micro => Math.round(micro / 1e4);
// whole micro-dollars for every line that still add up to the total: the largest remainders get what rounding down left over
function share(lines, total) {
  for (const l of lines) l.micro = Math.floor(l.s * M);
  let rest = total - lines.reduce((n, l) => n + l.micro, 0);
  for (const l of [...lines].sort((a, b) => (b.s * M - b.micro) - (a.s * M - a.micro))) { if (rest <= 0) break; l.micro++; rest--; }
  return lines;
}

// Whether tax may be charged, and at which rate, is a question for a tax adviser: these are only the fields.
function compute(team, id, month) {
  const env = process.env, m = monthOf(id, month), end = nextMonth(month), a = accountOf(id), buyer = JSON.parse(a?.buyer ?? '{}');
  const rows = db.prepare(`select p.person, r.served_model model, count(*) requests, coalesce(sum(r.tokens_in),0) tokens_in, coalesce(sum(r.tokens_out),0) tokens_out, coalesce(sum(r.actual_usd),0) s
    from requests r left join people p on p.id=r.person_id where r.team=? and r.ts>=? and r.ts<? group by r.person_id, r.served_model order by p.person is null, p.person, s desc`).all(id, month, end);
  const lines = share(rows, m.used).map(({ s, micro, person, model, ...r }) => ({ person: person ?? 'Team keys', model: model ?? 'no answer', ...r, usd: usd(micro) }));
  // commission: a share of proven savings only, those of answers a real check found right
  const saved = Math.max(0, Math.round(db.prepare('select coalesce(sum(baseline_usd-actual_usd),0) s from requests where team=? and ts>=? and ts<? and correct_checked=1').get(id, month, end).s * M));
  const pct = a?.commission ?? 0, charges = [
    ...(m.plan ? [{ what: `Plan ${m.plan.plan}, ${label(month)}`, cents: cents(m.plan.fee) }] : []),
    ...(m.over ? [{ what: 'Use past the allowance', cents: cents(m.over) }] : []),
    ...(pct ? [{ what: `Commission: ${pct}% of $${(saved / M).toFixed(2)} in proven savings`, cents: Math.round(saved * pct / 100 / 1e4) }] : [])];
  const net = charges.reduce((n, c) => n + c.cents, 0), rate = Math.min(100, Math.max(0, Number(env.KIF_TAX_RATE) || 0)), reverse = buyer.reverse_charge === true, tax = reverse ? 0 : Math.round(net * rate / 100);
  return { organisation: team, month: label(month), currency: 'USD',
    seller: { name: env.KIF_SELLER_NAME || NAME, address: env.KIF_SELLER_ADDRESS || '', tax_number: env.KIF_SELLER_TAX_NUMBER || '' }, buyer: { name: buyer.name || team, address: buyer.address ?? '', tax_number: buyer.tax_number ?? '' },
    lines, used_usd: usd(m.used), included_usd: usd(m.included), from_credit_usd: usd(m.drawn), over_usd: usd(m.over),
    charges: charges.map(c => ({ what: c.what, usd: c.cents / 100 })), net_usd: net / 100, tax_rate_pct: reverse ? 0 : rate, reverse_charge: reverse, tax_usd: tax / 100, total_usd: (net + tax) / 100 };
}
// A month's statement: the sent one as it was sent, else a draft worked out now.
export function statement(team, when, now = Date.now()) {
  const id = known(team), month = monthFrom(when), s = db.prepare('select * from statements where team=? and month=?').get(id, month);
  if (month > now) throw bad(400, 'that month has not begun');
  return s ? { number: s.number, sent: new Date(s.sent).toISOString(), ...JSON.parse(s.body) } : { number: null, sent: null, ...compute(team, id, month) };
}
// POST /api/orgs/<name>/statements { month }: gives it the next number and fixes it. The numbers run over every organisation, with no gap.
export function sendStatement(team, b = {}, now = Date.now()) {
  keeps();
  const id = known(team), month = monthFrom(b.month);
  if (now < nextMonth(month)) throw bad(409, `${b.month} is not over yet: its figures can still change`);
  locked(() => {
    if (db.prepare('select 1 from statements where team=? and month=?').get(id, month)) throw bad(409, `the statement for ${b.month} already has its number and cannot change`);
    const body = compute(team, id, month);
    if (!body.lines.length && !body.charges.length) throw bad(400, `${team} used nothing in ${b.month} and had no plan`);
    db.prepare('insert into statements (number, team, month, body, sent) select coalesce(max(number),0)+1, ?, ?, ?, ? from statements').run(id, month, JSON.stringify(body), now);
  });
  return statement(team, b.month, now);
}

const esc = s => String(s).replace(/`/g, "'").replace(/\s+/g, ' ').replace(/[\\*_{}[\]()#+!|-]/g, '\\$&');
const $ = (n, d = 2) => `$${n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const row = (...c) => `| ${c.join(' | ')} |`;
export function statementPdf(s) {
  const who = (t, p) => [`**${t}**`, '', ...[p.name, p.address, p.tax_number && `Tax number: ${p.tax_number}`].filter(Boolean).flatMap(l => [esc(l), ''])];
  const title = s.number ? `Statement ${String(s.number).padStart(6, '0')}` : 'Draft statement';
  return makePdf([`# ${title}`, '', `Month: ${s.month}`, '', s.sent ? `Date: ${s.sent.slice(0, 10)}` : 'A draft: it has no number, and its figures can still change.', '',
    ...who('From', s.seller), ...who('To', s.buyer), '## To pay', '', row('What', 'US dollars'), row('---', '---:'), ...s.charges.map(c => row(esc(c.what), $(c.usd))),
    row('Net', $(s.net_usd)), ...(s.tax_rate_pct || s.reverse_charge ? [row(s.reverse_charge ? 'Tax: reverse charge, the customer accounts for it' : `Tax ${s.tax_rate_pct}%`, $(s.tax_usd))] : []), row('**Total**', `**${$(s.total_usd)}**`), '',
    '## What was used', '', `Used: ${$(s.used_usd, 6)}. In the plan: ${$(s.included_usd, 6)}. Paid from credit: ${$(s.from_credit_usd, 6)}. Past the allowance: ${$(s.over_usd, 6)}.`, '',
    row('Person', 'Model', 'Requests', 'Tokens in', 'Tokens out', 'US dollars'), row('---', '---', '---:', '---:', '---:', '---:'),
    ...s.lines.map(l => row(esc(l.person), esc(l.model), l.requests, l.tokens_in, l.tokens_out, $(l.usd, 6))), row('**All**', '', s.lines.reduce((n, l) => n + l.requests, 0), '', '', `**${$(s.used_usd, 6)}**`)].join('\n'), { title });
}
