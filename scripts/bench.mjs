#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// One working day for a small company, driven through the gateway over HTTP.
// KIF_BENCH_MODE=keyless (default, 24 requests spaced 46 s) | fast (GROQ_API_KEY, 300 requests) | replay (bench/fixtures.json, no network)
// KIF_BENCH_FIXTURES: fixtures file (default bench/fixtures.json). KIF_BENCH_MD: file to write the table into (default BENCH.md, empty = don't). KIF_BENCH_JSON: also write the summary as JSON.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MODE = process.env.KIF_BENCH_MODE || 'keyless';
const FIXTURES = process.env.KIF_BENCH_FIXTURES || join(ROOT, 'bench/fixtures.json');
const MD = process.env.KIF_BENCH_MD ?? join(ROOT, 'BENCH.md');
const SPACING_MS = 46_000;
if (!['keyless', 'fast', 'replay'].includes(MODE)) { console.error('KIF_BENCH_MODE is keyless, fast or replay'); process.exit(2); }
if (MODE === 'fast' && !process.env.GROQ_API_KEY) { console.error('fast mode needs GROQ_API_KEY (free tier at console.groq.com)'); process.exit(2); }
if (MODE === 'replay' && !existsSync(FIXTURES)) { console.error('replay needs bench/fixtures.json: run KIF_BENCH_MODE=keyless npm run bench first'); process.exit(2); }

// ---------- the workload: deterministic, so every mode sends the same requests ----------
const rng = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pick = (r, a) => a[Math.floor(r() * a.length)];
const fill = (target, gen) => { let s = ''; while (s.length < target) s += gen() + '\n\n'; return s.trim(); };
// 2000 to 6000 tokens at 4 characters a token. The keyless tier refuses prompts over 16,000 characters (its 413),
// so keyless runs (and replays of them) use 6,000 to 14,000 characters of context instead.
const KEYLESS_MAX_CHARS = 16_000;
let size = r => 8000 + Math.floor(r() * 16000);
const sizeFor = mode => mode === 'keyless' ? r => 6000 + Math.floor(r() * 8000) : r => 8000 + Math.floor(r() * 16000);

const NAMES = ['Asha Rao', 'Daniel Weber', 'Meera Iyer', 'Tom Becker', 'Priya Nair', 'Lukas Braun', 'Sara Khan', 'Jonas Vogel'];
const AGENTS = ['Nina (support)', 'Ravi (support)', 'Elif (billing)', 'Marco (tier 2)'];
const PRODUCTS = ['Team plan', 'Pro plan', 'annual Business plan', 'starter kit', 'router bundle'];
const THREAD = [
  o => `Customer (${o.name}): I ordered the ${o.product} on ${o.date} and order ${o.order} still shows "processing". I was told it would ship within two working days. Can someone check what is going on? I need it for a client visit next week.`,
  o => `Customer (${o.name}): Invoice ${o.invoice} charges me twice for the ${o.product}. My card statement shows both payments of ${o.amount} EUR. Please fix this before the next billing run, our finance team closes the month on Friday.`,
  o => `Customer (${o.name}): I can sign in on my laptop but the mobile app says "session expired" every time I open it. I reinstalled it twice and cleared the cache. The account email is the one on this ticket.`,
  o => `Customer (${o.name}): We added ${o.seats} seats yesterday and the admin page still shows the old seat count. Our new hires cannot accept their invitations and are blocked from onboarding.`,
  o => `Agent (${pick(o.r, AGENTS)}): Thanks for the details. Order ${o.order} is in the warehouse queue. It was held because the address line had no postcode. I added it from your profile and released the hold; you will get tracking once the label prints.`,
  o => `Agent (${pick(o.r, AGENTS)}): I checked the billing log for ${o.invoice}. The second charge is a pending authorisation, not a capture, and should drop off within five working days. If it does not, reply here and I will reverse it by hand.`,
  o => `Agent (${pick(o.r, AGENTS)}): I reset the mobile sessions on the account and asked engineering to look at the token refresh. Please update the app to the latest version and sign in again, then tell me if it still logs you out.`,
  o => `Agent (${pick(o.r, AGENTS)}): Seat changes take up to an hour to reach the admin page. I forced a sync. Ask your new hires to open the invitation link again; links stay valid for seven days.`,
  o => `Internal note: customer since ${o.year}, ${o.seats} seats, no earlier escalations. Company card on file. No credits without a team lead's approval. Tone: friendly, short answers preferred.`,
  o => `Internal note: the warehouse reports a backlog on the ${o.product} line this week, cleared by Thursday at the latest. Share the tracking link as soon as it exists.`,
  o => `System: status changed from "open" to "waiting on customer" by automation rule 14 after 48 hours without a reply. SLA clock paused.`,
  o => `System log: payment.retry attempt=${1 + Math.floor(o.r() * 4)} result=declined code=do_not_honor gateway=stripe-eu amount=${o.amount} currency=EUR`,
];
function thread(r, ticket) {
  const o = { r, name: pick(r, NAMES), product: pick(r, PRODUCTS), date: `2026-12-${String(1 + Math.floor(r() * 12)).padStart(2, '0')}`,
    order: `ORD-${10000 + Math.floor(r() * 89999)}`, invoice: `INV-${2026}${Math.floor(r() * 9000) + 1000}`,
    amount: (20 + Math.floor(r() * 400)).toFixed(2), seats: 2 + Math.floor(r() * 40), year: 2019 + Math.floor(r() * 7) };
  return `Ticket ${ticket}, full thread (oldest first):\n\n` + fill(size(r), () => pick(r, THREAD)(o));
}

