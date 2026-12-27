import http from 'node:http';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { db, temporary } from './db.js';
import { handleChat, errBody, EFFORT, holdTtlMs, BUDGET_MAX_TOKENS, images, imageTokens } from './pipeline.js';
import { toOpenAI, toAnthropic, toSse, messagesSink, droppedTools } from './anthropic.js';
import { checkParams } from './params.js';
import { fromResponses, hostedTools, toResponse, toResponseSse, responsesSink } from './responses.js';
import { available, config, forTeam, probeOllama, offline, limitsOf } from './upstream.js';
import { countBody, factor } from './tokens.js';
import { steady, BUFFERED } from './live.js';
import { stats, personSpent, orgSpent, reserve, release, used, teamId, r8 } from './ledger.js';
import { take, enterCall, leave, alive, ME } from './limits.js';
import { erase, exportData } from './erase.js';
import * as device from './device.js';
import { installer, agentSetup, wheel, address } from './cli.js';
import { keysFor, storable, saveProviderKey, dropProviderKey, listProviderKeys } from './secrets.js';
import { roomOf, billing, saveBilling, addCredit, listPlans, savePlan, statement, sendStatement, statementPdf } from './billing.js';
import { saveOrg, listOrgs, getOrg, addMember, removeMember, revokeKey, createKey, invite, withdrawInvite, join, allow, scopesOf, tier, locked } from './orgs.js';
import { retrieve, withSources, trace, withdrawStale } from './ingest.js';
import { expire, lastUser, semMin } from './semcache.js';
import { resolveTags } from './tagging.js';
import { POLICY, bareModel } from './taskpolicy.js';
import { githubStatus } from './connectors/github.js';
import { jiraStatus } from './connectors/jira.js';
import { SLUG, MODEL_PREFIX, HEADER_PREFIX, withAliases } from './brand.js';
import { handle as mcpHandle, OWN_TOOLS, MAKE_TOOLS, KEPT_TOOLS } from './mcp.js';
import { keep, open } from './made.js';
import { pick, withOwnTools } from './own-tools.js';
import { listServers, saveServer, dropServer } from './remote.js';
import { MAKERS } from './tools/make.js';
import { ingestUpload, dropUpload, sourcesFor } from './uploads.js';
import * as kept from './kept.js';
import { guestOn, newGuest } from './guest.js';
import { imagesOn, picture } from './images.js';
import { pythonOn, pythonFile } from './python.js';
import { saveChat, listChats, getChat, importChats } from './chats.js';
import { renderPage, asset } from './site.js';
import { renderDocs } from './docs.js';
import { calls, sessions, summary, one, byTag, endJob, trace as sessionTrace, reviews, newer, report, reportCsv } from './usage.js';

// Largest body in MB: 32 on the model doors, 10 elsewhere. Each one is held in memory, so KIF_MAX_BODY_MB can lower both on a small host.
const maxBodyMb = path => { const own = Number(process.env.KIF_MAX_BODY_MB); return /^\/(v1\/|responses$)/.test(path) ? own || 32 : Math.min(own || 10, 10); };
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const eq = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b))); // hash first: equal length, no length leak
const httpErr = (status, message, code = 'invalid_request') => Object.assign(new Error(message), { status, code });

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body, withAliases));
};
const fail = (res, status, message, code = 'invalid_request', headers) => send(res, status, errBody(message, code), headers);
// /docs and /docs/<page>; /docs/search?q= renders the results; an unknown page is a 404 in the docs layout
const docsPage = (res, slug, q) => {
  const d = renderDocs(slug, q);
  res.writeHead(d.status, { 'content-type': 'text/html; charset=utf-8' });
  res.end(d.html);
};
const plain = (res, text) => { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(text); };
const page = (res, file) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(renderPage(file));
};

// Anthropic-shaped errors for /v1/messages: {type:'error', error:{type, message, code}}, same codes as the OpenAI door.
const ATYPE = { authentication_error: 'authentication_error', rate_limited: 'rate_limit_error', no_provider: 'overloaded_error',
  upstream_unavailable: 'api_error', invalid_request: 'invalid_request_error', gate_failed: 'invalid_request_error',
  key_expired: 'authentication_error', key_revoked: 'authentication_error', quota_exceeded: 'rate_limit_error', too_many_concurrent: 'rate_limit_error', payload_too_large: 'request_too_large',
  first_output_timeout: 'api_error', stall_timeout: 'api_error', model_not_found: 'api_error', min_tier_unavailable: 'overloaded_error', permission_denied: 'permission_error' };
const aerr = (res, status, message, code, headers, param) =>
  send(res, status, { type: 'error', error: { type: status === 404 ? 'not_found_error' : ATYPE[code] ?? 'invalid_request_error', message, code, ...(param && { param }) } }, headers);

export function auth(req, key = req.headers['x-api-key'] ?? /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]) {
  if (!key) return null;
  const hash = sha(key);
  const row = db.prepare(`select k.team, k.monthly_cap_usd, k.expires_at, k.revoked, k.scopes, k.min_tier, k.no_store, k.cache, k.person_id, p.person, p.monthly_cap_usd person_cap, o.monthly_cap_usd org_cap
    from keys k left join people p on p.id = k.person_id left join orgs o on o.team = k.team where k.hash=?`).get(hash);
  return row && { team: row.team, keyId: hash.slice(0, 8), monthlyCap: row.monthly_cap_usd, scopes: scopesOf(row.scopes), minTier: row.min_tier, noStore: !!row.no_store, cache: row.cache, expires: row.expires_at,
    personId: row.person_id ?? null, person: row.person ?? null, personCap: row.person_cap ?? null,
    room: roomOf(row.team), // what its plan and credit leave, or undefined: an organisation that is not billed
    orgCap: row.org_cap ?? null, // on every call of the team, with or without a person
    revoked: row.revoked != null, expired: row.expires_at != null && row.expires_at <= Date.now() };
}

// Monthly cap per key, calendar month in UTC, from the ledger's own priced rows. Retry-After = seconds to the 1st.
function overCap(a, now = new Date()) {
  if (a.monthlyCap == null) return 0;
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1), next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const spent = db.prepare('select coalesce(sum(actual_usd),0) s from requests where key_id=? and ts>=?').get(a.keyId, start).s;
  return spent >= a.monthlyCap ? Math.ceil((next - now) / 1000) : 0;
}
// GET /v1/me: this key's own limits, and its person's. The organisation's figures are for keys that may read team usage.
function me(a) {
  const now = new Date();
  const limit = (kind, id, cap) => { const u = used(kind, id, holdTtlMs());
    return { monthly_cap_usd: cap, spent_usd: r8(u.spent), held_usd: r8(u.held), left_usd: cap == null ? null : Math.max(0, r8(cap - u.spent - u.held)) }; };
  return { key_id: a.keyId, team: a.team, person: a.person, scopes: a.scopes, expires_at: a.expires && new Date(a.expires).toISOString(),
    resets_at: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(), key: limit('key', a.keyId, a.monthlyCap),
    ...(a.personId && { person_budget: limit('person', a.personId, a.personCap) }),
    ...(allow(a, 'usage:team') && { organisation: limit('org', teamId(a.team), a.orgCap) }) };
}
// What x-kif-cap-left-usd says: the smaller of what the key and its person have left, or nothing without either cap.
function capLeft(a) {
  if (a.monthlyCap == null && a.personCap == null) return null;
  const m = me(a);
  return Math.min(m.key.left_usd ?? Infinity, m.person_budget?.left_usd ?? Infinity).toFixed(8);
}
// The person's limit covers every key they hold, from the same ledger rows.
const toNextMonth = (now = new Date()) => Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - now) / 1000);

