// POST /v1/images/generations: one picture from Cloudflare Workers AI, with the key the text models already use there. It
// counts against the same free 10,000 neurons a day. The words asked for go to Cloudflare; the ledger keeps the cost only.
import { randomBytes } from 'node:crypto';
import { offline } from './upstream.js';
import { record, reserve, release, sessionId, teamId, r8 } from './ledger.js';
import { holdTtlMs } from './pipeline.js';
import { put } from './kept.js';

export const IMAGE_MODEL = 'flux-1-schnell';
// Cloudflare's price list, read 2026-12-27: $0.0000528 for each 512 x 512 tile and $0.0001056 a step. The size is not
// documented; this counts 1024 x 1024 (4 tiles) at the 4 steps asked for, about 58 neurons.
const STEPS = 4, PRICE = r8(4 * 0.0000528 + STEPS * 0.0001056), MAX_PROMPT = 2048;
export const imagesOn = () => !!(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_AI_BASE_URL) && !offline();
const err = (status, message, code = 'upstream_error') => Object.assign(new Error(message), { status, code });
const WHY = { 401: 'refused the key of this gateway', 403: 'refused the key of this gateway', 429: 'is busy, or its free allowance for today is used up' };
const TYPES = [['/9j/', 'image/jpeg'], ['iVBORw0KGgo', 'image/png']];

// a: who asks, as auth() returns it, with what the ledger row needs. The body is OpenAI's: { prompt, model, n, response_format }.
export async function picture(a, { prompt, model, n = 1, response_format = 'b64_json' } = {}) {
  if (offline()) throw err(403, 'pictures are off: this gateway is set to use nothing outside it (KIF_OFFLINE)', 'permission_denied');
  if (!imagesOn()) throw err(503, 'pictures are not set up on this gateway: they need CLOUDFLARE_API_TOKEN and CLOUDFLARE_AI_BASE_URL', 'not_configured');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT) throw err(400, `prompt must be 1 to ${MAX_PROMPT} characters`, 'invalid_request');
  if (model != null && String(model).split('/').at(-1) !== IMAGE_MODEL) throw err(404, `the only picture model here is ${IMAGE_MODEL}`, 'model_not_found');
  if (n !== 1) throw err(400, 'n must be 1: one picture for each request', 'invalid_request');
  if (response_format !== 'b64_json') throw err(400, 'response_format must be b64_json', 'invalid_request');

  const t0 = Date.now(), hold = reserve(a.personId, a.personCap, PRICE, holdTtlMs(), t0, { team: a.team, cap: a.orgCap, room: a.room }, { id: a.keyId, cap: a.monthlyCap });
  if (hold && !hold.id) throw err(429, `a picture costs $${PRICE}, and the monthly limit of this ${hold.scope} does not allow it`, 'quota_exceeded');
  let image = null, type, why = 'could not be reached';
  try {
    const r = await fetch(process.env.CLOUDFLARE_AI_BASE_URL.replace(/\/v1\/?$/, '') + '/run/@cf/black-forest-labs/' + IMAGE_MODEL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { authorization: 'Bearer ' + process.env.CLOUDFLARE_API_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ prompt, steps: STEPS }) });
    if (!r.ok) { why = WHY[r.status] ?? `answered ${r.status}`; await r.body?.cancel(); }
    else {
      why = 'sent no picture that could be read';
      const got = (await r.json()).result?.image;
      type = typeof got === 'string' && /^[A-Za-z0-9+/]+=*$/.test(got) && TYPES.find(([start]) => got.startsWith(start))?.[1];
      if (type) image = got;
    }
  } catch { /* why says it, without the provider's own words */ } finally {
    const ms = Date.now() - t0, ok = !!image, name = 'image/' + IMAGE_MODEL;
    record({ team: teamId(a.team), key_id: a.keyId ?? null, person_id: a.personId ?? null, tags: JSON.stringify(a.tags ?? {}), requested_model: 'image', baseline_model: null,
      tier_path: JSON.stringify([{ model: name, ok }]), served_model: ok ? name : null, gates: '{}', tokens_in: 0, tokens_out: 0, actual_usd: ok ? PRICE : 0, baseline_usd: ok ? PRICE : 0, saved_usd: 0,
      cache_hit: 0, form_ok: ok ? 1 : 0, escalations: 0, gate_failed: 0, latency_ms: ms, upstream_ms: ms, features: '{}',
      route_reason: ok ? 'one picture from cloudflare' : `picture: cloudflare ${why}`, correlation_id: a.correlationId ?? null, session_id: sessionId({}, a), endpoint: a.door ?? null });
    if (hold) release(hold.id);
  }
  if (!image) throw err(502, `the picture provider ${why}`);
  // paid for already: a picture that cannot be kept (a key that stores nothing, or too many) is still handed over
  let kept = null, not_kept;
  try { kept = put(a, 'image', { name: 'img-' + randomBytes(6).toString('hex'), about: prompt.trim().slice(0, 500), body: image }).name; } catch (e) { not_kept = e.message; }
  return { created: Math.floor(t0 / 1000), data: [{ b64_json: image }], media_type: type, model: IMAGE_MODEL, cost_usd: PRICE, kept, ...(not_kept && { not_kept }) };
}
