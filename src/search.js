// Web search (web_search over MCP, and x-kif-tools: web). The plan for the provider is in search.md, next to this file.
// KIF_SEARCH names the provider, KIF_SEARCH_KEY holds its key, KIF_SEARCH_URL replaces its address when it is not the usual one.
// Only PROVIDERS knows what a provider's request and answer look like: everything else sees { title, url, text, date }.
import { offline } from './upstream.js';
import { record, reserve, release, sessionId, teamId, r8 } from './ledger.js';
import { holdTtlMs } from './pipeline.js';

const FRESH = { day: 'pd', week: 'pw', month: 'pm', year: 'py' };
const PROVIDERS = {
  tavily: { url: 'https://api.tavily.com/search',
    request: (url, key, { query, limit, since }) => [url, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, max_results: limit, search_depth: 'basic', include_published_date: true, ...(since && { time_range: since }) }) }], // basic: 1 credit, advanced is 2
    read: j => j.results.map(r => ({ title: r.title, url: r.url, text: r.content, date: r.published_date })) },
  // written from Brave's documentation and tested against a stand-in: never called with a real key yet
  brave: { url: 'https://api.search.brave.com/res/v1/web/search',
    request: (url, key, { query, limit, since }) => [`${url}?${new URLSearchParams({ q: query, count: limit, text_decorations: 'false', ...(since && { freshness: FRESH[since] }) })}`, { headers: { 'x-subscription-token': key, accept: 'application/json' } }],
    read: j => (j.web?.results ?? []).map(r => ({ title: r.title, url: r.url, text: r.description, date: r.page_age })) },
};
const err = (status, message, code = 'upstream_error') => Object.assign(new Error(message), { status, code });
const WHY = { 401: 'refused the key of this gateway', 403: 'refused the key of this gateway', 402: 'has no searches left on this plan', 429: 'is busy, or its limit is reached', 432: 'has no searches left on this plan', 433: 'has no searches left on this plan' };

// a: who asks, as auth() returns it, with what the ledger row needs (tags, correlationId, session, door, body). The words
// searched for go to the provider and are not kept here.
export async function search(a, { query, limit = 5, since }) {
  const name = process.env.KIF_SEARCH || 'tavily', p = Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : null, key = process.env.KIF_SEARCH_KEY;
  if (!p) throw err(503, `KIF_SEARCH must be ${Object.keys(PROVIDERS).join(' or ')}`, 'not_configured');
  if (!key) throw err(503, 'web search is not set up on this gateway: KIF_SEARCH_KEY is not set', 'not_configured');
  if (offline()) throw err(403, 'web search is off: this gateway is set to use nothing outside it (KIF_OFFLINE)', 'permission_denied');
  if (!query.trim() || query.length > 400) throw err(400, 'query must be 1 to 400 characters', 'invalid_request');
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw err(400, 'limit must be a whole number from 1 to 10', 'invalid_request');
  if (since != null && !Object.hasOwn(FRESH, since)) throw err(400, `since must be ${Object.keys(FRESH).join(', ')}`, 'invalid_request');

  const price = Math.max(0, Number(process.env.KIF_SEARCH_USD) || 0), t0 = Date.now(); // 0 on a free plan
  const hold = price && reserve(a.personId, a.personCap, price, holdTtlMs(), t0, { team: a.team, cap: a.orgCap, room: a.room }, { id: a.keyId, cap: a.monthlyCap });
  if (hold && !hold.id) throw err(429, `a search costs $${price}, and the monthly limit of this ${hold.scope} does not allow it`, 'quota_exceeded');
  let results = null, why = 'could not be reached';
  try {
    const [url, init] = p.request(process.env.KIF_SEARCH_URL || p.url, key, { query, limit, since });
    const r = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) }); // a redirect would take the key along
    if (!r.ok) { why = WHY[r.status] ?? `answered ${r.status}`; await r.body?.cancel(); }
    else {
      why = 'sent an answer that could not be read';
      results = p.read(await r.json()).slice(0, limit).map(x => ({ title: String(x.title ?? ''), url: String(x.url ?? ''), text: String(x.text ?? '').slice(0, 2000), ...(x.date && { date: String(x.date) }) }));
    }
  } catch { /* why says it, without the provider's own words */ } finally {
    const ms = Date.now() - t0, ok = !!results, model = `search/${name}`;
    record({ team: teamId(a.team), key_id: a.keyId ?? null, person_id: a.personId ?? null, tags: JSON.stringify(a.tags ?? {}), requested_model: 'web_search', baseline_model: null,
      tier_path: JSON.stringify([{ model, ok }]), served_model: ok ? model : null, gates: '{}', tokens_in: 0, tokens_out: 0, actual_usd: ok ? r8(price) : 0, baseline_usd: ok ? r8(price) : 0, saved_usd: 0,
      cache_hit: 0, form_ok: ok ? 1 : 0, escalations: 0, gate_failed: 0, latency_ms: ms, upstream_ms: ms, features: '{}',
      route_reason: ok ? `web search: ${results.length} results from ${name}` : `web search: ${name} ${why}`, correlation_id: a.correlationId ?? null, session_id: sessionId(a.body ?? {}, a), endpoint: a.door ?? null });
    if (hold) release(hold.id);
  }
  if (!results) throw err(502, `the search provider ${why}`);
  return { results, cost_usd: r8(price) };
}