const KB = (() => {
  const r = rng(7);
  const core = [
    'Refunds on annual plans: an annual plan can be refunded in full within 30 days of purchase. After 30 days, the refund is prorated for the unused full months, minus any discount applied at purchase. To ask for a refund, open Settings, Billing, Request refund, or reply to the invoice email. Refunds reach the original card in 5 to 10 working days.',
    'Refunds on monthly plans: monthly plans are not refunded for the current month. Cancelling stops the next renewal and keeps access until the end of the paid month.',
  ];
  const other = [
    'Delivery: hardware ships from the Rotterdam warehouse within two working days. Delivery inside the EU takes 2 to 5 working days; India takes 6 to 10 working days and import duties are paid by the recipient.',
    'Cancellation: an owner can cancel from Settings, Billing, Cancel plan. Data stays available for export for 30 days after the plan ends, then it is deleted.',
    'Pricing: prices are per seat per month and exclude VAT. Changing plans mid-cycle is prorated to the day. Volume pricing starts at 50 seats and is quoted by sales.',
    'Errors: error E401 means the session token expired; signing in again fixes it. E409 means two admins edited the same record; reload and repeat the change. E503 is a temporary outage; status.example.com has live updates.',
    'Security: two-factor sign-in can be enforced for the whole workspace. Audit logs are kept for one year on Business plans and 90 days on Team plans.',
    'Seats: seats added mid-cycle are billed prorated on the next invoice. Removing a seat frees it immediately but does not refund the current cycle.',
    'Invoices: invoices are issued on the first of the month in EUR. A VAT ID added before the invoice date removes VAT for eligible EU businesses. Corrected invoices replace the original and keep its number with a suffix.',
    'Data export: owners can export all workspace data as JSON from Settings, Data. Large exports are emailed as a download link valid for 24 hours.',
  ];
  return 'Support knowledge base, billing and delivery (version kb-2026-12-14):\n\n' + core.join('\n\n') + '\n\n' +
    fill(9000, () => pick(r, other));
})();
const REFUND = ['How do I get a refund on my annual plan?', 'How can I get a refund for my annual plan?',
  'How do I get my annual plan refunded?', 'Can I get a refund on the annual plan?', 'What do I do to get a refund on my annual plan?'];
const OTHER_Q = n => [`Ticket SUP-${n}: the customer asks how long delivery to Pune takes for order ORD-${n}7 and who pays the import duty.`,
  `Ticket SUP-${n}: the customer asks what error E409 means after editing seat ${n % 40} and how to get past it.`][n % 2];