export function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0, chunks = [];
    const mb = maxBodyMb(req.url.split('?')[0]), MAX_BODY = mb * 1024 * 1024;
    const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type && type !== 'application/json' && !type.endsWith('+json')) { req.resume(); return reject(httpErr(415, `send the body as application/json, not ${type.slice(0, 64)}`, 'unsupported_media_type')); }
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) {
        // stop buffering but keep draining, so the 413 reaches the client instead of a reset socket
        if (chunks) { chunks.length = 0; chunks = null; reject(httpErr(413, `request body over ${mb} MB`, 'payload_too_large')); }
      } else chunks.push(c);
    });
    req.on('end', () => { if (size > MAX_BODY) return; try { resolve(JSON.parse(Buffer.concat(chunks) || '{}')); } catch { reject(httpErr(400, 'invalid JSON')); } });
    req.on('error', reject);
  });
}

const h = (req, k) => req.headers[k] || undefined;
// x-kif-tags win; git/GitHub/Jira tags are read from the directory named by x-kif-cwd.
export const ctxFrom = async (req, a) => ({ ...a,
  tags: await resolveTags({ headers: req.headers, cwd: h(req, 'x-kif-cwd') }),
  dataVersion: h(req, 'x-kif-data-version'), task: h(req, 'x-kif-task'), modelHeader: h(req, 'x-kif-model'),
  compress: req.headers['x-kif-compress'] === '1', summary: h(req, 'x-kif-summary'), toolSearch: req.headers['x-kif-tool-search'] === '1', gateStrict: req.headers['x-kif-gate'] === 'strict',
  minTier: Math.max(a.minTier ?? 0, tier(h(req, 'x-kif-min-tier'), 'x-kif-min-tier') ?? 0), baseline: h(req, 'x-kif-baseline'), correlationId: req.cid,
  session: h(req, 'x-kif-session') ?? h(req, 'x-claude-code-session-id') }); // the second is what Claude Code sends (seen from 2.1.353)

// The kif block, flattened into headers so a client that never parses the body still sees it.
const hv = v => String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, 4000);
const listed = list => { while (JSON.stringify(list).length > 4000) list.pop(); return JSON.stringify(list); }; // a list cut in the middle could not be read
export const kifHeaders = k => !k ? {} : Object.fromEntries(Object.entries({
  'x-kif-model': k.served_by?.model, 'x-kif-lane': k.served_by?.lane, 'x-kif-region': k.served_by?.region,
  'x-kif-routing-mode': k.routing_mode, 'x-kif-rule': k.rule, 'x-kif-reasoning-effort': k.reasoning_effort,
  'x-kif-cache': k.cache && (k.cache.hit ? 'hit' : 'miss'), 'x-kif-cache-kind': k.cache?.kind,
  'x-kif-cost-usd': k.cost_usd?.toFixed(8), 'x-kif-saved-usd': k.saved_usd?.toFixed(8), 'x-kif-baseline-model': k.baseline_model_id,
  'x-kif-fallback': k.fallback && (k.fallback.used ? `${k.fallback.from}:${k.fallback.reason}` : 'none'),
  'x-kif-cost-by-tag': k.cost_by_tag && JSON.stringify(k.cost_by_tag),
  'x-kif-sources-used': k.sources && listed(k.sources.map(s => ({ doc: s.doc, source: s.source, id: s.id, title: s.title, version: s.version }))),
  'x-kif-document-url': k.document?.url, 'x-kif-tools-run': k.tools_run?.map(t => t.name + (t.ok ? '' : ' (failed)')).join(', '),
  'x-kif-withdrawn': k.withdrawn?.length ? JSON.stringify(k.withdrawn) : undefined,
  'x-kif-max-tokens-lowered': k.max_tokens_lowered && `${k.max_tokens_lowered.from}->${k.max_tokens_lowered.to}`,
  'x-kif-summary': k.summary?.used ? k.summary.messages_summarised : undefined, 'x-kif-warning': k.warning,
}).filter(([, v]) => v != null).map(([n, v]) => [n, hv(v)]));

// Requests a minute, two counts (src/limits.js): KIF_RPM for a person over all their keys, or for a key that belongs to
// nobody, and KIF_TEAM_RPM for the whole workspace. Both 600 unless set, 0 = off. The stricter one answers.
const rpm = () => ({ own: Number(process.env.KIF_RPM ?? 600), team: Number(process.env.KIF_TEAM_RPM ?? 600) });
function limited(a) {
  const max = rpm();
  const no = take([{ id: a.personId ?? 'k_' + a.keyId, max: max.own, who: a.person ?? 'this key' }, { id: teamId(a.team), max: max.team, who: `the workspace ${a.team}` }]);
  return no && [429, `rate limit: ${no.max} requests a minute for ${no.who}`, 'rate_limited', { 'retry-after': String(no.wait) }];
}

// Calls running at the same moment, per gateway key: KIF_CONCURRENCY (default 64, 0 = off) on the model doors and /mcp.
// The slot is free again when the answer is out or the client has hung up, whichever comes first.
// Counted in the database (src/limits.js), over every process on it; a process that crashed holds no place.
const concurrency = () => Number(process.env.KIF_CONCURRENCY ?? 64);
function enter(a, res, scope) {
  const max = concurrency(), wrong = badKey(a);
  if (wrong) return wrong;
  const slot = max ? enterCall(a.keyId, max) : {}; // before the rate limit, so a call refused here does not use up the minute
  if (slot.n != null) return [429, `this key already has ${slot.n} calls running, and ${max} is the most: wait for one to end`, 'too_many_concurrent', { 'retry-after': '1' }];
  let held = slot.id != null;
  const done = () => { if (held) { held = false; leave(slot.id); } };
  const no = admit(a, scope);
  if (no) { done(); return no; }
  res.once('finish', done); res.once('close', done);
  return null;
}

// Idempotency-Key: the same key and body within 24 h replays the stored result without a model call or a charge.
async function idempotent(req, a, door, body, run) {
  const key = req.headers['idempotency-key'];
  if (!key || offline()) return run(); // offline stores no answers, so no replays either
  if (a.noStore) throw httpErr(400, 'this key stores no answers (no-store), so an Idempotency-Key has nothing to replay: leave the header out');
  if (key.length > 255) throw httpErr(400, 'Idempotency-Key is over 255 characters');
  const hash = sha(door + JSON.stringify(body));
  // looked up and taken under one write lock, so two processes cannot both start the call; a key whose process died is free
  const row = locked(() => {
    const r = db.prepare('select hash, result, process from idempotency where team=? and key=? and created>?').get(a.team, key, Date.now() - 864e5);
    if (r && (r.result || alive(r.process))) return r;
    db.prepare('insert or replace into idempotency (team,key,hash,result,created,key_id,process) values (?,?,?,null,?,?,?)').run(a.team, key, hash, Date.now(), a.keyId, ME);
    return null;
  });
  if (row) {
    if (row.hash !== hash) throw httpErr(422, 'Idempotency-Key was already used with a different request body');
    if (!row.result) throw httpErr(409, 'a request with this Idempotency-Key is still running');
    const r = JSON.parse(row.result);
    return { ...r, headers: { ...r.headers, 'idempotent-replayed': 'true' } };
  }
  const drop = () => db.prepare('delete from idempotency where team=? and key=? and process=?').run(a.team, key, ME);
  try {
    const r = await run();
    // retryable outcomes (429, 5xx) are not pinned: the client should be able to try again under the same key
    if (r.status === 429 || r.status >= 500) drop();
    else db.prepare('update idempotency set result=? where team=? and key=? and process=?').run(JSON.stringify({ ...r, streamed: undefined }), a.team, key, ME); // a replay of a live answer is sent whole
    return r;
  } catch (e) { drop(); throw e; }
}

