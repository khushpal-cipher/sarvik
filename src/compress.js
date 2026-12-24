import { jaccard } from './cache.js';
import { countText as estTokens } from './tokens.js';

// Context compression by selection: whole passages are kept byte-identical or dropped, never rewritten.
export { estTokens }; // the same count as count_tokens

export const STOP = new Set(('the and for are but not you your with this that from have has had was were will would can could ' +
  'should into about what when where which who whom how why its our their there them they then than also just very more most ' +
  'some any all each other such own same too out over under again once here off been being does did doing please').split(' '));
const CONSTRAINT = /must|never|only|format|json|schema|exactly/i;
const IDENT = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b|\b[a-z][a-z0-9]*_[a-z0-9_]+\b|\b\d+(?:\.\d+)?%|#\d+\b|\bv\d+(?:\.\d+)+\b/g;
const MIN_SCORE = 0.12;

const words = s => (s.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter(w => w.length >= 3 && !STOP.has(w));

// Blank lines split passages; a paragraph over 1200 chars splits on sentence ends. Each piece keeps its own
// trailing whitespace, so joining a paragraph's pieces with '' gives back the exact original text.
function passages(text) {
  return text.split(/\n[ \t]*\n/).flatMap((para, pi) => {
    if (!para.trim()) return [];
    const parts = para.length > 1200 ? para.match(/[^.!?]*[.!?]+(?:\s+|$)|[^.!?]+$/g) : [para];
    return parts.map(t => ({ para: pi, text: t }));
  });
}

export function compressMessages({ messages, task = '', budget = 0.55 }) {
  const size = ms => ms.reduce((n, m) => n + (typeof m.content === 'string' ? estTokens(m.content) : 0), 0);
  const before = size(messages);
  const last = messages.length - 1;
  const whole = (m, i) => i === last || m.role === 'system' || m.role === 'tool' || typeof m.content !== 'string'
    || (m.content.length < 400 && CONSTRAINT.test(m.content));

  const ps = messages.flatMap((m, mi) => whole(m, mi) ? [] : passages(m.content).map(p => ({ ...p, mi })));
  const same = { messages, stats: { before_tokens: before, after_tokens: before, saved_pct: 0 } };
  if (!ps.length) return same;

  // IDF-weighted overlap with the task, damped by length so long passages don't win on volume.
  const taskWords = new Set(words(task)), taskIds = new Set(task.match(IDENT) ?? []);
  const docs = ps.map(p => new Set(words(p.text)));
  const df = w => docs.filter(d => d.has(w)).length;
  const idf = new Map([...taskWords].map(w => [w, Math.log(1 + ps.length / (df(w) || 1))]));
  for (const [i, p] of ps.entries()) {
    let s = 0;
    for (const [w, v] of idf) if (docs[i].has(w)) s += v;
    if (CONSTRAINT.test(p.text)) s += 0.8;
    if ((p.text.match(IDENT) ?? []).some(x => taskIds.has(x))) s += 0.5;
    p.raw = s / (1 + Math.log(Math.max(1, (p.text.match(/\S+/g) ?? []).length)));
  }
  const max = Math.max(...ps.map(p => p.raw));
  for (const p of ps) p.score = max > 0 ? p.raw / max : 0;

  // Best first: drop near-duplicates of an already kept passage, keep until the budget is spent.
  // Budget is a share of the compressible tokens, so a large system prompt can't starve the passages.
  const allowed = budget * ps.reduce((n, p) => n + estTokens(p.text), 0);
  const kept = [];
  let used = 0;
  for (const p of [...ps].sort((a, b) => b.score - a.score)) {
    if (p.score < MIN_SCORE) break;
    if (kept.some(k => jaccard(k.text, p.text) >= 0.9)) continue;
    if (used + estTokens(p.text) > allowed) continue;
    kept.push(p); used += estTokens(p.text);
  }
  const dropped = ps.length - kept.length;
  if (!dropped) return same;

  const keep = new Set(kept);
  const note = `[kif: context compressed, ${dropped} of ${ps.length} passages dropped as unrelated or duplicated]`;
  const touched = [...new Set(ps.filter(p => !keep.has(p)).map(p => p.mi))];
  const out = messages.map((m, mi) => {
    if (!touched.includes(mi)) return m;
    const paras = new Map();
    for (const p of ps) if (p.mi === mi && keep.has(p)) paras.set(p.para, (paras.get(p.para) ?? '') + p.text);
    const body = [...paras.values()].join('\n\n'); // original order: ps and paras are already in document order
    return { ...m, content: mi === touched.at(-1) ? (body ? body + '\n\n' : '') + note : body || note };
  });
  const after = size(out);
  return { messages: out, stats: { before_tokens: before, after_tokens: after, saved_pct: +(100 * (1 - after / before)).toFixed(1) } };
}