const VERBS = ['applyRefund', 'loadSession', 'syncSeats', 'formatInvoice', 'retryPayment', 'parseWebhook', 'issueCredit', 'closeTicket'];
const hunk = (r, i) => {
  const name = pick(r, VERBS) + i, line = 1 + i * 24;
  return [`@@ -${line},14 +${line},17 @@ export async function ${name}(db, input) {`,
    `-  const row = await db.get('select * from ${pick(r, ['orders', 'sessions', 'seats', 'invoices'])} where id = ?', input.id);`,
    `+  const row = await db.get('select * from ${pick(r, ['orders', 'sessions', 'seats', 'invoices'])} where id = ?', String(input.id));`,
    `+  if (!row) throw new NotFoundError('${name}: no row for ' + input.id);`,
    `   const amount = Math.round(row.amount * 100) / 100;`,
    `-  if (amount > input.limit) return { ok: false };`,
    `+  if (amount > input.limit) return { ok: false, reason: 'over_limit', amount };`,
    `   await db.run('update ledger set settled = 1 where ref = ?', row.ref);`,
    `+  await audit.log({ action: '${name}', ref: row.ref, by: input.userId });`,
    `   return { ok: true, amount };`, ` }`].join('\n');
};
const TRACE = `TypeError: Cannot read properties of undefined (reading 'userId')
    at getSession (/srv/web-app/src/session.js:42:23)
    at async requireAuth (/srv/web-app/src/middleware/auth.js:17:19)
    at async /srv/web-app/src/routes/billing.js:88:5
    at async Server.handle (/srv/web-app/node_modules/router/index.js:211:9)`;
const otherTrace = n => `RangeError: Invalid time value (request ${n})
    at Date.toISOString (<anonymous>)
    at formatInvoice (/srv/shop-api/src/invoice.js:${100 + n % 50}:31)
    at async /srv/shop-api/src/routes/invoices.js:${30 + n % 20}:12`;
const SOURCE = (() => { const r = rng(11); return 'Source of web-app/src (session.js, auth.js, billing.js):\n\n```js\n' +
  fill(10000, () => hunk(r, Math.floor(r() * 90)).split('\n').filter(l => !l.startsWith('-') && !l.startsWith('@@')).map(l => l.replace(/^[+ ]/, '')).join('\n')) + '\n```'; })();

const GUIDE = ['Getting started', 'Inviting your team', 'Billing and invoices', 'Connecting your warehouse', 'Security settings', 'Exporting data'];
const GUIDE_P = [
  t => `${t}: open the admin console and choose the workspace you want to change. Every change is logged with who made it and when, and owners get a weekly digest of the changes.`,
  t => `${t}: settings saved here apply to every seat in the workspace within a few minutes. Members who are signed in see the change after their next page load.`,
  t => `${t}: if a step fails, the console shows an error code. Codes starting with E4 are fixable by you; codes starting with E5 are ours, and the status page says when they are resolved.`,
  t => `${t}: admins can delegate this task to a member with the "billing" or "security" role. Delegated members cannot remove owners or change the plan.`,
  t => `${t}: the API offers the same operation for automation. Requests are limited to 600 a minute per workspace and must carry an idempotency key when they create records.`,
];
const guide = r => 'Guide DOC-7, help centre draft:\n\n' + fill(size(r), () => pick(r, GUIDE_P)(pick(r, GUIDE)));

// The day: 24 slots, interleaved the way a queue really arrives. fast mode cycles it 12.5 times with fresh tickets.
const DAY = ['triage', 'refund', 'review', 'trace', 'summarise', 'refund', 'triage', 'rewrite', 'explain', 'refund', 'review',
  'summarise', 'triage', 'refund', 'trace', 'rewrite', 'answer', 'review', 'triage', 'refund', 'summarise', 'explain', 'rewrite', 'answer'];
