import { createHash } from 'node:crypto';

export function lastUser(body) {
  const m = body.messages?.at(-1);
  if (m?.role !== 'user') return null;
  const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
  return Array.isArray(parts) && parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : null;
}

// Freshness rule: no tools, and the client vouches for the data version. Otherwise freshness is unprovable = miss.
// A key made with cache "exact" vouches for all its calls instead, but only where the same call would be asked for the same
// answer again: temperature 0 or not set.
const exactOnly = (body, ctx) => !ctx.dataVersion && ctx.cache === 'exact' && !(body.temperature > 0);
export const cacheable = (body, ctx) => !ctx.noStore && !body.tests && !body.tools?.length && (!!ctx.dataVersion || exactOnly(body, ctx)) && lastUser(body) !== null;

// What the answer is filed under. By data version: the conversation, so a reworded or differently routed question can
// share it. For an exact-cache key: everything that was sent, model and limits included.
export function fileUnder(body, ctx, floor = 0) {
  if (!exactOnly(body, ctx)) return cacheKey(body, floor ? `${ctx.dataVersion}\0tier ${floor}` : ctx.dataVersion, ctx.team ?? null);
  const { stream, stream_options, user, metadata, ...sent } = body;
  return createHash('sha256').update(JSON.stringify(['exact', ctx.team ?? null, floor, ctx.modelHeader ?? null, ctx.task ?? null, sent])).digest('hex');
}

// team is part of the key so one tenant can never be served another tenant's answer.
export const cacheKey = (body, dataVersion, team = null) => createHash('sha256')
  .update(JSON.stringify([team, body.messages.slice(0, -1), body.response_format ?? null, dataVersion, ...(body.stop ? [body.stop] : [])])).digest('hex');

const shingles = s => {
  const w = s.toLowerCase().split(/\s+/).filter(Boolean), n = Math.min(3, w.length);
  return new Set(w.slice(0, w.length - n + 1).map((_, i) => w.slice(i, i + n).join(' ')));
};
export function jaccard(a, b) {
  const A = shingles(a), B = shingles(b);
  const inter = [...A].filter(x => B.has(x)).length;
  return inter / (A.size + B.size - inter || 1);
}
