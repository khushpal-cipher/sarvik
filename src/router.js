import { callModel, stallMs } from './upstream.js';
import { countText } from './tokens.js';

export const LOW = 0.35, HIGH = 0.65;

export const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p.text ?? '').join('\n') : '';

const HARD = ['architect', 'design', 'refactor', 'race', 'security', 'prove', 'migrat', 'optimi'];
const EASY = ['summari', 'translat', 'classif', 'extract', 'renam', 'format'];
// Work where a small model is often confidently wrong, or where a wrong answer costs someone something. Never tier 0.
const CARE = {
  maths: /\d\s*[-+*\/×÷^x]\s*\d|(\d[\d.,]*\D+){3}\?|\d\s*%|\b(calculat\w*|equations?|integrals?|derivatives?|probabilit\w+|percent\w*|how (many|much)|sum of|average|remainder|divisible|prime|square root|solve for|theorem|proof|prove|combinations?|permutations?|geometr\w+|algebra\w*|divisor|factorial|triangles?|circles?|radius|hexadecimal|binary number|sequence)\b/i,
  legal: /\b(legal\w*|law|laws|lawful\w*|lawsuits?|liab\w+|contracts?|contractual\w*|clauses?|tenant|landlord|lease|statut\w+|regulations?|gdpr|copyright|patents?|trademarks?|terminat\w+|breach|indemni\w+|jurisdiction|court|sue|sued|non-?compete|nda|warrant(y|ies))\b/i,
  medical: /\b(medic\w+|dos(e|es|age)|symptoms?|diagnos\w+|drugs?|prescri\w+|patients?|disease|pregnan\w+|allerg\w+|blood pressure|side effects?|ibuprofen|paracetamol|insulin)\b/i,
  money: /\b(tax(es|able|ation)?|vat|invest\w*|mortgages?|loans?|interest rates?|pension|salary|payroll|refund (amount|due)|depreciat\w+|dividends?|insurance|bankrupt\w*)\b/i,
};
const CODE = /```|\b(code|function|bug|compile|python|javascript|typescript|sql|regex|script|stack ?trace|unit test)\b/i;

export function features(body) {
  const msgs = body.messages ?? [];
  const last = textOf(msgs.findLast(m => m.role === 'user')?.content).toLowerCase();
  const all = msgs.map(m => textOf(m.content)).join('\n');
  const tools = body.tools?.length ?? 0;
  const type = body.response_format && body.response_format.type !== 'text' ? 'json'
    : tools ? 'agent_step' : body.tests || CODE.test(last) ? 'code' : 'text';
  return {
    type, tokens: countText(all), tools, depth: msgs.length,
    hard: HARD.filter(k => last.includes(k)).length, easy: EASY.filter(k => last.includes(k)).length,
    care: Object.keys(CARE).filter(k => CARE[k].test(last)),
  };
}

// Hand weights; v2 replaces them with a model fitted on the logged outcomes.
export function score(f) {
  const s = 0.3 + Math.min(f.tokens / 8000, 1) * 0.25 + Math.min(f.tools, 5) / 5 * 0.15
    + Math.min(f.depth, 10) / 10 * 0.1 + Math.min(f.hard, 2) * 0.2 - Math.min(f.easy, 2) * 0.15
    + ({ code: 0.15, agent_step: 0.15, json: -0.05, text: 0 })[f.type];
  return Math.min(1, Math.max(f.care?.length ? LOW : 0, +s.toFixed(3)));
}

// Ambiguous band: ask the tier-0 model for one word. shortcut: a reasoning model may burn its 3 tokens
// and answer nothing, then we default to MEDIUM; upgrade when the fitted classifier lands (v2).
export async function askTier(body, model, timer) {
  const last = textOf(body.messages.findLast(m => m.role === 'user')?.content).slice(0, 2000);
  const resp = await callModel(model, {
    messages: [
      { role: 'system', content: 'Rate how hard the user task is. Answer with exactly one word: EASY, MEDIUM or HARD.' },
      { role: 'user', content: last }],
    max_tokens: 3, temperature: 0,
  }, timer, stallMs()); // three tokens: do not wait for it as long as for an answer
  // no usable word: unclear, so MEDIUM, not the cheapest
  const word = /EASY|MEDIUM|HARD/i.exec(resp.choices?.[0]?.message?.content ?? '')?.[0].toUpperCase() ?? 'MEDIUM';
  return { word, tier: { EASY: 0, MEDIUM: 1, HARD: 2 }[word], resp };
}