const SYS = {
  triage: 'You triage support tickets. Reply with JSON only: {"category": string, "priority": "low"|"normal"|"high", "needs_human": boolean, "summary": string}.',
  answer: 'You are a support agent. Answer the customer in under 120 words using only the knowledge base.',
  review: 'You review pull requests. List real bugs first, then style. If you propose code, put it in one complete ```js block.',
  explain: 'You are a senior engineer. Explain the cause of the error and the fix in under 150 words.',
  docs: 'You edit help-centre documentation for customers. Plain English, no marketing.',
};
export function workload(n, mode = 'fast') {
  size = sizeFor(mode);
  const out = [];
  let refundSlot = 0;
  for (let i = 0; i < n; i++) {
    const slot = DAY[i % 24], r = rng(1000 + i), t = 1000 + i;
    const it = { i, cwd: 'support-desk' };
    if (slot === 'triage') Object.assign(it, { type: 'support.triage', task: 'json', tags: `ticket=SUP-${t}`, body: {
      response_format: { type: 'json_object' }, messages: [{ role: 'system', content: SYS.triage },
        { role: 'user', content: thread(r, `SUP-${t}`) + `\n\nTriage ticket SUP-${t}. JSON only.` }] } });
    else if (slot === 'refund' || slot === 'answer') Object.assign(it, { type: 'support.answer', task: 'text', compress: true, tags: `ticket=SUP-${t}`,
      body: { messages: [{ role: 'system', content: SYS.answer }, { role: 'user', content: KB },
        { role: 'assistant', content: 'I have the knowledge base. What does the customer ask?' },
        { role: 'user', content: slot === 'refund' ? REFUND[refundSlot++ % REFUND.length] : OTHER_Q(t) }] } });
    else if (slot === 'review') { const pr = i % 2 ? 502 : 431;
      Object.assign(it, { type: 'dev.review', task: 'code', cwd: pr === 431 ? 'shop-api' : 'web-app', body: { messages: [
        { role: 'system', content: SYS.review },
        { role: 'user', content: `Review change ${t} on PR #${pr}:\n\n\`\`\`diff\n` + fill(size(r), () => hunk(r, Math.floor(r() * 400))) + '\n```' }] } }); }
    else if (slot === 'trace' || slot === 'explain') Object.assign(it, { type: 'dev.explain', task: 'text', compress: true, cwd: 'web-app',
      body: { messages: [{ role: 'system', content: SYS.explain }, { role: 'user', content: SOURCE },
        { role: 'assistant', content: 'I have the source. Paste the error.' },
        { role: 'user', content: `This came from production:\n\n${slot === 'trace' ? TRACE : otherTrace(t)}\n\nWhat causes it and how do I fix it?` }] } });
    else Object.assign(it, { type: slot === 'summarise' ? 'docs.summarise' : 'docs.rewrite', task: 'text', cwd: 'docs', body: { messages: [
      { role: 'system', content: SYS.docs },
      { role: 'user', content: guide(r) + (slot === 'summarise' ? `\n\nSummarise draft ${t} of guide DOC-7 in five bullet points.`
        : `\n\nRewrite draft ${t} of guide DOC-7 as one customer-facing section under 200 words.`) }] } });
    out.push(it);
  }
  return out;
}
const chars = it => it.body.messages.reduce((n, m) => n + m.content.length, 0);
export const keyOf = it => createHash('sha256').update(it.body.messages.at(-1).content).digest('hex').slice(0, 16);

// ---------- the run ----------
const r8 = x => Math.round(x * 1e8) / 1e8;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = s => process.stderr.write(s + '\n');

