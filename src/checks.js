// Checks that need no model: sums, and values copied out of a text. Reasons never quote the answer (they reach the ledger).

// ---------- arithmetic ----------
const N = String.raw`\d+(?:\.\d+)?`, EXPR = String.raw`[(\s]*-?\s*${N}(?:[\s)]*[+\-*/^][\s(]*-?${N})+[\s)]*`;
const plain = s => s.normalize('NFKC').replace(/\*\*(?=\S)([^*\n]+?)\*\*/g, '$1').replace(/[×⋅·]|\\times|\\cdot/g, '*').replace(/÷|\\div/g, '/').replace(/[−–]/g, '-')
  .replace(/(\d)\s*[xX]\s*(?=\d)/g, '$1*').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/[$€£]/g, '');
// + - * / ^ and brackets; null when it does not add up to a finite number
export function compute(s) {
  const t = s.match(/\d+(?:\.\d+)?|[-+*/^()]/g) ?? []; let i = 0;
  const atom = () => { if (t[i] === '-') { i++; return -pow(); } if (t[i] === '(') { i++; const v = sum(); if (t[i++] !== ')') throw 0; return v; } if (!/^\d/.test(t[i] ?? '')) throw 0; return Number(t[i++]); };
  const pow = () => { const a = atom(); return t[i] === '^' ? (i++, a ** pow()) : a; };
  const mul = () => { let a = pow(); while (t[i] === '*' || t[i] === '/') a = t[i++] === '*' ? a * pow() : a / pow(); return a; };
  const sum = () => { let a = mul(); while (t[i] === '+' || t[i] === '-') a = t[i++] === '+' ? a + mul() : a - mul(); return a; };
  try { const v = sum(); return i === t.length && Number.isFinite(v) ? v : null; } catch { return null; }
}
const whole = v => Math.abs(v - Math.round(v)) < 1e-9 * Math.max(1, Math.abs(v));
// a whole result must be stated exactly; any other may be rounded or cut to the decimals that are shown
const states = (v, said) => Math.abs(v - Number(said)) <= (whole(v) ? 1e-9 : 10 ** -(said.split('.')[1]?.length ?? 0)) + 1e-9 * Math.abs(v);

const ASKED = new RegExp(String.raw`^\s*(?:please\s+)?(what(?:'s| is)|how much is|calculate|compute|work out|evaluate)?\s*:?\s*(${EXPR})\s*=?\s*[?.]?\s*(?:(?:reply|answer|respond|give)\b[^\d+*/=]*)?$`, 'i');
const EQUATION = new RegExp(String.raw`(?<![\w.)\]}%\\])(?<![)\]}%^*/+\-!]\s*)(${EXPR})=\s*(-?${N})(?!\.?\d|\s*[%*/+\-^(!\\=]|\s*(?:r|rem|remainder|mod|x)\b|[a-z])`, 'gi');

// null: no sum to check. { ok: false }: a sum in the answer is wrong. { ok, correct: true }: the question was one sum, and its result is the answer.
export function sums(prompt, answer) {
  const text = plain(answer);
  for (const line of text.split('\n')) for (const [, e, said] of line.matchAll(EQUATION)) { const v = compute(e); if (v !== null && !states(v, said)) return { ok: false }; }
  const q = ASKED.exec(plain(prompt)), e = q?.[2];
  // "what is 9/11" and "what is 24/7" are not sums, and neither is a date
  if (!e || (!/[*+^(]/.test(e) && !/\s[-/]\s/.test(e) && !/^(calc|comp|work|eval)/i.test(q[1] ?? ''))) return null;
  const v = compute(e), given = new Set(e.match(/\d+(?:\.\d+)?/g)), said = (text.match(/(?<![\w.])-?\d+(?:\.\d+)?/g) ?? []).filter(n => !given.has(n.replace('-', '')));
  if (v === null || !said.length) return null;
  if (!said.some(n => states(v, n))) return { ok: false };
  return { ok: true, correct: states(v, said.at(-1)) && (whole(v) || said.at(-1).includes('.')) };
}

// ---------- extraction ----------
const flat = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const numbersIn = s => new Set((s.match(/\d[\d.,'  ]*\d|\d/g) ?? []).flatMap(n => { const x = n.replace(/['  ]/g, '');
  return [x.replace(/,/g, ''), x.replace(/\./g, '').replace(',', '.'), ...x.split(/[.,]/)].map(Number); }));