// Key checks every spending door shares: a valid unexpired key, the key's monthly cap, the rate limit.
// Returns null, or [status, message, code, headers] for the door to send in its own error shape.
// Who asks: KIF_ADMIN_KEY in x-admin-key has the admin right; anything else there, or a key sent the usual way, is a gateway key.
function who(req) {
  const root = process.env.KIF_ADMIN_KEY, got = req.headers['x-admin-key'];
  return typeof got !== 'string' ? auth(req) : root && eq(got, root) ? { scopes: ['admin'] } : auth(req, got);
}
// null, or the [status, message, code] that refuses a request whose key lacks a right. team: usage:team opens this team only.
const lacks = (a, scope) => allow(a, scope) ? null : [403, `this key does not have the right "${scope}"`, 'permission_denied'];
function refused(req, scope, team) {
  const a = who(req), admin = scope === 'admin';
  if (!a && admin) return process.env.KIF_ADMIN_KEY ? [401, 'bad admin key', 'authentication_error'] : [403, 'KIF_ADMIN_KEY is not set', 'authentication_error'];
  return badKey(a) ?? lacks(a, scope) ?? (scope === 'usage:team' && a.team !== team ? lacks(a, 'admin') : null);
}
const notAdmin = req => refused(req, 'admin');
// what is wrong with the key itself, or null
function badKey(a) {
  if (!a) return [401, 'invalid API key', 'authentication_error'];
  if (a.revoked) return [401, 'this gateway key was revoked', 'key_revoked'];
  if (a.expired) return [401, 'this gateway key has expired', 'key_expired'];
  return null;
}
const unsaved = a => a.noStore ? [403, 'this key stores nothing (no-store): chats and files are not saved', 'permission_denied'] : null;
function admit(a, scope = 'chat') {
  const no = badKey(a) ?? (scope && lacks(a, scope));
  if (no) return no;
  const capWait = overCap(a);
  if (capWait) return [429, `monthly cap of $${a.monthlyCap} reached for this key`, 'quota_exceeded', { 'retry-after': String(capWait) }];
  return limited(a);
}

// The monthly caps of the key, its person and its organisation: the pipeline holds each billed call's worst case, at that
// call's model price, before making it (reserve is atomic across requests and processes). All holds stand until the
// ledger row is written, so the caller releases `holds` only after handleChat returns. Returns { budget, holds } or { refuse }.
function budgetOf(a, chat) {
  const holds = [];
  if (a.monthlyCap == null && a.personCap == null && a.orgCap == null && !a.room) return { holds };
  const wait = { 'retry-after': String(toNextMonth()) };
  if (a.personCap != null && personSpent(a.personId).s >= a.personCap)
    return { refuse: [429, `monthly budget of $${a.personCap} reached for ${a.person}`, 'quota_exceeded', wait] };
  if (a.orgCap != null && orgSpent(a.team) >= a.orgCap)
    return { refuse: [429, `monthly budget of $${a.orgCap} reached for the organisation ${a.team}`, 'quota_exceeded', wait] };
  if (a.room && !(a.room.left(0) > 0)) { a.room.topUp(); return { refuse: [429, a.room.spent(), 'quota_exceeded', wait] }; }
  // out tokens must be bounded for a hold to be a true maximum
  if (chat.max_tokens == null && chat.max_completion_tokens == null) chat.max_tokens = BUDGET_MAX_TOKENS;
  const limit = { key: `monthly cap of $${a.monthlyCap} for this key`, person: `monthly budget of $${a.personCap} for ${a.person}`,
    org: `monthly budget of $${a.orgCap} for the organisation ${a.team}`, account: `the plan and credit of the organisation ${a.team}` };
  let soon = false; // it would fit if the calls still running cost nothing: worth asking again when they have ended
  return { holds, note: a.room?.note(), retryAfter: () => String(soon ? 5 : toNextMonth()), budget: (usd, m) => {
    const h = reserve(a.personId, a.personCap, usd, holdTtlMs(), Date.now(), { team: a.team, cap: a.orgCap, room: a.room }, { id: a.keyId, cap: a.monthlyCap });
    if (h.id) { holds.push(h.id); return null; }
    soon = usd <= h.left + h.held; if (h.scope === 'account') a.room.topUp();
    return `${limit[h.scope]}: the call to ${m.id} could cost up to $${usd}, and $${+h.left.toFixed(8)} is left after requests still running`;
  } };
}

// Auth, rate limit, body, idempotency, pipeline: shared by the chat-completions, messages and responses doors.
async function gateway(req, res, door, toChat, onErr) {
  const a = auth(req), no = enter(a, res);
  if (no) return onErr(...no);
  res.capLeft = () => capLeft(a);
  const sentBody = await readJson(req), { body, ignored } = checkParams(door, sentBody);
  // x-kif-document: pdf makes the answer into a file as well; the link comes back in the metadata (and a header, except on a live stream)
  const kind = h(req, 'x-kif-document');
  if (kind && !MAKERS[kind]) return onErr(400, `x-kif-document must be ${Object.keys(MAKERS).join(' or ')}`, 'invalid_request');
  const wantTools = h(req, 'x-kif-tools');
  if (wantTools && req.headers['x-kif-gate'] === 'off') return onErr(400, 'x-kif-tools needs the quality gate on: a raw stream goes straight to the client, so no tool can be run in between', 'invalid_request');
  let ownTools = null;
  if (wantTools) try { ownTools = pick(wantTools, { ...await ctxFrom(req, a), door }); } catch (e) { if (!e.status) throw e; return onErr(e.status, e.message, e.code); }
  if (kind && a.noStore) return onErr(403, 'this key stores nothing (no-store), and a document has to be kept for 15 minutes to be fetched', 'permission_denied');
  const attach = kind && (text => { const d = MAKERS[kind](text); return { ...linked(req, keep(a, { ...d, ext: kind })), pages: d.pages, ...(d.missing && { missing: d.missing }) }; });
  const dropped = door === 'anthropic' ? droppedTools(body) : door === 'responses' ? hostedTools(body) : [];
  if (door === 'anthropic' && body.output_config?.format) ignored.push('output_config.format');
  const notes = [...(ignored.length ? [`not used here: ${ignored.join(', ')}`] : []), ...(dropped.length ? [`left out, because they run on the vendor's servers: ${dropped.join(', ')}`] : [])];
  if (door === 'openai' && req.headers['x-kif-steps'] === '1') res.steps();
  // x-kif-gate: off asks for the model's raw token stream: no quality gate, so nothing to wait for
  let sink;
  if (req.headers['x-kif-gate'] === 'off') {
    if (door !== 'openai' && door !== 'responses') return onErr(400, 'x-kif-gate: off (raw token streaming) is available on /v1/chat/completions and /v1/responses only; here the gate always runs', 'invalid_request');
    if (!body.stream) return onErr(400, 'x-kif-gate: off turns the quality gate off for a raw token stream: send it with "stream": true', 'invalid_request');
    if (req.headers['idempotency-key']) return onErr(400, 'a raw token stream cannot be replayed: send x-kif-gate: off or Idempotency-Key, not both', 'invalid_request');
    sink = steady(tokenSink(door, res, body, 'raw'));
  }
  // a checked stream goes live after its opening (live.js); strict keeps the wait, so its verdict can still be a status
  const live = body.stream && !sink && !ownTools && req.headers['x-kif-gate'] !== 'strict' ? steady(tokenSink(door, res, body, 'live')) : undefined;
  // Retrieval runs before any budget hold, so every hold's maximum covers the retrieved text too.
  const { body: fresh, withdrawn } = withdrawStale(toChat(body));
  const want = h(req, 'x-kif-sources');
  if (want) res.step?.('documents');
  const docs = want ? await sourcesFor(want, { team: a.team, person: a.person }, lastUser(fresh) ?? '', retrieve) : [];
  const chat = withSources(fresh, docs), used = trace(docs);
  const { budget, holds, refuse, retryAfter, note } = budgetOf(a, chat);
  if (refuse) return onErr(...refuse);
  if (note) notes.push(note); // 80% or all of the plan's allowance is used
  try {
    // the documents' version ids are part of the idempotency fingerprint: a replay after an update is refused, not served stale
    const print = docs.length || ownTools ? { body: sentBody, docs: docs.map(d => d.id), ...(ownTools && { tools: wantTools }) } : sentBody;
    const r = await idempotent(req, a, door, print, async () => {
      const ctx = { ...await ctxFrom(req, a), notes, dropped, sources: used, withdrawn, hold: budget, door, sink, live, step: res.step };
      return ownTools ? withOwnTools(chat, ownTools, (b, last) => handleChat(b, last && !ctx.task ? { ...ctx, task: 'agent_step' } : ctx), res.step, attach) : handleChat(chat, { ...ctx, attach });
    });
    if (r.body?.error?.code === 'quota_exceeded') r.headers = { ...r.headers, 'retry-after': retryAfter() };
    return { r, body };
  } finally { for (const id of holds) release(id); }
}

