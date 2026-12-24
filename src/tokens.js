// Token counts before a call: count_tokens, the size check, the router and compression all use these.
// gpt-tokenizer's o200k table is the one gpt-oss uses. It is optional: without npm install, characters / 4.
import { db } from './db.js';

const lib = await import('gpt-tokenizer/encoding/o200k_base').catch(() => null);
const PLAIN = { disallowedSpecial: new Set() }; // "<|start|>" typed by a user is text, not an error
export const exact = !!lib;
const MAX = 200_000, SLICES = 10;
// Counting blocks the process (up to a second per million odd characters), so a long text is sampled.
// shortcut: past 200,000 characters ten even slices are counted and scaled; count it all in a worker if that is ever too rough
export function countText(s) {
  if (!s) return 0;
  if (!lib) return Math.ceil(s.length / 4);
  if (s.length <= MAX) return lib.countTokens(s, PLAIN);
  const size = MAX / SLICES, step = (s.length - size) / (SLICES - 1);
  let n = 0;
  for (let k = 0; k < SLICES; k++) n += lib.countTokens(s.slice(Math.round(k * step), Math.round(k * step) + size), PLAIN);
  return Math.ceil(n * s.length / MAX);
}

// gpt-oss does not read a tool's JSON schema: the provider rewrites it as a TypeScript type (OpenAI's "harmony" format),
// which is shorter. Written the same way here, or a request with many tools would be counted far too high.
const note = (d, pad) => d ? String(d).split('\n').map(l => `${pad}// ${l}\n`).join('') : '';
function type(s, pad) {
  if (!s || typeof s !== 'object') return 'any';
  const any = s.anyOf ?? s.oneOf;
  if (any) return any.map(x => type(x, pad)).join(' | ');
  if (s.enum) return s.enum.map(v => JSON.stringify(v)).join(' | ');
  if (Array.isArray(s.type)) return s.type.map(t => type({ ...s, type: t }, pad)).join(' | ');
  if (s.type === 'array') return type(s.items, pad) + '[]';
  if (s.type === 'integer') return 'number';
  if (s.type === 'object' || s.properties) return `{\n${fields(s, pad)}${pad}}`;
  return s.type ?? 'any';
}
const fields = (s, pad) => Object.entries(s.properties ?? {}).map(([k, v]) =>
  `${note(v?.description, pad)}${pad}${k}${s.required?.includes(k) ? '' : '?'}: ${type(v, pad)},${v?.default === undefined ? '' : ` // default: ${v.default}`}\n`).join('');
const tool = t => { const f = t?.function ?? {}; return `${note(f.description, '')}type ${f.name} = ${Object.keys(f.parameters?.properties ?? {}).length ? `(_: ${type(f.parameters, '')})` : '()'} => any;\n\n`; };

const text = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p?.text ?? '').join('\n') : '';
const BASE = 67; // the system lines the provider adds: name, dates, reasoning level, channels

// The prompt tokens of an OpenAI-shaped body, images not included. All its text is counted in one go, so the sampling
// above bounds the whole request.
export function countBody({ messages = [], tools, response_format: rf }) {
  let n = BASE, sys = '';
  const all = [];
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'developer') { sys += text(m.content) + '\n\n'; continue; }
    n += 3; // and one for the line break that joins it
    all.push(text(m.content));
    for (const t of m.tool_calls ?? []) { n += 8; all.push(t?.function?.name ?? '', t?.function?.arguments ?? ''); }
    if (m.role === 'tool') n += 8;
  }
  if (sys) { n += 5; all.push(sys); }
  if (tools?.length) { n += 29 + 2 * tools.length; all.push(tools.map(tool).join('')); }
  if (rf?.json_schema?.schema) { n += 19; all.push(JSON.stringify(rf.json_schema.schema)); }
  return n + countText(all.join('\n'));
}

// What a model's provider really counted against what was counted here, over its last 50 requests that made one call.
// Other models split text their own way, so their count is corrected by what the ledger has seen. 1 until there are 5 rows.
export function factor(model) {
  if (exact && model.startsWith('gpt-oss')) return 1;
  const r = db.prepare(`select count(*) n, sum(tokens_in) real, sum(tokens_est) est from
    (select tokens_in, tokens_est from requests where served_model=? and tokens_est > 0 and tokens_in > 0 order by id desc limit 50)`).get(model);
  return r.n >= 5 ? Math.min(2, Math.max(0.5, r.real / r.est)) : 1;
}
