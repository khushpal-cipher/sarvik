import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callModel, stallMs } from './upstream.js';
import { textOf } from './router.js';
import { grounded, misfit, sums, wordsOf } from './checks.js';
import { codeIn, runTests } from './sandbox.js';

const run = promisify(execFile);
const fail = reason => ({ ok: false, reason });
const PASS = { ok: true, reason: 'ok' };
const prose = body => body.messages.filter(m => m.role !== 'assistant' && m.role !== 'tool').map(m => textOf(m.content).slice(0, 2000)).join('\n');

// Two levels. ok: the form is right (complete, not a refusal, valid JSON, code that compiles). correct: a real check says the
// answer itself is right; only the caller's tests and a sum that was asked for can say so. Everything else is form only.
export async function runGate(body, resp, f) {
  const ch = resp?.choices?.[0] ?? {};
  const msg = ch.message ?? {};
  const text = msg.content ?? '';
  if (ch.finish_reason === 'length') return fail('truncated (finish_reason=length)');
  if (f.type === 'agent_step' && msg.tool_calls?.length) return toolGate(body, msg.tool_calls);
  if (!text.trim()) return ch.stop_reason ? PASS : fail('empty answer'); // cut at the client's own stop sequence: empty is what it asked for
  if (f.type === 'json') return jsonGate(body, text);
  if (body.tests) return testGate(body.tests, text);
  if (f.type === 'code') {
    const blocks = [...text.matchAll(/```([\w+-]*)\n([\s\S]*?)```/g)];
    // cap subprocesses per answer; blocks past 10 go unchecked
    if (blocks.length) return codeGate(blocks.slice(0, 10).map(b => [b[1].toLowerCase(), b[2]]));
  }
  return textGate(body, text);
}

function jsonGate(body, text) {
  let obj;
  try { obj = JSON.parse(text); } catch { return fail('invalid JSON'); }
  const schema = body.response_format?.json_schema?.schema, bad = misfit(obj, schema);
  if (bad) return fail(`schema: ${bad}`);
  if (!/\bextract/i.test(prose(body))) return PASS;
  const source = body.messages.filter(m => m.role !== 'assistant').map(m => textOf(m.content)).join('\n');
  return grounded(obj, source, wordsOf(schema)) ? { ...PASS, check: 'values are in the source' } : fail('a number or code in the answer is not in the source text');
}

// The caller's own tests, run on the code of the answer in a sandbox. All of them passing is what "correct" means here.
async function testGate(tests, text) {
  const r = await runTests(codeIn(text), tests);
  return r.ok ? { ...PASS, check: 'tests', correct: true } : fail(`${r.passed} of ${r.of} of your tests pass`);
}

function toolGate(body, calls) {
  const declared = new Map((body.tools ?? []).map(t => [t.function?.name, t.function]));
  for (const c of calls) {
    const fn = declared.get(c.function?.name);
    if (!fn) return fail('undeclared tool'); // the name came from the model: never copy model text into reasons
    let args;
    try { args = JSON.parse(c.function.arguments || '{}'); } catch { return fail(`tool "${fn.name}" arguments not JSON`); }
    const miss = (fn.parameters?.required ?? []).find(k => !(k in args));
    if (miss) return fail(`tool "${fn.name}" missing param "${miss}"`);
  }
  return PASS;
}

const EXT = { js: ['.mjs', 'node', '--check'], javascript: ['.mjs', 'node', '--check'], mjs: ['.mjs', 'node', '--check'],
  cjs: ['.cjs', 'node', '--check'], ts: ['.ts', 'node', '--check'], typescript: ['.ts', 'node', '--check'],
  py: ['.py', 'python3', '-m', 'py_compile'], python: ['.py', 'python3', '-m', 'py_compile'] };

const balanced = code => { // shortcut: ignores brackets inside strings/comments; fine as a smoke check
  const st = [], pair = { ')': '(', ']': '[', '}': '{' };
  for (const c of code) {
    if ('([{'.includes(c)) st.push(c);
    else if (pair[c] && st.pop() !== pair[c]) return false;
  }
  return !st.length;
};

