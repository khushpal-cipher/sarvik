import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashEmbed } from './semcache.js';

// Retrieval embeddings by meaning, local and free: Model2Vec potion-base-8M (MIT), a static model whose
// sentence vector is the mean of its word-piece vectors. Plain JS, no package. Fetch it once with
// `node scripts/get-embed-model.mjs`; without it, retrieval falls back to the word-hashing embedder.
export const EMBED_DIR = process.env.KIF_EMBED_DIR || fileURLToPath(new URL('../embed-model', import.meta.url));

let model; // undefined: not loaded yet; null: not available
function load() {
  if (model !== undefined) return model;
  const file = f => join(EMBED_DIR, f);
  if (process.env.KIF_RETRIEVAL_MODEL === 'off') return (model = null);
  if (!['tokenizer.json', 'model.safetensors'].every(f => existsSync(file(f)))) return (model = null);
  const tok = JSON.parse(readFileSync(file('tokenizer.json'), 'utf8')).model;
  const buf = readFileSync(file('model.safetensors')), n = Number(buf.readBigUInt64LE(0));
  const t = JSON.parse(buf.subarray(8, 8 + n).toString('utf8')).embeddings, [rows, dim] = t.shape;
  if (t.dtype !== 'F32') throw new Error('embedding model: expected F32 weights');
  const start = 8 + n + t.data_offsets[0];
  const w = new Float32Array(buf.buffer.slice(buf.byteOffset + start, buf.byteOffset + start + rows * dim * 4));
  return (model = { vocab: new Map(Object.entries(tok.vocab)), unk: tok.unk_token, w, dim });
}

// BERT normalisation (lowercase, accents stripped, control characters dropped), then split on spaces and
// punctuation, then greedy longest-match word pieces, as the model's own tokenizer.json specifies.
const PUNCT = /[\p{P}\p{S}]/u;
export function wordPieces(text, vocab) {
  const clean = text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().replace(/[\p{Cc}\p{Cf}]/gu, ' ');
  const words = clean.split(/\s+/).flatMap(w => w.split(/([\p{P}\p{S}])/u)).filter(Boolean);
  const out = [];
  for (const word of words) {
    if (word.length > 100) { out.push(null); continue; }
    if (PUNCT.test(word) && vocab.has(word)) { out.push(vocab.get(word)); continue; }
    const pieces = [];
    for (let s = 0; s < word.length;) {
      let e = word.length, id;
      for (; e > s; e--) { id = vocab.get((s ? '##' : '') + word.slice(s, e)); if (id !== undefined) break; }
      if (e === s) { pieces.length = 0; pieces.push(null); break; }
      pieces.push(id); s = e;
    }
    out.push(...pieces);
  }
  return out.filter(id => id !== null).slice(0, 512);
}

// { name, vec(text) } for the best embedder available here.
export function embedder() {
  const m = load();
  if (!m) return { name: 'hash512', vec: hashEmbed };
  return { name: 'potion-base-8M', vec: text => {
    const v = new Float64Array(m.dim), ids = wordPieces(text, m.vocab);
    for (const id of ids) for (let j = 0; j < m.dim; j++) v[j] += m.w[id * m.dim + j];
    const norm = Math.hypot(...v) || 1;
    return Array.from(v, x => +(x / norm).toFixed(6));
  } };
}