const leaves = v => v && typeof v === 'object' ? Object.values(v).flatMap(leaves) : [v];
// Every value with a digit in it (a number, a date, a code) must be in the text it was taken from. 0, 1 and the schema's
// own words are free. That a value is in the text does not prove it is the right one, so this never counts as correct.
// shortcut: names without a digit are not checked, because a schema may ask for a label or a summary; check them when a schema can say "quoted"
export function grounded(value, source, free = []) {
  const text = flat(source), nums = numbersIn(source), ok = new Set(free.map(String));
  return leaves(value).every(v => {
    if (typeof v === 'number') return v === 0 || v === 1 || nums.has(Math.abs(v)) || ok.has(String(v));
    if (typeof v !== 'string' || !/\d/.test(v) || ok.has(v) || text.includes(flat(v))) return true;
    const d = /^(\d{4})-(\d\d)-(\d\d)(?:T.*)?$/.exec(v); // a date may be written another way there
    return d ? nums.has(+d[1]) && nums.has(+d[3]) : !Number.isNaN(Number(v)) && nums.has(Number(v));
  });
}

// A summary may use no number, code or name that its source does not have. A capital at the start of a sentence says
// nothing, so a single word there is not taken for a name.
// shortcut: it says nothing about facts put together wrongly ("Ana owes Ben" for "Ben owes Ana")
export function faithful(summary, source) {
  const text = flat(source), nums = numbersIn(source), words = new Set((source.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []));
  const s = summary.normalize('NFKC').replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '').replace(/[*_`]/g, '');
  for (const [t] of s.matchAll(/[\p{L}\p{N}]*\d(?:[\p{L}\p{N}.,:/#-]*[\p{L}\p{N}])?/gu)) {
    const code = /\p{L}/u.test(t) || /[-/:]/.test(t);
    if (code ? !text.includes(flat(t)) && !(t.match(/\d[\d.,]*\d|\d/g) ?? []).every(n => [...numbersIn(n)].some(x => nums.has(x))) : ![Number(t.replace(/,/g, '')), Number(t.replace(/\./g, '').replace(',', '.'))].some(x => nums.has(x))) return false;
  }
  for (const m of s.matchAll(/\p{Lu}[\p{L}\p{M}]+/gu)) {
    if (/[\p{L}\p{N}]$/u.test(s.slice(0, m.index)) || words.has(m[0].toLowerCase())) continue;
    const starts = /(?:^|[.!?:;\n"“(]\s*)$/.test(s.slice(0, m.index)), more = /^\s+\p{Lu}/u.test(s.slice(m.index + m[0].length));
    if (!starts || more) return false;
  }
  return true;
}

// ---------- JSON schema ----------
const typeOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
const typeOk = (v, t) => [].concat(t).some(x => x === 'integer' ? Number.isInteger(v) : x === typeOf(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// -> null, or the first thing that is wrong. Paths come from the schema, never from the answer.
// shortcut: no pattern, format, if/then or remote $ref: those are left unchecked; use a full validator if clients rely on them
export function misfit(v, s, at = '', root = s, depth = 0) {
  if (!s || typeof s !== 'object' || depth > 60) return null;
  const key = at ? `key "${at}"` : 'the answer', next = (x, sub, where = at) => misfit(x, sub, where, root, depth + 1);
  if (typeof s.$ref === 'string' && s.$ref.startsWith('#')) {
    const to = s.$ref.slice(1).split('/').slice(1).reduce((o, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], root);
    const bad = next(v, to); if (bad) return bad;
  }
  if (s.type && !typeOk(v, s.type)) return `${key} is not ${[].concat(s.type).join(' or ')}`;
  if (s.enum && !s.enum.some(e => same(e, v))) return `${key} is not one of the allowed values`;
  if ('const' in s && !same(s.const, v)) return `${key} is not the fixed value`;
  for (const sub of s.allOf ?? []) { const bad = next(v, sub); if (bad) return bad; }
  for (const any of [s.anyOf, s.oneOf]) if (any?.length && any.every(sub => next(v, sub))) return `${key} fits none of its options`;
  if (typeof v === 'number' && (v < s.minimum || v > s.maximum)) return `${key} is out of range`;
  if (typeof v === 'string' && (v.length < s.minLength || v.length > s.maxLength)) return `${key} has the wrong length`;
  if (Array.isArray(v)) {
    if (v.length < s.minItems || v.length > s.maxItems) return `${key} has the wrong number of items`;
    if (s.items) for (const x of v) { const bad = next(x, s.items, at + '[]'); if (bad) return bad; }
  } else if (v && typeof v === 'object') {
    for (const k of s.required ?? []) if (!Object.hasOwn(v, k)) return `missing required key "${at ? at + '.' : ''}${k}"`;
    for (const [k, x] of Object.entries(v)) {
      const sub = s.properties && Object.hasOwn(s.properties, k) ? s.properties[k] : null;
      if (sub) { const bad = next(x, sub, at ? `${at}.${k}` : k); if (bad) return bad; }
      else if (s.additionalProperties === false && !s.patternProperties) return `${key} has a key the schema does not allow`;
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') { const bad = next(x, s.additionalProperties, at ? `${at}.*` : '*'); if (bad) return bad; }
    }
  }
  return null;
}
export const wordsOf = s => !s || typeof s !== 'object' ? [] : [...(s.enum ?? []), ...('const' in s ? [s.const] : []), ...Object.values(s).flatMap(wordsOf)];