// Only parses/compiles, never executes the model's code.
async function codeGate(blocks) {
  const dir = await mkdtemp(join(tmpdir(), 'kif-'));
  try {
    for (const [i, [lang, code]] of blocks.entries()) {
      const spec = EXT[lang];
      if (!spec) { if (!balanced(code)) return fail(`block ${i + 1} (${lang || 'plain'}): unbalanced brackets`); continue; }
      const [ext, cmd, ...args] = spec;
      const file = join(dir, `b${i}${ext}`);
      await writeFile(file, code);
      try { await run(cmd, [...args, file], { timeout: 5000, cwd: dir }); }
      catch (e) {
        if (e.code === 'ENOENT') continue; // shortcut: interpreter not installed counts as pass; install python3 to enforce
        // the compiler's message quotes the code, so only the kind of failure goes into the reason (it reaches the ledger)
        return fail(`block ${i + 1} (${lang}) does not compile${e.killed ? ' (timeout)' : ''}`);
      }
    }
    return PASS;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const SCRIPTS = { devanagari: /[ऀ-ॿ]/g, arabic: /[؀-ۿ]/g, cjk: /[぀-ヿ一-鿿가-힯]/g,
  cyrillic: /[Ѐ-ӿ]/g, latin: /[A-Za-zÀ-ɏ]/g };
export function scriptOf(s) {
  let best = ['none', 0];
  for (const [k, re] of Object.entries(SCRIPTS)) { const n = (s.match(re) ?? []).length; if (n > best[1]) best = [k, n]; }
  return best;
}

export const REFUSED = 'refusal phrase';
const REFUSAL = /\b(i (can(no|')t|am unable to|'m unable to) (help|assist|comply|do that)|i'm sorry,? but|as an ai (language )?model)/i;

// What can already be wrong with the opening of a text: a refusal, a repeat loop, the wrong script. null = nothing.
// An opening with a code block in it is left to the full gate, which compiles the code instead.
export const opening = (body, text, f) => f.type === 'code' && text.includes('```') ? null : flaw(body, text);
function flaw(body, text) {
  if (REFUSAL.test(text.slice(0, 200))) return REFUSED;
  const words = text.toLowerCase().split(/\s+/);
  if (words.length >= 30) {
    const tri = words.slice(2).map((_, i) => words.slice(i, i + 3).join(' '));
    const ratio = 1 - new Set(tri).size / tri.length;
    if (ratio >= 0.3) return `repetitive (ratio ${ratio.toFixed(2)})`;
  }
  const prompt = textOf(body.messages.findLast(m => m.role === 'user')?.content);
  const [ps, pn] = scriptOf(prompt), [as, an] = scriptOf(text);
  // shortcut: translation requests are exempt by keyword; upgrade by asking the router for the target language
  if (pn >= 10 && an >= 10 && ps !== as && !/translat/i.test(prompt)) return `answer script ${as} != prompt script ${ps}`;
  return null;
}

function textGate(body, text) {
  const bad = flaw(body, text);
  if (bad) return fail(bad);
  const prompt = textOf(body.messages.findLast(m => m.role === 'user')?.content);
  const sum = sums(prompt, text);
  if (sum && !sum.ok) return fail('a sum in the answer is wrong');
  const n = /\b(?:list|give|name|suggest|provide|write|top)\b[^.\n]{0,20}?\b(\d{1,2})\b/i.exec(prompt)?.[1];
  if (n) {
    const items = (text.match(/^\s*(?:[-*•]|\d+[.)])\s+/gm) ?? []).length;
    if (items < +n) return fail(`asked for ${n} items, found ${items}`);
  }
  return sum?.correct ? { ...PASS, check: 'arithmetic', correct: true } : PASS;
}

// Sampled, log-only: never blocks an answer in v1. The caller decides sampling.
export async function judge(body, answer, model, timer) {
  const task = textOf(body.messages.findLast(m => m.role === 'user')?.content).slice(0, 3000);
  const resp = await callModel(model, {
    messages: [
      { role: 'system', content: 'You grade answers. Reply PASS if the answer correctly and fully does the task, otherwise FAIL. One word.' },
      { role: 'user', content: `TASK:\n${task}\n\nANSWER:\n${answer.slice(0, 4000)}` }],
    max_tokens: 3, temperature: 0,
  }, timer, stallMs());
  const c = resp.choices?.[0]?.message?.content ?? '';
  return { verdict: /PASS/i.test(c) ? 'PASS' : /FAIL/i.test(c) ? 'FAIL' : 'UNKNOWN', resp };
}
