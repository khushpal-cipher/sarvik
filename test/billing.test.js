// Plans, spending past them, credit, top-ups, statements and commission (items 205 to 210), against a stand-in model and a stand-in payment service.
process.env.KIF_DB = ':memory:'; process.env.KIF_ADMIN_KEY = 'admin-secret'; process.env.KIF_KEYLESS = '0'; process.env.KIF_JUDGE_RATE = '0'; process.env.KIF_EMBED_URL = 'off'; process.env.KIF_BACKOFF_MS = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { inflateSync } from 'node:zlib';
let calls = 0;
const upstream = http.createServer((req, res) => { let raw = ''; req.on('data', c => raw += c); req.on('end', () => setTimeout(() => {
  calls++; res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'gpt-oss-20b', choices: [{ index: 0, message: { role: 'assistant', content: 'A perfectly fine answer about the topic.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50 } }));
}, raw.includes('SLOW') ? 200 : 0)); });
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;
const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { teamId, record, reserve, release, monthStart } = await import('../src/ledger.js');
const { issueKey, saveOrg, addMember } = await import('../src/orgs.js');
const B = await import('../src/billing.js');
const app = createApp(); await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.close(); upstream.close(); });

const COST = 0.000035; // one stand-in answer of gpt-oss-20b: 100 tokens at $0.17 and 50 at $0.36 a million
const org = (name, cap = null) => { saveOrg({ name, monthly_cap_usd: cap }); return issueKey({ team: name }).key; };
const ask = (key, text = 'hi', max = 50) => fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'kif/gpt-oss-20b', max_tokens: max, messages: [{ role: 'user', content: text }] }) });
const admin = (method, path, body) => fetch(base + path, { method, headers: { 'x-admin-key': 'admin-secret', 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
const spend = (team, usd, x = {}) => record({ team: teamId(team), key_id: null, tags: '{}', requested_model: 'm', baseline_model: null, tier_path: '[]', served_model: 'gpt-oss-20b', gates: '{}', tokens_in: 10, tokens_out: 5, actual_usd: usd, baseline_usd: usd, saved_usd: 0, cache_hit: 0, form_ok: 1, escalations: 0, gate_failed: 0, latency_ms: 1, upstream_ms: 1, features: '{}', route_reason: '', ...x });
const until = async f => { for (let i = 0; i < 200; i++) { if (f()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail('waited 2 s'); };
const credits = t => db.prepare('select coalesce(sum(amount),0) n from credits where team=?').get(teamId(t)).n;
const DAY = 864e5, NOW = Date.now(), NEXT = new Date(new Date(monthStart()).setUTCMonth(new Date(monthStart()).getUTCMonth() + 1)).getTime();
B.savePlan({ name: 'small', monthly_fee_usd: 10, included_usd: 5 });
B.savePlan({ name: 'large', monthly_fee_usd: 40, included_usd: 30, max_over_usd: 20 });

test('an organisation without a plan or credit is as before', async () => {
  const k = org('free'); spend('free', 1000);
  assert.equal((await ask(k)).status, 200);
  assert.deepEqual([B.roomOf('free'), B.billing('free').plan, B.billing('free').used_usd], [undefined, null, 1000.000035]);
});

test('a plan: exactly the allowance fits, a dearer plan holds at once, a cheaper one from next month, and a new month starts at 0', () => {
  org('acme'); B.saveBilling('acme', { plan: 'small' });
  spend('acme', 3);
  const hold = usd => reserve(null, null, usd, 60_000, Date.now(), { team: 'acme', cap: null, room: B.roomOf('acme') });
  assert.equal(hold(2.000001).scope, 'account');
  const h = hold(2); assert.ok(h.id, 'exactly what is left'); assert.equal(hold(0.000001).id, undefined, 'the running call counts'); release(h.id);
  spend('acme', 2);
  assert.deepEqual([B.billing('acme').allowance_left_usd, hold(0.000001).id], [0, undefined]);
  B.saveBilling('acme', { plan: 'large' });
  assert.equal(B.billing('acme').allowance_left_usd, 25);
  const down = B.saveBilling('acme', { plan: 'small' });
  assert.deepEqual([down.plan.name, down.from_next_month.name], ['large', 'small']);
  const later = B.billing('acme', NEXT + DAY);
  assert.deepEqual([later.plan.name, later.used_usd, later.allowance_left_usd], ['small', 0, 5]);
  B.savePlan({ name: 'small', monthly_fee_usd: 11, included_usd: 1 });
  assert.equal(B.billing('acme', NEXT + DAY).plan.included_usd, 5, 'terms already agreed keep their figures');
  B.savePlan({ name: 'small', monthly_fee_usd: 10, included_usd: 5 });
});

test('past the allowance: stopped before the call, or on to the set limit, with a word at 80% and at 100%', async () => {
  const k = org('over'); B.savePlan({ name: 'tiny', monthly_fee_usd: 0, included_usd: 0.001 }); B.saveBilling('over', { plan: 'tiny' });
  assert.equal((await ask(k)).headers.get('x-kif-warning'), null);
  spend('over', 0.0008);
  assert.match((await ask(k)).headers.get('x-kif-warning'), /over has used 83% of this month's allowance of \$0\.001/);
  spend('over', 0.00013);
  const n = calls, no = await ask(k), e = (await no.json()).error;
  assert.deepEqual([no.status, e.code, calls], [429, 'quota_exceeded', n], 'refused before any model is called');
  B.saveBilling('over', { over_limit_usd: 0.0005 });
  let ok = 0, last;
  for (let i = 0; i < 20; i++) { last = await ask(k); if (last.status !== 200) break; ok++; if (i === 2) assert.match(last.headers.get('x-kif-warning'), /all of this month's allowance.*past the plan, up to \$0\.0005/); }
  const b = B.billing('over');
  assert.deepEqual([last.status, ok > 5, b.used_usd <= 0.0015, b.over_usd > 0], [429, true, true, true], JSON.stringify(b));
});

test('credit: 20 calls at once never take it below 0, and every cent of it is a row', async () => {
  const k = org('prepaid'); B.addCredit('prepaid', { usd: 0.0005, note: 'by hand' });
  const got = await Promise.all(Array.from({ length: 20 }, () => ask(k, 'SLOW')));
  const ok = got.filter(r => r.status === 200).length;
  assert.ok(ok > 0 && ok < 20, `${ok} answered`);
  assert.equal(credits('prepaid'), 500 - 35 * ok);
  assert.equal(db.prepare(`select count(*) n from credits where team=? and kind='used' and request is not null`).get(teamId('prepaid')).n, ok);
  while ((await ask(k)).status === 200);
  assert.ok(credits('prepaid') >= 0);
  assert.throws(() => B.addCredit('prepaid', { usd: -1 }), /cannot be taken/);
  assert.throws(() => db.exec('update credits set amount=5'), /never changed/);
  assert.throws(() => db.exec('delete from credits'), /never deleted/);
});

test('the allowance is used before credit, and a larger one gives credit back', () => {
  org('both'); B.saveBilling('both', { plan: 'small' }); B.addCredit('both', { usd: 10 });
  spend('both', 4); assert.equal(credits('both'), 10e6);
  spend('both', 3); assert.equal(credits('both'), 8e6);
  B.saveBilling('both', { plan: 'large' }); assert.equal(credits('both'), 10e6);
  assert.deepEqual([B.billing('both').over_usd, B.billing('both').allowance_left_usd], [0, 23]);
});

test('top-up: 50 calls crossing the line at once cause one, the month limit holds, and a refused card stops after 3 tries', async () => {
  org('auto'); assert.throws(() => B.saveBilling('auto', { top_up: { below_usd: 1, add_usd: 5, month_max_usd: 10 } }), /no payment service/);
  process.env.KIF_PAYMENTS = 'stand-in';
  const real = B.service.charge; let asked = [];
  const paid = () => db.prepare(`select count(*) n from topups where team=? and state='paid'`).get(teamId('auto')).n;
  try {
    B.addCredit('auto', { usd: 6 }); B.saveBilling('auto', { top_up: { below_usd: 1, add_usd: 5, month_max_usd: 10 } });
    B.service.charge = async x => { asked.push(x); await new Promise(r => setTimeout(r, 30)); return { paid: true }; };
    for (let i = 0; i < 50; i++) spend('auto', 0.11);
    await until(() => paid() === 1); await new Promise(r => setTimeout(r, 60));
    assert.deepEqual([asked.length, asked[0].usd, credits('auto')], [1, 5, 5.5e6]);
    spend('auto', 5); await until(() => paid() === 2);
    spend('auto', 5); await new Promise(r => setTimeout(r, 60));
    assert.deepEqual([asked.length, credits('auto')], [2, 0.5e6], '$10 a month is the most');
    // refused
    org('poor'); B.addCredit('poor', { usd: 2 }); asked = []; B.service.charge = async x => { asked.push(x); return { paid: false }; };
    B.saveBilling('poor', { top_up: { below_usd: 5, add_usd: 5, month_max_usd: 50 } });
    for (let i = 0; i < 6; i++) { spend('poor', 0.01); await new Promise(r => setTimeout(r, 15)); }
    assert.deepEqual([asked.length, B.billing('poor').top_up.stopped, credits('poor')], [3, true, 1.94e6]);
    // the end of a payment is not known: asked again under the same id, and no second one starts
    org('lost'); B.addCredit('lost', { usd: 1 }); asked = []; B.service.charge = async x => { asked.push(x.id); throw new Error('timeout'); };
    B.saveBilling('lost', { top_up: { below_usd: 5, add_usd: 5, month_max_usd: 50 } }); await until(() => asked.length === 1);
    spend('lost', 0.01); await new Promise(r => setTimeout(r, 30)); assert.equal(asked.length, 1);
    B.service.charge = async x => { asked.push(x.id); return { paid: true }; };
    assert.equal(await B.topUp(teamId('lost'), Date.now() + 200_000), true);
    assert.deepEqual([asked[0] === asked[1], asked.length, credits('lost')], [true, 2, 5.99e6]);
  } finally { B.service.charge = real; delete process.env.KIF_PAYMENTS; }
});

test('a statement: the lines add up to the ledger to the micro-dollar, commission counts proven savings only, numbers have no gap, and a sent one cannot change', async () => {
  const month = new Date(monthStart()).toISOString().slice(0, 7), later = NEXT + DAY;
  Object.assign(process.env, { KIF_SELLER_NAME: 'Seller | Co', KIF_SELLER_TAX_NUMBER: 'TX-1', KIF_TAX_RATE: '20' });
  try {
    org('bill'); const { id } = db.prepare('select id from people where person=?').get(addMember('bill', { person: 'ada' }).person);
    B.saveBilling('bill', { plan: 'small', over_limit_usd: 50, commission_pct: 10, buyer: { name: 'Bill Ltd', address: '1 Road', tax_number: 'B-2' } }, NOW);
    for (let i = 0; i < 300; i++) spend('bill', 0.0333333 / 3, { person_id: i % 2 ? id : null, served_model: ['a', 'b', 'c'][i % 3] });
    spend('bill', 4, { baseline_usd: 24, correct_checked: 1 }); spend('bill', 1, { baseline_usd: 500 });
    const d = B.statement('bill', month), total = db.prepare('select sum(actual_usd) s from requests where team=?').get(teamId('bill')).s;
    assert.deepEqual([d.number, Math.round(d.lines.reduce((n, l) => n + l.usd * 1e6, 0)), Math.round(d.used_usd * 1e6)], [null, Math.round(total * 1e6), Math.round(total * 1e6)]);
    assert.deepEqual(d.charges, [{ what: `Plan small, ${month}`, usd: 10 }, { what: 'Use past the allowance', usd: 3.33 }, { what: 'Commission: 10% of $20.00 in proven savings', usd: 2 }]);
    assert.deepEqual([d.net_usd, d.tax_usd, d.total_usd], [15.33, 3.07, 18.4]);
    assert.throws(() => B.sendStatement('bill', { month }), /not over yet/);
    const s = B.sendStatement('bill', { month }, later);
    B.saveBilling('acme', {}); assert.throws(() => B.sendStatement('bill', { month }, later), /already has its number/);
    const t = B.sendStatement('acme', { month }, later);
    assert.equal(t.number, s.number + 1);
    B.saveBilling('bill', { buyer: { name: 'Other', reverse_charge: true }, commission_pct: 0 }); spend('bill', 7);
    assert.deepEqual(B.statement('bill', month, later), s, 'as it was sent');
    assert.throws(() => db.exec('update statements set month=0'), /never changed/); assert.throws(() => db.exec('delete from statements'), /never deleted/);
    B.saveBilling('both', { buyer: { reverse_charge: true } });
    const r = B.statement('both', month); assert.deepEqual([r.tax_usd, r.reverse_charge, r.net_usd], [0, true, 40]);
    const pdf = B.statementPdf(s), text = [...pdf.body.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(m => { try { return inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { return ''; } }).join('').replace(/<([0-9a-f]+)> Tj/g, (_, h) => Buffer.from(h, 'hex').toString('latin1'));
    for (const w of ['Statement 00000' + s.number, 'Seller | Co', 'Bill Ltd', 'TX-1', '18.40', 'ada', 'Tax 20%']) assert.ok(text.includes(w), w);
  } finally { for (const k of ['KIF_SELLER_NAME', 'KIF_SELLER_TAX_NUMBER', 'KIF_TAX_RATE']) delete process.env[k]; }
});

test('over HTTP: an admin sets it, the organisation reads its own, and erasing it keeps the amounts', async () => {
  org('web'); const j = async (...a) => { const r = await admin(...a); return [r.status, await r.json()]; };
  assert.deepEqual((await j('POST', '/api/plans', { name: 'web', monthly_fee_usd: 1, included_usd: 1 }))[1], { name: 'web', monthly_fee_usd: 1, included_usd: 1, max_over_usd: null });
  assert.equal((await j('POST', '/api/orgs/web/billing', { plan: 'web' }))[1].plan.name, 'web');
  assert.equal((await j('POST', '/api/orgs/web/credit', { usd: 3 }))[1].credit_usd, 3);
  for (const [path, body] of [['billing', { plan: 'none' }], ['billing', { commission_pct: 101 }], ['billing', { over_limit_usd: '5' }], ['credit', { usd: 0 }], ['credit', { usd: 'x' }], ['statements', { month: '2026-13' }]]) assert.ok([400, 404].includes((await j('POST', '/api/orgs/web/' + path, body))[0]), path);
  assert.equal((await j('GET', '/api/orgs/nobody/billing'))[0], 404);
  const reader = issueKey({ team: 'web', scopes: 'usage:team' }).key, get = (p, k) => fetch(base + p, { headers: { authorization: 'Bearer ' + k } });
  const month = new Date().toISOString().slice(0, 7);
  assert.equal((await (await get('/api/orgs/web/billing', reader)).json()).credit_usd, 3);
  assert.equal((await get('/api/orgs/both/billing', reader)).status, 403);
  const pdf = await get(`/api/orgs/web/statements/${month}.pdf`, reader);
  assert.deepEqual([pdf.headers.get('content-type'), Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()], ['application/pdf', '%PDF-']);
  const [, gone] = await j('DELETE', '/api/orgs/web/data', { confirm: 'web' });
  assert.deepEqual([gone.dry_run, gone.deleted.accounts, gone.billing_rows_kept, credits('web')], [false, 1, { plan_terms: 1, credits: 1, statements: 0 }, 3e6]);
});
