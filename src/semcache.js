import { db } from './db.js';
import { STOP } from './compress.js';
// Freshness rule, key (incl. team) and last-user extraction are unchanged from cache.js.
export { cacheable, cacheKey, lastUser } from './cache.js';

const TTL = 7 * 24 * 3600 * 1000;
const DIM = 512;

db.exec(`create table if not exists sem_cache (id integer primary key autoincrement, key text not null,
  last_user text not null, embed text not null, embedder text not null, response text not null,
  data_version text, created integer not null, hits integer not null default 0);
create index if not exists sem_cache_key on sem_cache(key, created);`);

const unit = v => { const n = Math.hypot(...v) || 1; return v.map(x => x / n); };
const dot = (a, b) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);

const SYN = Object.fromEntries(Object.entries({
  refund: 'refund refunds refunded reimburse reimbursement repay repayment',
  cancel: 'cancel cancels cancelled canceled cancellation terminate unsubscribe',
  price: 'price prices pricing cost costs fee fees charge charges',
  delivery: 'delivery deliver delivered shipping ship shipped shipment',
  error: 'error errors bug bugs failure fails failed exception crash crashes',
}).flatMap(([canon, ws]) => ws.split(' ').map(w => [w, canon])));

const fnv = s => { let h = 0x811c9dc5; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0; return h; };

// Deterministic fallback: signed hashed unigrams + bigrams, stopwords out, a few synonyms folded.
export function hashEmbed(text) {
  const w = (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(x => (x.length >= 3 || /^\d+$/.test(x)) && !STOP.has(x))
    .map(x => SYN[x] ?? (x.length > 3 && x.endsWith('s') ? x.slice(0, -1) : x));
  const v = new Array(DIM).fill(0);
  for (const f of [...w, ...w.slice(1).map((x, i) => w[i] + ' ' + x)]) { const h = fnv(f); v[h % DIM] += h & 0x80000000 ? -1 : 1; }
  return unit(v);
}

let downUntil = 0;
// Ollama embeddings when reachable, else the hashing embedder. Never throws.
export async function embed(text) {
  const url = process.env.KIF_EMBED_URL ?? 'http://127.0.0.1:11434';
  if (url && url !== 'off' && Date.now() >= downUntil) {
    const model = process.env.KIF_EMBED_MODEL || 'nomic-embed-text';
    try {
      const r = await fetch(url.replace(/\/$/, '') + '/api/embeddings', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, prompt: text }), signal: AbortSignal.timeout(4000) });
      const v = r.ok ? (await r.json()).embedding : null;
      if (Array.isArray(v) && v.length) return { vec: unit(v), embedder: 'ollama:' + model };
    } catch {}
    downUntil = Date.now() + 60_000; // shortcut: one failed call skips Ollama for 60 s; fine for a local sidecar
  }
  return { vec: hashEmbed(text), embedder: 'hash' + DIM };
}

// Matching by meaning is off unless KIF_SEM_MIN names a limit: on the 200 question pairs of eval/tasks/pairs.jsonl no limit
// from 0.80 to 0.99 kept wrong hits at 1% or below and still found reworded questions (node scripts/eval.mjs --pairs).
export const semMin = (env = process.env) => { const n = Number(env.KIF_SEM_MIN); return n > 0 && n <= 1 ? n : null; };
// Numbers must match exactly: "order 12" and "order 45" read alike but need different answers.
export const numbers = s => (s.match(/\d+/g) ?? []).sort().join();

export async function lookup(key, text, now = Date.now()) {
  // shortcut: linear scan of the newest 200 rows of one key; move to a vector index past that
  const rows = db.prepare(`select id, last_user, embed, embedder, response from sem_cache
    where key=? and created>? order by created desc, id desc limit 200`).all(key, now - TTL);
  const found = (r, kind, score) => {
    db.prepare('update sem_cache set hits = hits + 1 where id=?').run(r.id);
    return { response: JSON.parse(r.response), kind, score };
  };
  const exact = rows.find(r => r.last_user === text);
  if (exact) return found(exact, 'exact', 1);
  const min = semMin();
  if (!rows.length || !min) return null;
  const q = await embed(text);
  const n = numbers(text);
  let best = null, bs = -1;
  for (const r of rows) if (r.embedder === q.embedder && numbers(r.last_user) === n) { const s = dot(q.vec, JSON.parse(r.embed)); if (s > bs) { best = r; bs = s; } }
  return best && bs >= min ? found(best, 'semantic', +bs.toFixed(3)) : null;
}

// Call only after the answer passed its gate.
export async function store(key, text, response, dataVersion, now = Date.now()) {
  const e = semMin() ? await embed(text) : { vec: [], embedder: '' };
  db.prepare('delete from sem_cache where key=? and last_user=?').run(key, text);
  db.prepare(`insert into sem_cache (key, last_user, embed, embedder, response, data_version, created)
    values (?,?,?,?,?,?,?)`).run(key, text, JSON.stringify(e.vec), e.embedder, JSON.stringify(response), dataVersion, now);
}
