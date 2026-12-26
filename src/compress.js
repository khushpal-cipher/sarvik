import { jaccard } from './cache.js';
import { countText as estTokens } from './tokens.js';
import { faithful } from './checks.js';
import { createHash } from 'node:crypto';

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

// ---------- a summary of the old turns of a long chat ----------
export const SUMMARY_OVER = () => Number(process.env.KIF_SUMMARY_OVER) || 6000; // tokens of conversation, system messages not counted
const KEEP = 6; // the newest messages, sent word for word
const SAID = 1000; // tokens of the person's own short statements that stay word for word
const ASK = `You shorten the older part of a chat so that the chat can go on without it. Write at most 300 words of plain sentences.
Start with what the person told about themselves, their work and their plans, and with what was decided or suggested, by whom. Then one short sentence for each other topic with its result; leave out how it was worked out. Copy each number, code, date and name exactly as it is written. Leave out small talk. Add nothing that is not in the chat, and do not count things.`;
const textOf = m => typeof m.content === 'string' ? m.content : (m.content ?? []).map(p => p.text ?? '').join('\n');
const print = ms => createHash('sha256').update(JSON.stringify(ms.map(m => [m.role, m.content]))).digest('hex');

// ask(messages) -> the small model's text. saved: { covers, hash, text } from an earlier turn of the same chat.
// -> { messages, stats, summary } with the old turns replaced, or { messages, why } with the chat as it was: when it is
// short, when the model fails, and when the summary has a number, code or name that the old turns do not have.
export async function summarise({ messages, ask, saved = null, over = SUMMARY_OVER() }) {
  const system = messages.filter(m => m.role === 'system'), talk = messages.filter(m => m.role !== 'system');
  const size = ms => ms.reduce((n, m) => n + estTokens(textOf(m)), 0), before = size(talk);
  if (before <= over || talk.length <= KEEP + 1 || talk.some(m => m.tool_calls || m.role === 'tool')) return { messages, why: 'short' };
  // A small model drops what it finds unimportant, and that was every time the thing asked for later (0 of 7 facts kept in
  // our test), so what the person said in short, without asking, is not left to it.
  const stated = covers => { let left = SAID; return talk.slice(0, covers).filter(m => m.role === 'user').map(textOf).filter(t => t.length <= 400 && !t.includes('?') && (left -= estTokens(t)) >= 0); };
  const make = (text, covers) => {
    const said = stated(covers), out = [...system, { role: 'user', content: `[The first ${covers} messages of this chat, as a summary]\n${text}${said.length ? `\n\n[What I said there, word for word]\n${said.join('\n')}` : ''}` }, { role: 'assistant', content: 'I have the summary.' }, ...talk.slice(covers)];
    return { messages: out, stats: { used: true, messages_summarised: covers, tokens_before_est: before, tokens_after_est: size(out.slice(system.length)) } };
  };
  if (saved && saved.covers < talk.length && saved.hash === print(talk.slice(0, saved.covers))) {
    const again = make(saved.text, saved.covers);
    if (again.stats.tokens_after_est <= over) return again;
  } else saved = null;
  let covers = talk.length - KEEP;
  if (talk[covers].role !== 'user') covers--; // the kept part starts with a question
  const old = talk.slice(0, covers), read = saved ? [{ role: 'summary of the start', content: saved.text }, ...old.slice(saved.covers)] : old;
  let text;
  try { text = (await ask([{ role: 'system', content: ASK }, { role: 'user', content: read.map(m => `${m.role}: ${textOf(m)}`).join('\n\n') }]))?.trim(); }
  catch (e) { return { messages, why: `no summary: ${e.message}` }; }
  if (!text) return { messages, why: 'no summary: the model said nothing' };
  if (!faithful(text, old.map(textOf).join('\n'))) return { messages, why: 'summary refused: it has a number, code or name that is not in the chat' };
  const done = make(text, covers);
  return done.stats.tokens_after_est < before ? { ...done, summary: { covers, hash: print(old), text } } : { messages, why: 'the summary is not shorter' };
}