// A model call the gateway makes for a tool or an upload, under the key's own caps and budgets, exactly like one the client sends
const asker = (a, ctx, door) => async (body, x = {}) => {
  const { budget, holds, refuse } = budgetOf(a, body);
  if (refuse) return { status: refuse[0], body: { error: { code: refuse[2], message: refuse[1] } } };
  try { return await handleChat(body, { ...ctx, task: x.task ?? ctx.task, dataVersion: x.dataVersion ?? ctx.dataVersion, hold: budget, door }); }
  finally { for (const id of holds) release(id); }
};

// MCP over streamable HTTP (spec 2025-06-18), on this local server only: one JSON-RPC message per POST, answered
// as application/json; a notification gets 202. Same tools as stdio. A gateway key is required, and `ask` runs under
// that key's monthly cap, rate limit and person budget, exactly like /v1/chat/completions, and needs the right chat.
// `whoami` is for any key, and the tools in OWN_TOOLS read the caller's own calls (usage.js has the rule).
// `status` and `cost_by_tag` read the whole ledger, so over HTTP they need the admin right, in this key or in x-admin-key. Browser origins other than localhost are refused
// (DNS rebinding). shortcut: no Mcp-Session-Id and no server-sent stream, since every tool answers in one reply.
const linked = (req, { path, ...d }) => ({ ...d, url: address(req.headers.host) + path });
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const rpcErr = (code, message) => ({ jsonrpc: '2.0', id: null, error: { code, message } });
async function mcpHttp(req, res) {
  if (req.headers.origin && !LOCAL_ORIGIN.test(req.headers.origin)) return send(res, 403, rpcErr(-32000, 'origin not allowed'));
  const a = auth(req), no = enter(a, res, null); // the right is checked per tool
  if (no) return send(res, no[0], rpcErr(-32001, no[1]), no[3]);
  let msg;
  try { msg = await readJson(req); } catch (e) { return send(res, e.status ?? 400, rpcErr(-32700, e.message)); }
  if (Array.isArray(msg)) return send(res, 400, rpcErr(-32600, 'JSON-RPC batches are not supported: send one message per POST'));
  const tools = ['whoami', ...(allow(a, 'chat') ? ['ask', ...MAKE_TOOLS, ...KEPT_TOOLS] : []), ...(allow(a, 'usage:own') ? OWN_TOOLS : []), ...(allow(a, 'admin') || !notAdmin(req) ? ['status', 'cost_by_tag'] : [])];
  const ctx = await ctxFrom(req, a);
  // a key without usage:own learns who it is and what it may do, not what was spent
  const whoami = () => allow(a, 'usage:own') ? me(a) : { key_id: a.keyId, team: a.team, person: a.person, scopes: a.scopes, expires_at: a.expires && new Date(a.expires).toISOString() };
  const r = await mcpHandle(msg, { allow: tools, reader: { ...ctx, door: 'mcp' }, whoami, keep: d => linked(req, keep(a, d)), chat: asker(a, ctx, 'mcp') });
  if (!r) { res.writeHead(202); return res.end(); }
  send(res, 200, r);
}

// A token stream, raw (gate off) or live (gate on, see live.js): headers go out with the first delta, each chunk as it
// comes, then a last chunk with usage, cost and kif. A failure after the first byte can only be reported in the stream.
function tokenSink(door, res, body, mode) {
  const head = kif => res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-kif-stream': mode, ...(mode === 'raw' && { 'x-kif-gate': 'off' }), ...kifHeaders(kif) });
  return door === 'responses' ? responsesSink(res, body, head, mode) : door === 'anthropic' ? messagesSink(res, body.model, head, code => ATYPE[code] ?? 'invalid_request_error') : sseSink(res, head);
}
const sseSink = (res, head) => ({
  open: head,
  ping: () => res.write(': keep-alive\n\n'),
  write: c => res.write(`data: ${JSON.stringify(c, withAliases)}\n\n`),
  close: tail => res.end(`data: ${JSON.stringify(tail, withAliases)}\n\ndata: [DONE]\n\n`),
  // no [DONE] after an error: some clients read it as a complete answer
  fail: (message, kif, code = 'upstream_unavailable') => res.end(`data: ${JSON.stringify({ ...errBody(message, code), kif }, withAliases)}\n\n`),
});

