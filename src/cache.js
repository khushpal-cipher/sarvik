import { createHash } from 'node:crypto';
import { db } from './db.js';

const TTL = 7 * 24 * 3600 * 1000;
const NEAR = 0.85;

export function lastUser(body) {
  const m = body.messages?.at(-1);
  if (m?.role !== 'user') return null;
  const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
  return Array.isArray(parts) && parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : null;
}

// Freshness rule: no tools, and the client vouches for the data version. Otherwise freshness is unprovable = miss.
export const cacheable = (body, ctx) => !body.tools?.length && !!ctx.dataVersion && lastUser(body) !== null;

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

export function lookup(key, text, now = Date.now()) {
  // shortcut: scans the 200 newest entries of one key; upgrade to an index/embedding store past that
  const rows = db.prepare('select last_user, response from cache where key=? and created>? order by created desc limit 200')
    .all(key, now - TTL);
  const exact = rows.find(r => r.last_user === text);
  if (exact) return { response: JSON.parse(exact.response), kind: 'exact' };
  let best = null, bs = NEAR;
  for (const r of rows) { const s = jaccard(r.last_user, text); if (s >= bs) { best = r; bs = s; } }
  return best && { response: JSON.parse(best.response), kind: 'near' };
}

export function store(key, text, response, dataVersion, now = Date.now()) {
  db.prepare('delete from cache where key=? and last_user=?').run(key, text);
  db.prepare('insert into cache values (?,?,?,?,?)').run(key, text, JSON.stringify(response), dataVersion, now);
}