async function main() {
  const fixtures = MODE === 'replay' ? JSON.parse(readFileSync(FIXTURES)) : null;
  const items = workload(fixtures ? fixtures.requests : MODE === 'fast' ? 300 : 24, fixtures ? fixtures.recorded_mode : MODE);
  const tmp = mkdtempSync(join(tmpdir(), 'kif-bench-'));
  const cleanup = [() => rmSync(tmp, { recursive: true, force: true })];
  try {
    // one git repo per team, so x-kif-cwd tagging reads real branches and commits (no remote: no network)
    const repos = { 'support-desk': ['main', 'Queue rules for December'], 'shop-api': ['feature/DEV-431-refund-api', 'Add refund endpoint (#431)'],
      'web-app': ['fix/DEV-502-null-session', 'Guard null session (#502)'], docs: ['docs/DOC-7-refresh-guides', 'Refresh help-centre guides'] };
    for (const [name, [branch, msg]] of Object.entries(repos)) {
      const dir = join(tmp, name), git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
      execFileSync('git', ['init', '-q', dir]);
      git('checkout', '-q', '-b', branch);
      git('-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', 'commit', '-q', '--allow-empty', '-m', msg);
    }

    const env = { ...process.env, KIF_DB: join(ROOT, 'bench', `${MODE}-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}-ledger.db`), // kept: a later repricing reads it
      PORT: '0', HOST: '127.0.0.1', KIF_EMBED_URL: 'off',
      KIF_RPM: '0', KIF_TEAM_RPM: '0', KIF_CONCURRENCY: '0', KIF_JUDGE_RATE: '0', KIF_COMPRESS: '0' };
    delete env.FAKE_UPSTREAM_URL;
    if (MODE !== 'fast') for (const k of ['GROQ_API_KEY', 'OPENROUTER_API_KEY', 'OLLAMA_URL']) delete env[k];
    if (MODE === 'replay') {
      // replays recorded completions by the last message; the classifier's one word is synthetic
      const fake = http.createServer((req, res) => {
        let raw = ''; req.on('data', c => raw += c);
        req.on('end', () => {
          const b = JSON.parse(raw), last = b.messages.at(-1).content;
          const fx = b.max_tokens === 3 ? { content: 'MEDIUM', prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: 1 }
            : fixtures.completions[createHash('sha256').update(last).digest('hex').slice(0, 16)];
          if (!fx) { res.writeHead(503); return res.end('{}'); }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 'replay', object: 'chat.completion', created: 0, model: b.model,
            choices: [{ index: 0, message: { role: 'assistant', content: fx.content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: fx.prompt_tokens, completion_tokens: fx.completion_tokens } }));
        });
      });
      await new Promise(r => fake.listen(0, '127.0.0.1', r));
      env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${fake.address().port}`;
      cleanup.push(() => fake.close());
    }

    const node = [process.execPath, '--disable-warning=ExperimentalWarning'];
    const key = execFileSync(node[0], [node[1], join(ROOT, 'scripts/keys.js'), 'create', 'bench'], { env, encoding: 'utf8' }).trim();
    const gw = spawn(node[0], [node[1], join(ROOT, 'src/server.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    cleanup.push(() => gw.kill());
    const url = await new Promise((resolve, reject) => {
      gw.stdout.on('data', d => { const m = /listening on (http\S+)/.exec(d); if (m) resolve(m[1]); });
      gw.on('exit', c => reject(new Error('gateway exited with ' + c)));
    });
    const live = (await (await fetch(url + '/api/config')).json()).models.filter(m => m.live).map(m => m.id.slice(4));

    const results = [];
    let lastUpstream = 0;
    for (const it of items) {
      const send = () => fetch(url + '/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'kif/auto', max_tokens: 600, ...it.body }),
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', 'x-kif-data-version': 'kb-2026-12-14',
          'x-kif-task': it.task, 'x-kif-cwd': join(tmp, it.cwd), 'x-correlation-id': `bench-${MODE}-${it.i}`,
          ...(it.tags && { 'x-kif-tags': it.tags }), ...(it.compress && { 'x-kif-compress': '1' }) } });
      const wait = MODE === 'keyless' ? lastUpstream + SPACING_MS - Date.now() : 0;
      if (wait > 0) await sleep(wait);
      let res = await send(), body = await res.json();
      if (res.status === 402 && MODE === 'keyless') { await sleep(SPACING_MS); res = await send(); body = await res.json(); } // one retry, not a loop
      // a real client waits out Retry-After on 429 (free-tier token limits); at most 3 tries, then it is recorded as failed
      for (let t = 0; res.status === 429 && MODE !== 'replay' && t < 3; t++) {
        await sleep(Math.min(Number(res.headers.get('retry-after')) || 10, 60) * 1000); res = await send(); body = await res.json();
      }
      if (!body.kif?.cache?.hit) lastUpstream = Date.now();
      results.push({ it, status: res.status, body });
      log(`[${it.i + 1}/${items.length}] ${it.type.padEnd(15)} ${res.status} ${body.kif?.cache?.hit ? 'cache:' + body.kif.cache.kind : (body.kif?.served_by?.model ?? body.error?.code)}` +
        ` $${(body.kif?.cost_usd ?? 0).toFixed(6)}`);
    }

    // figures come from the ledger rows, matched by correlation id: every attempt's tokens, not only the answer's
    const db = new DatabaseSync(env.KIF_DB, { readOnly: true });
    const byCid = new Map(db.prepare('select * from requests').all().map(r => [r.correlation_id, r]));
    db.close();
    const rows = results.map(({ it, status, body }) => {
      const r = byCid.get(`bench-${MODE}-${it.i}`) ?? {};
      return { i: it.i, type: it.type, ok: status === 200, cache_hit: !!r.cache_hit, escalations: r.escalations ?? 0,
        tokens_in: r.tokens_in ?? 0, tokens_out: r.tokens_out ?? 0, actual_usd: r.actual_usd ?? 0, baseline_usd: r.baseline_usd ?? 0,
        attempts: JSON.parse(r.attempts ?? '[]'), tags: JSON.parse(r.tags ?? '{}'), lane: body.kif?.served_by?.lane, model: body.kif?.served_by?.model };
    });
    const types = [...new Set(items.map(i => i.type))];
    const summary = { mode: MODE, date: new Date().toISOString().slice(0, 10), requests: items.length, live_models: live,
      lanes: [...new Set(rows.map(r => r.lane).filter(l => l && l !== 'cache'))],
      served: [...new Set(rows.filter(r => !r.cache_hit).map(r => r.model).filter(Boolean))],
      baseline: results.find(x => x.body.kif?.baseline_model_id)?.body.kif.baseline_model_id ?? JSON.parse(readFileSync(join(ROOT, 'models.json'))).default_baseline,
      context_chars: [Math.min(...items.map(chars)), Math.max(...items.map(chars))],
      failures: results.filter(x => x.status !== 200).map(x => ({ i: x.it.i, type: x.it.type, status: x.status, code: x.body.error?.code, message: x.body.error?.message })),
      by_type: Object.fromEntries(types.map(t => [t, agg(rows.filter(r => r.type === t))])), overall: agg(rows), rows,
      source: fixtures ? { mode: fixtures.recorded_mode, date: fixtures.recorded_at } : null };

    const md = table(summary);
    console.log(md);
    if (MD) writeSection(MD, MODE, md);
    if (process.env.KIF_BENCH_JSON) writeFileSync(process.env.KIF_BENCH_JSON, JSON.stringify(summary, null, 2));
    if (MODE !== 'replay') {
      const fx = recordFixtures(results, MODE, summary.date), n = Object.keys(fx.completions).length;
      if (n) { writeFileSync(FIXTURES, JSON.stringify(fx, null, 1) + '\n'); log(`recorded ${n} completions to ${FIXTURES}`); }
      else log(`no completions to record; ${FIXTURES} left as it was`);
    }
  } finally { for (const f of cleanup.reverse()) f(); }
}

// Every answer a model gave (not cache hits, not failures), keyed by the request's last message.
export function recordFixtures(results, mode, date) {
  const completions = {};
  for (const { it, body } of results) if (body.choices && !body.kif?.cache?.hit)
    completions[keyOf(it)] = { content: body.choices[0].message.content ?? '', prompt_tokens: body.usage?.prompt_tokens ?? 0,
      completion_tokens: body.usage?.completion_tokens ?? 0, model: body.model };
  return { recorded_mode: mode, recorded_at: date, requests: results.length, completions };
}

function agg(rows) {
  const n = rows.length, hits = rows.filter(r => r.cache_hit).length, live = rows.filter(r => r.ok && !r.cache_hit);
  const sum = k => rows.reduce((s, r) => s + r[k], 0);
  const actual = r8(sum('actual_usd')), cf = r8(sum('baseline_usd'));
  const per = k => {
    const tagged = rows.filter(r => r.tags[k]), ids = new Set(tagged.map(r => r.tags[k]));
    return ids.size ? r8(tagged.reduce((s, r) => s + r.actual_usd, 0) / ids.size) : null;
  };
  return { requests: n, failed: rows.filter(r => !r.ok).length, cache_hits: hits, cache_hit_rate: n ? hits / n : 0,
    escalation_rate: live.length ? live.filter(r => r.escalations > 0).length / live.length : 0,
    tokens_in: sum('tokens_in'), tokens_out: sum('tokens_out'), actual_usd: actual, counterfactual_usd: cf,
    savings_usd: r8(cf - actual), savings_pct: cf ? (cf - actual) / cf * 100 : 0, cost_per_ticket: per('ticket'), cost_per_pr: per('pr') };
}

const $ = x => x == null ? '-' : '$' + x.toFixed(4);
const pct = x => (x * 100).toFixed(1) + '%';
function table(s) {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'models.json')));
  const bp = cfg.baselines[s.baseline] ?? {};
  const head = `| Task type | Requests | Failed | Cache hit | Escalation | Tokens in | Tokens out | Actual cost | At ${s.baseline} list price | Savings | Per ticket | Per PR |`;
  const line = (name, a) => `| ${name} | ${a.requests} | ${a.failed} | ${pct(a.cache_hit_rate)} | ${pct(a.escalation_rate)} | ${a.tokens_in} | ${a.tokens_out} | ${$(a.actual_usd)} | ${$(a.counterfactual_usd)} | ${a.savings_pct.toFixed(1)}% | ${$(a.cost_per_ticket)} | ${$(a.cost_per_pr)} |`;
  const provider = s.mode === 'replay' ? `replay of ${relative(ROOT, FIXTURES)} (recorded in ${s.source.mode} mode on ${s.source.date}) through a local fake upstream`
    : s.lanes.join(', ') || 'none answered';
  const truth = {
    keyless: `Measured: every completion, token count, cache hit and escalation, from ${s.requests} live calls through the gateway to the keyless provider. Simulated: the company day (generated tickets, diffs and guides), the price of openai-fast (the keyless tier is free; it is priced at the tier-0 reference $0.10 / $0.50 per 1M) and the counterfactual (each returned answer's recorded tokens, cache hits included, at the baseline's list rates).`,
    fast: `Measured: every completion, token count, cache hit and escalation, from ${s.requests} live calls through the gateway to Groq, priced at the list prices in models.json. Simulated: the company day (generated tickets, diffs and guides) and the counterfactual (each returned answer's recorded tokens, cache hits included, at the baseline's list rates).`,
    replay: `Measured: nothing new: completions and token counts are replayed from ${relative(ROOT, FIXTURES)}, and the router's one-word classifier answers are synthetic (prompt characters / 4). Simulated: the company day, routing across every model through a fake upstream, and the counterfactual (each returned answer's recorded tokens, cache hits included, at the baseline's list rates). Use it to check the arithmetic, not as a saving.`,
  }[s.mode];
  const nothing = s.overall.failed === s.requests ? `Nothing was measured: all ${s.requests} requests failed (listed above). ` : '';
  return [`## Mode: ${s.mode} (${s.date})`, '',
    `- Provider: ${provider}`, `- Models live: ${s.live_models.join(', ')}; served: ${s.served.join(', ') || 'none'}`,
    `- Baseline: ${s.baseline} at $${bp.in} / $${bp.out} per 1M tokens in / out`,
    `- Context per request: ${s.context_chars[0]} to ${s.context_chars[1]} characters (about ${Math.round(s.context_chars[0] / 4)} to ${Math.round(s.context_chars[1] / 4)} tokens)` +
      (s.mode === 'keyless' || s.source?.mode === 'keyless' ? `, kept under the keyless tier's ${KEYLESS_MAX_CHARS.toLocaleString('en')}-character limit` : ''),
    `- Cache hit = hits / requests. Escalation = escalated / answered by a model. Savings = (baseline cost - actual) / baseline cost. Per ticket and per PR = actual cost of the tagged requests / distinct tickets or PRs.`, '',
    head, head.replace(/[^|]+/g, '---'), ...Object.entries(s.by_type).map(([t, a]) => line(t, a)), line('**overall**', s.overall), '',
    ...(s.failures.length ? ['Failed requests (counted in the table, not dropped):', '',
      ...s.failures.map(f => `- #${f.i + 1} ${f.type}: HTTP ${f.status} ${f.code ?? ''}: ${f.message ?? ''}`), ''] : []),
    nothing + truth, ''].join('\n');
}

function writeSection(file, mode, md) {
  const start = `<!-- bench:${mode} -->`, end = `<!-- /bench:${mode} -->`, block = `${start}\n${md}${end}`;
  let doc = existsSync(file) ? readFileSync(file, 'utf8') : `# Benchmark: one working day\n\nWritten by \`npm run bench\`. Each mode keeps its own section; a new run of a mode replaces it.\n\n`;
  const a = doc.indexOf(start), b = doc.indexOf(end);
  doc = a >= 0 && b > a ? doc.slice(0, a) + block + doc.slice(b + end.length) : doc + block + '\n\n';
  writeFileSync(file, doc);
}

if (import.meta.main) main().catch(e => { console.error(e); process.exit(1); });