// An answer that was held whole (live.js has the rule): one content chunk and a finish chunk with usage and kif,
// labelled as such (x-kif-stream: buffered and kif.stream).
function sendSse(res, r) {
  const c = r.body, m = c.choices[0], base = { id: c.id, object: 'chat.completion.chunk', created: c.created, model: c.model };
  const delta = { role: 'assistant', content: m.message.content ?? '' };
  if (m.message.tool_calls) delta.tool_calls = m.message.tool_calls.map((t, index) => ({ index, ...t }));
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-kif-stream': 'buffered', ...kifHeaders(r.kif), ...r.headers });
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] }, withAliases)}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: m.finish_reason ?? 'stop' }], usage: c.usage, kif: { ...c.kif, stream: BUFFERED } }, withAliases)}\n\n`);
  res.end('data: [DONE]\n\n');
}

// One models-and-prices source of truth: models.json, read through config(); available() says what is live.
const liveFor = a => available(undefined, undefined, keysFor(a.team), a.team); // what this key's team can reach, with its own provider keys
function modelInfo(id, live, team) {
  const bare = bareModel(id), base = { object: 'model', created: 0, owned_by: SLUG };
  if (bare === 'auto') return { id: MODEL_PREFIX + 'auto', ...base, kif: { router: true, task_policy: POLICY,
    ladder: live.filter(m => !m.named_only).sort((x, y) => x.tier - y.tier).map(m => MODEL_PREFIX + m.id) } };
  const m = config().models.find(x => x.id === bare && forTeam(x, team));
  if (!m) return null;
  const l = live.find(x => x.id === bare);
  return { id: MODEL_PREFIX + m.id, ...base, kif: { tier: m.tier, licence: m.licence,
    price_usd_per_mtok: { input: m.price.in, output: m.price.out }, price_source: m.price_source ?? null, price_public: m.price_public !== false, ...(m.price.long && { long_prompt_price_usd_per_mtok: { over_tokens: m.price.long.over, input: m.price.long.in, output: m.price.long.out } }),
    limits: limitsOf(l ?? m), reasoning_effort: m.reasoning ? ['low', 'medium', 'high'] : [], live: !!l,
    endpoints: (l?.providers ?? []).map(p => ({ lane: p.name, upstream_model: p.model })) } }; // never p.key
}

// The same model in the Anthropic list's item shape, for a client that sends anthropic-version. No release date is known.
const anthropicModel = m => ({ type: 'model', id: m.id, display_name: bareModel(m.id), created_at: '1970-01-01T00:00:00Z' });

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export function publicConfig() {
  const cfg = config(), live = available(), lanes = new Set(live.flatMap(m => m.providers.map(p => p.name)));
  return {
    models: cfg.models.filter(m => forTeam(m)).sort((a, b) => a.tier - b.tier).map(m => ({ id: MODEL_PREFIX + m.id, tier: m.tier, licence: m.licence,
      price_usd_per_mtok: { input: m.price.in, output: m.price.out }, price_source: m.price_source ?? null, price_public: m.price_public !== false, reasoning: !!m.reasoning, paid: !!m.paid, live: live.some(x => x.id === m.id) })),
    task_policy: POLICY,
    providers: Object.entries(cfg.providers).map(([name, p]) => ({ name, live: lanes.has(name),
      keyless: !p.key_env && !p.url_env, enabled_by: p.key_env ?? p.url_env ?? null, // the variable's name, never its value
      org_key: storable(p) })), // an organisation can store its own key for it
    provider_order: ['configured key', 'local Ollama (if running)', 'keyless (last resort)'],
    version: VERSION, // the command line tool compares its own with it
    offline: offline(), sign_in: device.signInWith(), guest: guestOn(), python: pythonOn(), images: imagesOn(),
    baselines: Object.keys(cfg.baselines), default_baseline: cfg.default_baseline,
  };
}

export function settings() {
  const env = process.env;
  return {
    cache: { kind: semMin() ? 'semantic' : 'exact', enabled: !offline(), on_when: 'no tools and x-kif-data-version set, or a key made with the exact cache', ttl_days: 7,
      min_similarity: semMin(),
      embedder: !semMin() ? null : env.KIF_EMBED_URL === 'off' ? 'hash512' : `ollama ${env.KIF_EMBED_MODEL || 'nomic-embed-text'}, hash512 fallback` },
    compression: { default_on: env.KIF_COMPRESS === '1', per_request_header: 'x-kif-compress: 1', budget: 0.55 },
    routing: { min_tier: Number(env.KIF_MIN_TIER) || 0, per_request_header: 'x-kif-min-tier: 0, 1 or 2', task_policy: POLICY, reasoning_effort: Object.keys(EFFORT) },
    rate_limit: { requests_per_minute_per_key: rpm().own, requests_per_minute_per_team: rpm().team, concurrent_calls_per_key: concurrency() },
    keyless: env.KIF_KEYLESS !== '0' && !offline(),
    offline: offline(),
    ledger: { temporary },
  };
}

// Connectors read git for the server's own folder; x-kif-cwd is honoured only with a gateway key.
const connectorCwd = req => (!badKey(auth(req)) && h(req, 'x-kif-cwd')) || process.cwd();

// OpenAI Responses API, translated onto the same pipeline (cache, ledger, budget). Errors use the OpenAI shape.
async function responsesDoor(req, res) {
  const g = await gateway(req, res, 'responses', fromResponses, (s, m, c, hd) => fail(res, s, m, c, hd));
  if (!g) return;
  if (g.r.streamed) return; // already sent
  const { r, body } = g, hd = { ...kifHeaders(r.kif), ...r.headers };
  if (r.status !== 200) return send(res, r.status, r.body, hd);
  const resp = toResponse(r.body, body, r.kif);
  Object.assign(resp, { usage: { ...resp.usage, cost: r.kif.cost_usd }, kif: r.kif });
  if (!body.stream) return send(res, 200, resp, hd);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-kif-stream': 'buffered', ...hd });
  res.end(toResponseSse(resp));
}

// /api/orgs/<name>/export and /data, or the same under /members/<person or id>: whose data, or null for any other path
const dataOf = (url, end) => { const m = new RegExp(`^/api/orgs/([^/]+)(?:/members/([^/]+))?/${end}$`).exec(url.pathname);
  return m && { team: decodeURIComponent(m[1]), person: m[2] ? decodeURIComponent(m[2]) : null }; };
const sendExport = (res, who) => { const text = JSON.stringify(exportData(who), null, 1);
  res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': `attachment; filename="${SLUG}-export.json"`, 'cache-control': 'no-store' }); res.end(text); };
// the body is optional: without one, a delete only counts
const confirmed = async req => Number(req.headers['content-length']) || req.headers['transfer-encoding'] ? (await readJson(req))?.confirm : undefined;
// both rights: what comes out, or goes, is chats and files as well as usage
const mine = a => badKey(a) ?? lacks(a, 'chat') ?? lacks(a, 'usage:own') ?? (a.personId ? null : [409, 'this key belongs to no person, so there is no one to export or erase: an admin can do it for the whole organisation', 'invalid_request']);

// The ledger, read back by whoever's calls are in it: usage:own for its own, usage:team for the organisation (src/usage.js has the rule).
const usage = f => (req, res, url) => { const a = who(req), no = badKey(a) ?? lacks(a, 'usage:own') ?? (a.team == null ? null : limited(a));
  return no ? fail(res, ...no) : send(res, 200, f(a, Object.fromEntries(url.searchParams), url), { 'cache-control': 'no-store' }); };

const named = url => { const x = url.pathname.split('/').at(-1); try { return decodeURIComponent(x); } catch { return x; } };

// Calls as they finish, as server-sent events. The rights are looked up again on every tick, so a revoked key stops at once,
// and a client that reconnects sends the last id it saw and misses nothing. At most 5 of these per key, an hour each.
const watching = new Map();
function live(req, res, url) {
  const a = who(req), no = badKey(a) ?? lacks(a, 'usage:own') ?? (a.team == null ? null : limited(a)), id = a?.keyId ?? 'admin', open = watching.get(id) ?? 0;
  if (no) return fail(res, ...no);
  if (open >= 5) return fail(res, 429, 'this key already has 5 live views open', 'too_many_concurrent', { 'retry-after': '10' });
  const { seconds = '3600', ...q } = Object.fromEntries(url.searchParams), max = Number(seconds), from = req.headers['last-event-id'] ?? q.after;
  if (!(max >= 1 && max <= 3600)) return fail(res, 400, 'seconds must be from 1 to 3600', 'invalid_request');
  let at = newer(a, q, null).last, beat = Date.now(); // also refuses a wrong scope or filter before the stream opens
  if (/^\d{1,15}$/.test(from ?? '')) at = Number(from);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }); res.write(': watching\n\n');
  watching.set(id, open + 1);
  const end = Date.now() + max * 1000, timer = setInterval(() => {
    const b = who(req);
    if (badKey(b) || lacks(b, 'usage:own') || Date.now() >= end) return res.end();
    try { const n = newer(b, q, at); at = n.last;
      for (const c of n.rows) res.write(`id: ${c.id}\ndata: ${JSON.stringify(c)}\n\n`);
      if (n.rows.length) beat = Date.now(); else if (Date.now() - beat > 15_000) { res.write(': still here\n\n'); beat = Date.now(); }
    } catch { res.end(); } // the right it needs was taken away
  }, 500);
  res.on('close', () => { clearInterval(timer); const n = watching.get(id) - 1; n ? watching.set(id, n) : watching.delete(id); });
}

const keptAt = url => { const [kind, name] = url.pathname.slice('/api/kept/'.length).split('/').map(decodeURIComponent);
  if (!Object.hasOwn(kept.KINDS, kind)) throw httpErr(404, 'not found', 'not_found'); return { kind, name }; };

export const routes = {
  'GET /health': (req, res) => send(res, 200, { ok: true }),
  'GET /': (req, res) => page(res, 'home.html'),
  'GET /models': (req, res) => page(res, 'models.html'),
  'GET /setup': (req, res) => page(res, 'setup.html'),
  'GET /benchmark': (req, res) => page(res, 'benchmark.html'),
  'GET /privacy': (req, res) => page(res, 'privacy.html'),
  'GET /dashboard': (req, res) => page(res, 'dashboard.html'),
  'GET /chat': (req, res) => page(res, 'chat.html'),
  'GET /usage': (req, res) => page(res, 'usage.html'),
  'GET /orgs': (req, res) => page(res, 'orgs.html'),
  'GET /join': (req, res) => page(res, 'join.html'),
  // the command line tool: its installer, the package it fetches, and what a coding agent reads to connect itself (src/cli.js)
  'GET /install.sh': (req, res) => plain(res, installer(req.headers.host)),
  'GET /agent-setup': (req, res) => plain(res, agentSetup(req.headers.host)),
  'GET /cli/*': (req, res, url) => { const w = wheel(); if (!w || url.pathname !== `/cli/${w.file}`) return fail(res, 404, 'not found');
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': w.body.length }); res.end(w.body); },
  'GET /device': (req, res) => page(res, 'device.html'),
  'GET /docs': (req, res) => docsPage(res, ''),
  'GET /docs/*': (req, res, url) => docsPage(res, url.pathname.slice('/docs/'.length).replace(/\/$/, ''), url.searchParams.get('q') ?? ''),
  'GET /assets/*': (req, res, url) => {
    const a = asset(url.pathname);
    if (!a) return fail(res, 404, 'not found');
    res.writeHead(200, { 'content-type': a.type, 'cache-control': a.cache });
    res.end(a.body);
  },
  // Python for the chat page, run in the browser (src/python.js)
  'GET /python/*': (req, res, url) => { const f = pythonFile(url.pathname.slice('/python/'.length), req.headers.host);
    if (!f) return fail(res, 404, 'not found'); res.writeHead(200, { ...f.headers, 'x-content-type-options': 'nosniff' }); res.end(f.body); },
  // A key for someone trying the chat, when that is on (src/guest.js)
  'POST /api/guest': (req, res) => send(res, 200, newGuest(), { 'cache-control': 'no-store' }),
  // A file attached in the chat: { chat, name, data (base64) } -> ingested as its own source, see src/uploads.js
  'POST /api/chat/files': async (req, res) => {
    const a = auth(req), no = admit(a) ?? unsaved(a);
    if (no) return fail(res, ...no);
    const { chat, name, data } = await readJson(req), see = asker(a, await ctxFrom(req, a), 'openai');
    const r = await ingestUpload({ chat, name, data, team: a.team, keyId: a.keyId, see: b => see({ ...b, model: MODEL_PREFIX + 'auto' }) });
    send(res, 200, r);
  },
  'DELETE /api/chat/files/*': (req, res, url) => { const a = auth(req), no = admit(a); if (no) return fail(res, ...no);
    send(res, 200, dropUpload(a.team, decodeURIComponent(url.pathname.slice('/api/chat/files/'.length)))); },
  // A person's own MCP servers for the chat (src/remote.js): { url, token, tools } connects one, { tools } alone changes which are on
  'GET /api/mcp-servers': (req, res) => { const a = auth(req), no = admit(a); if (no) return fail(res, ...no); send(res, 200, { data: listServers(a) }); },
  'PUT /api/mcp-servers/*': async (req, res, url) => { const a = auth(req), no = admit(a) ?? unsaved(a); if (no) return fail(res, ...no);
    send(res, 200, await saveServer(a, decodeURIComponent(url.pathname.slice('/api/mcp-servers/'.length)), await readJson(req))); },
  'DELETE /api/mcp-servers/*': (req, res, url) => { const a = auth(req), no = admit(a); if (no) return fail(res, ...no);
    send(res, 200, dropServer(a, decodeURIComponent(url.pathname.slice('/api/mcp-servers/'.length)))); },
  // What this key's person keeps here (src/kept.js), for the chat page: /api/kept/<kind> lists, /api/kept/<kind>/<name> is one.
  // PUT takes { text, description, replace }; a memory is given its own name.
  'GET /api/kept/*': (req, res, url) => { const a = auth(req), no = admit(a), { kind, name } = keptAt(url); if (no) return fail(res, ...no);
    send(res, 200, name == null ? { data: kept.list(a, kind) } : kept.get(a, kind, name)); },
  'PUT /api/kept/*': async (req, res, url) => { const a = auth(req), no = admit(a) ?? unsaved(a), { kind, name } = keptAt(url); if (no) return fail(res, ...no);
    const { text, description, replace } = await readJson(req);
    send(res, 200, kept.put(a, kind, { name, about: description, body: text, replace: replace === true })); },
  'DELETE /api/kept/*': (req, res, url) => { const a = auth(req), no = admit(a), { kind, name } = keptAt(url); if (no) return fail(res, ...no);
    send(res, 200, kept.drop(a, kind, name)); },
  // Saved chats, per team (src/chats.js): list, open one, save one (created on its first save)
  'GET /api/chats': (req, res, url) => { const a = auth(req), no = admit(a); if (no) return fail(res, ...no);
    const data = listChats(a.team, { before: url.searchParams.get('before'), project: url.searchParams.get('project') }); send(res, 200, { data, more: data.length === 200 }); },
  'POST /api/chats/import': async (req, res) => { const a = auth(req), no = admit(a) ?? unsaved(a); if (no) return fail(res, ...no); send(res, 200, importChats(a.team, (await readJson(req)).chats, a.keyId)); },
  'GET /api/chats/*': (req, res, url) => { const a = auth(req), no = admit(a); if (no) return fail(res, ...no);
    send(res, 200, getChat(a.team, decodeURIComponent(url.pathname.slice('/api/chats/'.length)))); },
  'PUT /api/chats/*': async (req, res, url) => { const a = auth(req), no = admit(a) ?? unsaved(a); if (no) return fail(res, ...no);
    send(res, 200, saveChat(a.team, decodeURIComponent(url.pathname.slice('/api/chats/'.length)), await readJson(req), a.keyId)); },
  'GET /api/config': (req, res) => send(res, 200, publicConfig()),
  'GET /api/settings': (req, res) => send(res, 200, settings()),
  'GET /api/connectors/github/status': async (req, res) => send(res, 200, await githubStatus(connectorCwd(req))),
  'GET /api/connectors/jira/status': async (req, res) => send(res, 200, await jiraStatus(connectorCwd(req))),

  'GET /api/stats': (req, res) => { const no = notAdmin(req); if (no) return fail(res, ...no); send(res, 200, stats()); },
  // Organisations (src/orgs.js), admin key only: create or re-cap one, add a member with a budget, see spend
  'GET /api/orgs': (req, res) => { const no = notAdmin(req); if (no) return fail(res, ...no); send(res, 200, { data: listOrgs() }); },
  'POST /api/orgs': async (req, res) => { const no = notAdmin(req); if (no) return fail(res, ...no); send(res, 200, saveOrg(await readJson(req))); },
  // Plans (src/billing.js), admin key only; an organisation's own billing is under /api/orgs/<name>
  'GET /api/plans': (req, res) => { const no = notAdmin(req); if (no) return fail(res, ...no); send(res, 200, { data: listPlans() }); },
  'POST /api/plans': async (req, res) => { const no = notAdmin(req); if (no) return fail(res, ...no); send(res, 200, savePlan(await readJson(req))); },
  'GET /api/orgs/*': (req, res, url) => {
    const who = dataOf(url, 'export');
    if (who) { const no = notAdmin(req); return no ? fail(res, ...no) : sendExport(res, who); }
    const bill = /^\/api\/orgs\/([^/]+)\/(?:billing|statements\/([\w-]+)(\.pdf)?)$/.exec(url.pathname);
    const team = decodeURIComponent(bill?.[1] ?? url.pathname.slice('/api/orgs/'.length)), no = refused(req, 'usage:team', team);
    if (no) return fail(res, ...no);
    if (bill?.[3]) return res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="statement-${bill[2]}.pdf"`, 'cache-control': 'no-store' }).end(statementPdf(statement(team, bill[2])).body);
    if (bill) return send(res, 200, bill[2] ? statement(team, bill[2]) : billing(team));
    send(res, 200, { ...getOrg(team), provider_keys: listProviderKeys(team) }); },
  'POST /api/orgs/*': async (req, res, url) => { const no = notAdmin(req); if (no) return fail(res, ...no);
    const m = /^\/api\/orgs\/([^/]+)\/(members|invites|billing|credit|statements)$/.exec(url.pathname);
    if (!m) return fail(res, 404, 'not found', 'not_found');
    send(res, 200, ({ members: addMember, invites: invite, billing: saveBilling, credit: addCredit, statements: sendStatement })[m[2]](decodeURIComponent(m[1]), await readJson(req))); },
  // A program signs in through the browser (src/device.js): it starts, a person approves with their own key, it collects
  'POST /api/device': (req, res) => send(res, 200, device.start(), { 'cache-control': 'no-store' }),
  'POST /api/device/approve': async (req, res) => { const body = await readJson(req);
    if (body.signin) return send(res, 200, device.approve(body));
    const a = auth(req), no = badKey(a); if (no) return fail(res, ...no);
    send(res, 200, device.approve(body, req.headers['x-api-key'] ?? /^Bearer\s+(.+)$/i.exec(req.headers.authorization)[1])); },
  'POST /api/device/token': async (req, res) => send(res, 200, device.collect(await readJson(req)), { 'cache-control': 'no-store' }),
  'GET /api/signin/*': async (req, res, url) => { const [, n, end] = /^\/api\/signin\/(\w+)(\/callback)?$/.exec(url.pathname) ?? [];
    const b = end ? { location: await device.finish(n, url.searchParams, req.headers.cookie) } : device.begin(n);
    res.writeHead(303, { location: b.location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...(b.cookie && { 'set-cookie': b.cookie }) }).end(); },
  'POST /api/join': async (req, res) => send(res, 200, join(await readJson(req)), { 'cache-control': 'no-store' }), // the invite itself is the permission
  'PUT /api/orgs/*': async (req, res, url) => { const no = notAdmin(req); if (no) return fail(res, ...no);
    const m = /^\/api\/orgs\/([^/]+)\/provider-keys\/([^/]+)$/.exec(url.pathname);
    if (!m) return fail(res, 404, 'not found', 'not_found');
    const team = getOrg(decodeURIComponent(m[1])).name; // a key is stored only for an organisation that exists
    send(res, 200, saveProviderKey(team, decodeURIComponent(m[2]), await readJson(req))); },
  'DELETE /api/orgs/*': async (req, res, url) => { const no = notAdmin(req); if (no) return fail(res, ...no);
    const who = dataOf(url, 'data');
    if (who) return send(res, 200, erase(who, await confirmed(req)));
    const m = /^\/api\/orgs\/([^/]+)\/(members|invites|provider-keys)\/([^/]+)$/.exec(url.pathname);
    if (!m) return fail(res, 404, 'not found', 'not_found');
    send(res, 200, ({ members: removeMember, invites: withdrawInvite, 'provider-keys': dropProviderKey })[m[2]](decodeURIComponent(m[1]), decodeURIComponent(m[3]))); },
  'POST /api/keys': async (req, res) => { const no = notAdmin(req); if (no) return fail(res, ...no); send(res, 200, createKey(await readJson(req))); },
  'POST /api/keys/*': (req, res, url) => { const no = notAdmin(req); if (no) return fail(res, ...no);
    const m = /^\/api\/keys\/([^/]+)\/revoke$/.exec(url.pathname);
    if (!m) return fail(res, 404, 'not found', 'not_found');
    send(res, 200, revokeKey(decodeURIComponent(m[1]))); },

  // A mark on an answer of the caller's own team: { request_id: its x-request-id, good: true or false }. A second mark replaces the first.
  'POST /v1/feedback': async (req, res) => { const a = auth(req), no = badKey(a) ?? lacks(a, 'chat'); if (no) return fail(res, ...no);
    const { request_id, good, over } = await readJson(req);
    if (typeof request_id !== 'string' || typeof good !== 'boolean') return fail(res, 400, 'send request_id (the x-request-id of the answer) and good (true or false)', 'invalid_request');
    const answer = id => db.prepare('select id, served_model from requests where correlation_id = ? and team = ? order by id desc limit 1').get(String(id), teamId(a.team));
    const row = answer(request_id), lost = over == null ? null : answer(over);
    if (!row || (over != null && !lost)) return fail(res, 404, 'no answer with that request_id for this organisation', 'not_found');
    // over: the answer it was picked over in a blind comparison. The one not picked gets no bad mark: it may have been fine too.
    if (lost && (!good || !row.served_model || !lost.served_model || row.served_model === lost.served_model)) return fail(res, 400, 'over is the request_id of another model\'s answer, sent with good: true', 'invalid_request');
    db.prepare('insert or replace into feedback (request, key_id, good, created, versus) values (?,?,?,?,?)').run(row.id, a.keyId ?? '', +good, Date.now(), lost?.id ?? null);
    send(res, 200, { request_id, good, ...(lost && { over, picked: row.served_model, not_picked: lost.served_model }) }); },
  // The blind comparisons of this organisation, model by model
  'GET /v1/scoreboard': (req, res) => { const a = auth(req), no = admit(a); if (no) return fail(res, ...no);
    send(res, 200, { data: db.prepare(`select model, sum(won) picked, count(*) compared from (
      select r.served_model model, 1 won from feedback f join requests r on r.id = f.request where f.versus is not null and r.team = :t
      union all select r.served_model, 0 from feedback f join requests r on r.id = f.versus where r.team = :t) where model is not null group by model order by 1.0 * sum(won) / count(*) desc, count(*) desc, model`).all({ t: teamId(a.team) }) }); },
  // One picture (src/images.js)
  'POST /v1/images/generations': async (req, res) => { const a = auth(req), no = admit(a); if (no) return fail(res, ...no);
    const body = await readJson(req); send(res, 200, await picture({ ...await ctxFrom(req, a), door: 'images' }, body)); },
  // Everything this key's person has stored (src/erase.js). DELETE counts first; {"confirm": "<their name>"} erases it, the key included.
  'GET /v1/me/export': (req, res) => { const a = auth(req), no = mine(a) ?? limited(a); no ? fail(res, ...no) : sendExport(res, { team: a.team, id: a.personId }); },
  'DELETE /v1/me/data': async (req, res) => { const a = auth(req), no = mine(a); if (no) return fail(res, ...no);
    send(res, 200, erase({ team: a.team, id: a.personId }, await confirmed(req))); },
  'GET /v1/me': (req, res) => { const a = auth(req), no = badKey(a) ?? lacks(a, 'usage:own'); if (no) return fail(res, ...no); send(res, 200, me(a)); },
  'GET /v1/usage': usage(summary),
  'GET /v1/usage/calls': usage(calls),
  'GET /v1/usage/calls/*': usage((a, q, url) => one(a, named(url), q)),
  'GET /v1/usage/sessions': usage(sessions),
  'GET /v1/usage/sessions/*': usage((a, q, url) => sessionTrace(a, named(url), q)),
  'GET /v1/usage/tags/*': usage((a, q, url) => byTag(a, named(url), q)),
  'GET /v1/usage/reviews': usage(reviews),
  'GET /v1/usage/report': (req, res, url) => { const a = who(req), no = badKey(a) ?? lacks(a, 'usage:own') ?? (a.team == null ? null : limited(a)); if (no) return fail(res, ...no);
    const { format, ...q } = Object.fromEntries(url.searchParams), r = report(a, q);
    if (format !== 'csv') return send(res, 200, r, { 'cache-control': 'no-store' });
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${SLUG}-${r.month}.csv"`, 'cache-control': 'no-store' }); res.end(reportCsv(r)); },
  // A document this gateway made (src/made.js): only with the key that made it, or another key of the same person
  'GET /v1/documents/*': (req, res, url) => { const a = auth(req), no = badKey(a) ?? limited(a); if (no) return fail(res, ...no);
    const d = open(a, url.pathname.slice('/v1/documents/'.length));
    res.writeHead(200, { 'content-type': d.type, 'content-length': d.body.length, 'content-disposition': `attachment; filename="${d.name}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }); res.end(d.body); },
  'GET /v1/usage/live': live,
  'POST /v1/usage/jobs': async (req, res) => { const a = auth(req), no = badKey(a) ?? lacks(a, 'chat') ?? limited(a); if (no) return fail(res, ...no); send(res, 200, endJob(a, await readJson(req))); },
  'GET /v1/models': (req, res) => {
    const ant = req.headers['anthropic-version'], a = auth(req), no = badKey(a);
    if (no) return (ant ? aerr : fail)(res, ...no);
    const live = liveFor(a), data = [MODEL_PREFIX + 'auto', ...live.map(m => MODEL_PREFIX + m.id)].map(id => modelInfo(id, live, a.team));
    if (ant) return send(res, 200, { data: data.map(anthropicModel), has_more: false, first_id: data[0].id, last_id: data.at(-1).id });
    send(res, 200, { object: 'list', data });
  },
  // GET /v1/models/{id} and /v1/models/{id}/endpoints; ids may carry the <slug>/ prefix or the old kif/ one
  'GET /v1/models/*': (req, res, url) => {
    const ant = req.headers['anthropic-version'], a = auth(req), no = badKey(a);
    if (no) return (ant ? aerr : fail)(res, ...no);
    const rest = decodeURIComponent(url.pathname.slice('/v1/models/'.length)), ep = rest.endsWith('/endpoints');
    const m = modelInfo(ep ? rest.slice(0, -'/endpoints'.length) : rest, liveFor(a), a.team);
    if (!m) return (ant ? aerr : fail)(res, 404, `unknown model "${rest}"`, ant ? 'model_not_found' : 'invalid_request');
    if (ant && !ep) return send(res, 200, anthropicModel(m));
    send(res, 200, ep ? { id: m.id, object: 'list', data: m.kif.endpoints ?? [] } : m);
  },

  'POST /v1/chat/completions': async (req, res) => {
    const g = await gateway(req, res, 'openai', b => b, (s, m, c, hd) => fail(res, s, m, c, hd));
    if (!g) return;
    const { r, body } = g;
    if (r.streamed) return; // raw token stream: already sent
    if (r.status !== 200) return send(res, r.status, r.body, { ...kifHeaders(r.kif), ...r.headers });
    if (body.stream) return sendSse(res, r);
    send(res, 200, r.body, { ...kifHeaders(r.kif), ...r.headers });
  },
  'POST /v1/messages': async (req, res) => {
    const g = await gateway(req, res, 'anthropic', toOpenAI, (s, m, c, hd) => aerr(res, s, m, c, hd));
    if (!g) return;
    if (g.r.streamed) return; // already sent
    const { r, body } = g, hd = { ...kifHeaders(r.kif), ...r.headers };
    if (r.status !== 200) return aerr(res, r.status, r.body.error.message, r.body.error.code, hd, r.body.error.param);
    const msg = toAnthropic(r.body, body.model);
    Object.assign(msg, { usage: { ...msg.usage, cost: r.kif.cost_usd }, kif: r.kif });
    if (!body.stream) return send(res, 200, msg, hd);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-kif-stream': 'buffered', ...hd });
    res.end(toSse(msg));
  },

  'POST /mcp': (req, res) => mcpHttp(req, res),
  'GET /mcp': (req, res) => send(res, 405, rpcErr(-32000, 'this server offers no server-sent stream: POST one JSON-RPC message to /mcp'), { allow: 'POST' }),
  'POST /v1/responses': (req, res) => responsesDoor(req, res),
  'POST /responses': (req, res) => responsesDoor(req, res), // clients configured with a base URL that has no /v1


  'POST /v1/messages/count_tokens': async (req, res) => {
    const a = auth(req), no = badKey(a);
    if (no) return aerr(res, ...no);
    const body = await readJson(req);
    if (!Array.isArray(body?.messages)) return aerr(res, 400, '"messages" must be an array', 'invalid_request', {}, 'messages');
    const o = toOpenAI(body), id = bareModel(body.model ?? ''), m = liveFor(a).find(x => x.id === id);
    // auto has no model yet: the count is gpt-oss's, the family it starts with
    send(res, 200, { input_tokens: Math.ceil(countBody(o) * (m ? factor(m.id) : 1)) + images(o) * (m ? imageTokens(m) : 2048) });
  },
};

const CID = /^[\w.:-]{1,128}$/;
// Old and new header names side by side. A request may send x-<slug>-* or x-kif-* (the new name wins when both come);
// every x-kif-* response header also goes out as x-<slug>-*. Inside, the code reads and writes the kif names.
const OLD_HEADER = 'x-kif-';
function aliasHeaders(req, res) {
  for (const [k, v] of Object.entries(req.headers)) if (k.startsWith(HEADER_PREFIX)) req.headers[OLD_HEADER + k.slice(HEADER_PREFIX.length)] = v;
  const both = hs => {
    if (hs && typeof hs === 'object' && !Array.isArray(hs))
      for (const k of Object.keys(hs)) if (k.toLowerCase().startsWith(OLD_HEADER) && hs[k] != null) hs[HEADER_PREFIX + k.slice(OLD_HEADER.length)] = hs[k];
    return hs;
  };
  const writeHead = res.writeHead.bind(res);
  res.writeHead = (status, ...rest) => {
    const left = res.capLeft?.(); // read when the answer goes out, so a finished call is already in it
    if (left != null) for (const [k, v] of Object.entries(both({ 'x-kif-cap-left-usd': left }))) res.setHeader(k, v);
    return writeHead(status, ...rest.map(both));
  };
  // x-kif-steps: 1, sent by the chat page. The reply opens at once with a "step" event for each thing the gateway starts
  // to do, then a "head" event with the status and headers the reply would have had, then that reply's body, unchanged.
  res.steps = () => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-kif-steps': '1' });
    const event = (name, data) => res.writableEnded || res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    res.step = (step, data) => event('step', { step, ...data });
    res.headless = true; // no status said yet
    res.writeHead = (status, headers) => {
      res.headless = false;
      const left = res.capLeft?.();
      event('head', { status, headers: { ...res.getHeaders(), ...both({ ...headers, ...(left != null && { 'x-kif-cap-left-usd': left }) }) } });
    };
    res.step('received');
  };
}
export function createApp() {
  return http.createServer(async (req, res) => {
    // every response, refusals included, carries the correlation id (the client's own if it sent a sane one)
    const sent = req.headers['x-correlation-id'];
    req.cid = typeof sent === 'string' && CID.test(sent) ? sent : crypto.randomUUID();
    for (const n of ['x-correlation-id', 'x-request-id', 'request-id']) res.setHeader(n, req.cid);
    aliasHeaders(req, res);
    const url = new URL(req.url, 'http://x');
    const anthropic = url.pathname.startsWith('/v1/messages');
    try {
      const key = `${req.method} ${url.pathname}`;
      const handler = routes[key] || (req.method === 'GET' && url.pathname.startsWith('/v1/models/') && routes['GET /v1/models/*'])
        || (req.method === 'GET' && url.pathname.startsWith('/assets/') && routes['GET /assets/*'])
        || (req.method === 'GET' && url.pathname.startsWith('/cli/') && routes['GET /cli/*'])
        || (req.method === 'GET' && url.pathname.startsWith('/docs/') && routes['GET /docs/*'])
        || (req.method === 'GET' && routes[`GET ${/^\/v1\/usage\/(calls|sessions|tags)\/(?=.)/.exec(url.pathname)?.[0]}*`])
        || (url.pathname.startsWith('/api/mcp-servers/') && routes[req.method + ' /api/mcp-servers/*'])
        || (req.method === 'GET' && url.pathname.startsWith('/v1/documents/') && routes['GET /v1/documents/*'])
        || (req.method === 'GET' && url.pathname.startsWith('/api/signin/') && routes['GET /api/signin/*'])
        || (req.method === 'GET' && url.pathname.startsWith('/python/') && routes['GET /python/*'])
        || (url.pathname.startsWith('/api/chat/files/') && routes[req.method + ' /api/chat/files/*'])
        || (url.pathname.startsWith('/api/kept/') && routes[`${req.method} /api/kept/*`])
        || (url.pathname.startsWith('/api/chats/') && routes[`${req.method} /api/chats/*`])
        || (url.pathname.startsWith('/api/keys/') && routes[`${req.method} /api/keys/*`])
        || (url.pathname.startsWith('/api/orgs/') && routes[`${req.method} /api/orgs/*`]);
      if (!handler) return fail(res, 404, 'not found');
      await handler(req, res, url);
    } catch (e) {
      // name and stack frames only: an error message can quote request or upstream text
      if (!e.status) console.error(`internal error ${req.cid}: ${e.name}\n${String(e.stack).split('\n').slice(1).join('\n')}`);
      if (res.headersSent && !res.headless) return res.end();
      const [status, msg, code] = e.status ? [e.status, e.message, e.code ?? 'invalid_request'] : [500, 'internal error', 'upstream_unavailable'];
      anthropic ? aerr(res, status, msg, code, undefined, e.param) : send(res, status, errBody(msg, code, e.param ? { param: e.param } : {}));
    }
  });
}

if (import.meta.main) {
  // localhost by default; set HOST=0.0.0.0 only behind TLS when deploying
  const port = process.env.PORT || 8787, host = process.env.HOST || '127.0.0.1';
  await probeOllama(); setInterval(probeOllama, 60_000).unref(); // Ollama counts only while it answers
  expire(); setInterval(expire, 3600_000).unref();
  const app = createApp().listen(port, host, () => console.log(`${SLUG} listening on http://${host}:${app.address().port}`)); // real port, also when PORT=0
}
