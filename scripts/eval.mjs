#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// The graded set: eval/tasks/*.jsonl, answers a program can check. Every answer is stored in eval/results/, so a run
// stopped by a free limit picks up where it was, and a report needs no key and no network.
//   node scripts/eval.mjs --models auto,gpt-oss-120b [--group maths,legal] [--arms full,selected] [--minutes 30]
//   node scripts/eval.mjs --report [--group knowledge] [--write]     --write puts the results into EVAL.md, which the website shows
//   node scripts/eval.mjs --agent --group repair --models nemotron-3.5-lightning-30b-a3b     needs Claude Code
//   node scripts/eval.mjs --set <folder> --models qwen3.5-4b,my-tuned     your own tasks; the last lines compare each model with the first
//   node scripts/eval.mjs --pairs        the semantic cache's limit, on 200 pairs of questions; no model call
import { readFileSync, appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runTests, codeIn } from '../src/sandbox.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), PUBLIC = join(ROOT, 'eval/results');
let RESULTS = PUBLIC; // main() moves it for tasks or models that are not public, so nothing of theirs gets into git, EVAL.md or Auto's scores
export const CORE = ['maths', 'legal', 'code', 'extraction', 'support', 'documents']; // the 150 that decide the overall rate
// a limit per minute: wait and ask that one call again, so a summary already made is not thrown away
export async function patient(call, tries = 5) {
  for (;;) try { return await call(); } catch (e) { if (e.status !== 429 || !(e.retryAfter <= 120) || !--tries) throw e; await new Promise(r => setTimeout(r, e.retryAfter * 1000 + 500)); }
}
export const lanesOff = (env = process.env) => Object.entries(JSON.parse(readFileSync(join(ROOT, 'models.json'), 'utf8')).providers).filter(([, p]) => p.key_env && env[p.key_env] === '').map(([k]) => k); // an empty key switches a lane off for one run
const lines = f => existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
export const loadTasks = (dir = join(ROOT, 'eval/tasks')) => [...readdirSync(dir).filter(f => f.endsWith('.jsonl')).flatMap(f => lines(join(dir, f))).filter(t => t.check),
  // repair: a folder with a bug and a test each, solved by a coding agent (--agent), not by one call
  ...(existsSync(join(dir, 'repair')) ? readdirSync(join(dir, 'repair')).map(d => { const at = join(dir, 'repair', d);
    return { id: 'repair-' + d, group: 'repair', at, prompt: readdirSync(at).sort().map(f => readFileSync(join(at, f), 'utf8')).join('\0'), check: { kind: 'agent' } }; }) : [])];

// ---------- grading ----------
const answerOf = text => /answer\s*(?:is)?\s*[:：]\s*(.+)$/im.exec(text.replace(/[*_`$\\]/g, '').split('\n').findLast(l => /answer\s*(?:is)?\s*[:：]/i.test(l)) ?? '')?.[1].trim() ?? null;
const number = s => { const m = /[-−–+]?\s?\d[\d,\s]*(?:\.\d+)?/.exec(s.replace(/(?<=\d)[  ](?=\d{3})/g, '')); return m ? Number(m[0].replace(/[−–]/, '-').replace(/[,\s+]/g, '')) : null; };
const plain = s => s.toLowerCase().replace(/[.\s"']+$/g, '').replace(/^["'\s]+/, '');
const same = (a, b) => typeof a === 'number' ? typeof b === 'number' && Math.abs(a - b) < 0.005
  : Array.isArray(a) ? Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]))
  : a && typeof a === 'object' ? !!b && typeof b === 'object' && !Array.isArray(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => same(a[k], b[k]))
  : typeof a === 'string' && typeof b === 'string' ? a.trim() === b.trim() : a === b;
export async function grade(check, raw) {
  // models write narrow spaces, long hyphens and bold inside a number or a phrase
  const text = check.kind === 'code' || check.kind === 'json' ? raw : raw.normalize('NFKC').replace(/[‐‑‒]/g, '-').replace(/\*\*/g, '');
  if (check.kind === 'number') { const a = answerOf(text), v = a == null ? null : number(a); return v != null && Math.abs(v - check.value) <= check.within + 1e-9; }
  if (check.kind === 'numbers') return check.each.every((c, i) => { const v = number(text.match(new RegExp(`Answer ${i + 1}\\s*:(.*)`, 'gi'))?.at(-1).replace(/^.*?:/, '') ?? ''); return v != null && Math.abs(v - c.value) <= c.within + 1e-9; });
  if (check.kind === 'text') { const a = answerOf(text); return a != null && check.any.some(x => check.within ? new RegExp(`\\b${x}\\b`, 'i').test(a) : plain(a) === x || plain(a).startsWith(x + ',') || plain(a).startsWith(x + ' ')); }
  if (check.kind === 'agent') return raw === 'solved';
  if (check.kind === 'facts') return check.all.every(x => new RegExp(x, 'i').test(text));
  if (check.kind === 'code') return (await runTests(codeIn(text), check.tests)).ok;
  if (check.kind === 'json') { try { return same(check.value, JSON.parse(/```(?:json)?\s*\n([\s\S]*?)```/.exec(text)?.[1] ?? text)); } catch { return false; } }
  throw new Error('unknown check ' + check.kind);
}

// ---------- counting ----------
// Wilson's 95% range for k of n
export function range(k, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = k / n, d = 1 + z * z / n, mid = (p + z * z / (2 * n)) / d, half = z / d * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
// The rule for "same quality", written down before any run: both arms on the same tasks, and the lower end of the 95%
// range of the difference (Newcombe, from the two Wilson ranges) above minus 5 points. Else it is "not shown".
export const MARGIN = 0.05;
export function compare(a, b) { // lists of true and false: a is the cheaper arm, b the one it is compared with
  const ka = a.filter(Boolean).length, kb = b.filter(Boolean).length, pa = ka / a.length, pb = kb / b.length;
  const [la, ua] = range(ka, a.length), [lb, ub] = range(kb, b.length), diff = pa - pb;
  const low = diff - Math.hypot(pa - la, ub - pb), high = diff + Math.hypot(ua - pa, pb - lb);
  return { diff, low, high, verdict: !a.length || !b.length || low <= -MARGIN ? 'not shown' : 'same quality' };
}

// ---------- results ----------
const fileOf = (model, arm) => join(RESULTS, `${model.replace(/[^\w.-]/g, '_')}@${arm}.jsonl`);
// the last line of a task wins, and one written for another version of the task does not count
const stamp = t => createHash('sha256').update(JSON.stringify([t.system, t.doc, t.prompt, ...(t.chat ? [t.chat] : [])])).digest('hex').slice(0, 10);
export async function resultsOf(model, arm, tasks) {
  const by = new Map(lines(fileOf(model, arm)).map(r => [r.id, r]));
  // graded again on every read, so a corrected check applies to stored answers
  return new Map(await Promise.all(tasks.filter(t => by.get(t.id)?.task === stamp(t)).map(async t => { const r = by.get(t.id); return [t.id, { ...r, pass: r.error ? null : await grade(t.check, r.answer) }]; })));
}
export const MODELS_SEEN = () => [...new Set(arms().filter(([m]) => m !== 'auto').map(([m]) => m))];
const arms = () => existsSync(RESULTS) ? readdirSync(RESULTS).filter(f => /@\w+\.jsonl$/.test(f) && !f.endsWith('@split.jsonl')).map(f => f.slice(0, -6).split('@')) : [];

// Who answered: the lane (the provider account) and the host (the server it was sent to). Answers from before the lane was
// written down belong to models with one lane only; for Auto it is then unknown.
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'models.json')));
export const hostOf = lane => ({ cloudflare: 'api.cloudflare.com' })[lane] ?? (CONFIG.providers[lane] ? new URL(CONFIG.providers[lane].base_url).host : 'host unknown');
const laneOf = (m, r) => r.lane ?? (l => l?.length === 1 ? l[0] : undefined)(Object.keys(CONFIG.models.find(x => x.id === m)?.lanes ?? {}));
export const hosts = (m, rs) => { const n = {}; for (const r of rs) { const h = hostOf(laneOf(m, r)); n[h] = (n[h] ?? 0) + 1; } return Object.entries(n).sort((a, b) => b[1] - a[1]).map(([h, k]) => `${h} ${k}`).join(', '); };

export function tally(tasks, res) {
  const rows = tasks.map(t => res.get(t.id)), done = rows.filter(Boolean), graded = done.filter(r => r.pass != null), passed = graded.filter(r => r.pass).length;
  const sum = k => done.reduce((n, r) => n + (r[k] ?? 0), 0), usd = sum('usd');
  return { tasks: tasks.length, graded: graded.length, passed, failed: done.length - graded.length, skipped: tasks.length - done.length,
    range: range(passed, graded.length), tokens_in: sum('tin'), tokens_out: sum('tout'), usd, usd_per_pass: passed ? usd / passed : null };
}
const pct = x => (100 * x).toFixed(1) + '%';
// Each model against the first one named, on the tasks both have a graded answer for: did tuning help?
export async function against(models, arm, tasks) {
  const [first, ...rest] = await Promise.all(models.map(async m => [m, await resultsOf(m, arm, tasks)])), out = [];
  for (const [m, res] of rest) {
    const on = tasks.filter(t => res.get(t.id)?.pass != null && first[1].get(t.id)?.pass != null), side = r => on.map(t => r.get(t.id).pass), c = compare(side(res), side(first[1]));
    const said = (name, l) => { const k = l.filter(Boolean).length, [lo, hi] = range(k, l.length); return `${name} ${k} of ${l.length} right, ${pct(k / l.length)} (${pct(lo)} to ${pct(hi)})`; };
    out.push(!on.length ? `${m} against ${first[0]}: no task has a graded answer from both` : `${said(m, side(res))}; ${said(first[0], side(first[1]))}. Difference ${(100 * c.diff).toFixed(1)} points (${(100 * c.low).toFixed(1)} to ${(100 * c.high).toFixed(1)}): ${c.low > 0 ? 'better' : c.high < 0 ? 'worse' : 'no difference shown'}.`);
  }
  return out.join('\n');
}
const HEAD = ['| Group | Model | Arm | Tasks | Graded | Passed | Failed | Skipped | Pass rate (95% range) | Not graded | Tokens in / out | List price | Per passed task |', '|---|---|---|--:|--:|--:|--:|--:|---|--:|--:|--:|--:|'];
const row = (g, m, arm, s) => `| ${g} | ${m} | ${arm} | ${s.tasks} | ${s.graded} | ${s.passed} | ${s.failed} | ${s.skipped} | ${s.graded ? `${pct(s.passed / s.graded)} (${pct(s.range[0])} to ${pct(s.range[1])})` : '-'} | ${pct(1 - s.graded / s.tasks)} | ${s.tokens_in} / ${s.tokens_out} | $${s.usd.toFixed(5)} | ${s.usd_per_pass == null ? '-' : '$' + s.usd_per_pass.toFixed(6)} |`;
export async function report(tasks, only) {
  const out = [...HEAD];
  for (const [m, arm] of arms()) {
    const res = await resultsOf(m, arm, tasks), groups = [...new Set(tasks.map(t => t.group))];
    if (!res.size) continue;
    if (!only) { const core = tasks.filter(t => CORE.includes(t.group)); out.push(row('**all 150**', m, arm, tally(core, res))); }
    for (const g of groups) { const ts = tasks.filter(t => t.group === g), s = tally(ts, res); if (s.skipped < s.tasks) out.push(row(g, m, arm, s)); }
  }
  return out.join('\n');
}

// ---------- EVAL.md: what the website shows, written from the stored answers with --report --write ----------
const REF = 'gpt-oss-120b'; // the largest free model Auto uses, in place of a top model, which nobody has paid to run yet
const TITLE = { knowledge: 'questions about a public document set', documents: 'questions on long public reports' };
export async function evalPage(tasks) {
  const core = tasks.filter(t => CORE.includes(t.group)), of = g => tasks.filter(t => t.group === g), all = new Map();
  for (const [m, arm] of arms()) all.set(`${m}@${arm}`, await resultsOf(m, arm, tasks));
  const both = (a, b, ts) => { const x = all.get(a), y = all.get(b), on = ts.filter(t => x?.get(t.id)?.pass != null && y?.get(t.id)?.pass != null); const [ma, mb] = [a, b].map(k => k.split('@')[0]); return on.length ? { n: on.length, hosts: [hosts(ma, on.map(t => x.get(t.id))), hosts(mb, on.map(t => y.get(t.id)))], other: on.filter(t => hostOf(laneOf(ma, x.get(t.id))) !== hostOf(laneOf(mb, y.get(t.id)))).length, a: tally(on, x), b: tally(on, y), ...compare(on.map(t => x.get(t.id).pass), on.map(t => y.get(t.id).pass)) } : null; };
  const pts = x => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}`, less = (a, b) => b ? `${(100 * (b - a) / b).toFixed(1)}%` : '-', name = m => m === 'auto' ? 'Auto' : m;
  const full = [...all.keys()].filter(k => k.endsWith('@full')).map(k => [k.slice(0, -5), tally(core, all.get(k))]).filter(([, s]) => s.graded);
  const enough = full.filter(([, s]) => s.graded >= 0.9 * core.length).sort(([a, x], [b, y]) => (b === 'auto') - (a === 'auto') || x.usd_per_pass - y.usd_per_pass), rest = full.filter(([, s]) => s.graded < 0.9 * core.length);
  const at = [...all.values()].flatMap(r => [...r.values()].map(x => x.at)).filter(Boolean).sort().at(-1)?.slice(0, 10);
  const passed = [`| Model | Right | Pass rate | 95% range | Cost per right answer |`, '|---|--:|--:|--:|--:|',
    ...enough.map(([m, s]) => `| ${name(m)} | ${s.passed} of ${s.graded} | ${pct(s.passed / s.graded)} | ${pct(s.range[0])} to ${pct(s.range[1])} | $${s.usd_per_pass.toFixed(6)} |`)];
  const versus = enough.filter(([m]) => m !== REF).map(([m]) => [m, both(`${m}@full`, `${REF}@full`, core)]).filter(([, c]) => c);
  const cut = ['knowledge', 'documents'].flatMap(g => [...all.keys()].filter(k => k.endsWith('@selected')).map(k => k.slice(0, -9)).map(m => [g, m, both(`${m}@selected`, `${m}@full`, of(g))])).filter(([, , c]) => c);
  const twice = [...all.keys()].filter(k => k.endsWith('@repeat')).map(k => [k.slice(0, -7), of('backend').map(t => all.get(k).get(t.id)).filter(r => r?.pass != null)]);
  const agents = [...all.keys()].filter(k => k.endsWith('@agent')).map(k => [k.slice(0, -6), tally(of('repair'), all.get(k))]).filter(([, s]) => s.graded);
  const chats = [...all.keys()].filter(k => k.endsWith('@summary')).map(k => k.slice(0, -8)).map(m => [m, both(`${m}@summary`, `${m}@full`, of('chats').filter(t => !all.get(`${m}@summary`).get(t.id)?.note))]).filter(([, c]) => c);
  const whole = m => { const notes = of('chats').map(t => all.get(`${m}@summary`).get(t.id)?.note).filter(Boolean); return notes.length ? ` Left out: ${notes.length} more that went out as the whole chat, with nothing saved (${[...new Set(notes)].join('; ')}).` : ''; };
  const several = [...all.keys()].filter(k => k.endsWith('@full')).map(k => [k.slice(0, -5), tally(of('parts'), all.get(k))]).filter(([, s]) => s.graded);
  const where = c => c.other ? ` Compared across hosts: ${c.other} of ${c.n} pairs were answered by different ones (${c.hosts[0]}; against ${c.hosts[1]}).` : ` Both sides on the same host for every pair (${c.hosts[0]}).`;
  const auto = core.map(t => all.get('auto@full')?.get(t.id)).filter(r => r?.pass != null), fell = auto.filter(r => r.fell).length, moved = auto.filter(r => r.off?.length);
  return `# Graded tasks

Written by \`node scripts/eval.mjs --report --write\` from the stored answers in \`eval/results\`. Do not edit it by hand.

<!-- bench:passed -->

${passed.join('\n')}
<!-- /bench:passed -->

<!-- bench:graded -->

- ${core.length} tasks in ${CORE.length} groups of 25: maths, legal reading, code with tests, extraction, support and long documents. A program checks every answer; no model judges another.
- Last answer stored on ${at}. Costs are the measured tokens at published list prices. The free lanes billed nothing.
- No top model was run on these tasks, so nothing here says how one would do.
- Auto's order of models was chosen from other models' answers to these same tasks, so its result is somewhat flattering.
${rest.length ? `- Not finished, so not in the first table: ${rest.map(([m, s]) => `${name(m)} (${s.graded} of ${core.length} graded)`).join(', ')}.\n` : ''}
**Same quality** is written only when the lower end of the 95% range of the difference stays above minus ${100 * MARGIN} points on the same tasks. Otherwise it is **not shown**, which does not mean worse.

Which server answered: ${full.map(([m]) => `${name(m)}: ${hosts(m, core.map(t => all.get(`${m}@full`).get(t.id)).filter(r => r?.pass != null))}`).join('; ')}. The same model can answer a little differently on another host.
${auto.length ? `\nAuto ran on every free lane it may use. ${fell} of its ${auto.length} answers came after a lane it wanted first was at its limit or silent, so another lane or model answered.${moved.length ? ` ${moved.length} were asked with one or more lanes switched off (${[...new Set(moved.flatMap(r => r.off))].join(', ')}), so Auto chose among the lanes that were left.` : ''}\n` : ''}
${versus.length ? `Each model against ${REF}, the largest model Auto uses on the free lanes, on the tasks both have answered:

| Model | Tasks | Right | ${REF} | Difference in points | 95% range | Pairs on different hosts | Verdict |
|---|--:|--:|--:|--:|--:|--:|---|
${versus.map(([m, c]) => `| ${name(m)} | ${c.n} | ${c.a.passed} | ${c.b.passed} | ${pts(c.diff)} | ${pts(c.low)} to ${pts(c.high)} | ${c.other} | ${c.verdict} |`).join('\n')}

` : ''}Every group, with what was not graded:

${(await report(tasks.filter(t => CORE.includes(t.group)))).split('\n').filter(l => !/\| (selected|repeat|summary|agent) \|/.test(l)).join('\n')}
<!-- /bench:graded -->

<!-- bench:selected -->

${cut.length ? `The same model with the whole text and with only the passages that fit the question. Off unless asked for.

| Kind of work | Model | Tasks | Tokens in, less | Price, less | Right, selected | Right, whole text | 95% range of the difference | Verdict |
|---|---|--:|--:|--:|--:|--:|--:|---|
${cut.map(([g, m, c]) => `| ${TITLE[g]} | ${m} | ${c.n} | ${less(c.a.tokens_in, c.b.tokens_in)} | ${less(c.a.usd, c.b.usd)} | ${c.a.passed} | ${c.b.passed} | ${pts(c.low)} to ${pts(c.high)} | ${c.verdict} |`).join('\n')}` : 'Not run yet.'}
<!-- /bench:selected -->

<!-- bench:other -->

${[...twice.map(([m, rs]) => `- Asked twice: of ${rs.length} short backend tasks sent again to ${m} in the same words, ${rs.filter(r => r.cached).length} second answers came from the cache. Both rounds cost $${rs.reduce((n, r) => n + r.usd, 0).toFixed(6)} instead of $${(2 * rs.reduce((n, r) => n + r.usd, 0)).toFixed(6)}.`),
    ...agents.map(([m, s]) => `- Repairs: real Claude Code on ${m} solved ${s.passed} of ${s.graded} small bugs that have a test, for $${s.usd_per_pass?.toFixed(6) ?? '-'} per solved one and ${Math.round(s.tokens_in / s.graded)} tokens in per bug.${s.skipped ? ` ${s.skipped} not run yet.` : ''}`),
    ...chats.map(([m, c]) => `- Long chats: a fact from the start asked back at the end, ${c.n} chats on ${m}. With a summary of the old messages ${c.a.passed} were right, with the whole chat ${c.b.passed}; ${less(c.a.tokens_in, c.b.tokens_in)} fewer tokens in. For this one question it cost $${c.a.usd.toFixed(5)} against $${c.b.usd.toFixed(5)}, because writing the summary is in the price; the next questions use it again.${where(c)}${whole(m)}`),
    ...several.map(([m, s]) => `- Three separate questions in one message, one normal call on ${name(m)}: all three right in ${s.passed} of ${s.graded}, $${s.usd_per_pass?.toFixed(6) ?? '-'} per message with all three right.`)].join('\n') || 'Not run yet.'}
<!-- /bench:other -->
`;
}

// ---------- running ----------
const docs = {};
async function docText(name) {
  if (docs[name]) return docs[name];
  const { url, sha256 } = JSON.parse(readFileSync(join(ROOT, 'eval/docs.json')))[name], file = join(ROOT, 'eval/docs', name + '.txt');
  if (!existsSync(file)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url} answered ${r.status}`);
    mkdirSync(join(ROOT, 'eval/docs'), { recursive: true });
    writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  const raw = readFileSync(file);
  if (createHash('sha256').update(raw).digest('hex') !== sha256) throw new Error(`${file} is not the text the questions were written for`);
  return docs[name] = raw.toString('utf8').replace(/<[^>]+>/g, '');
}
export async function messagesOf(t, arm, compress) {
  const ms = [...(t.system ? [{ role: 'system', content: t.system }] : []),
    ...(t.chat ?? []), ...(t.doc ? [{ role: 'user', content: await docText(t.doc) }, { role: 'assistant', content: 'I have the document. What is the question?' }] : []), { role: 'user', content: t.prompt }];
  return arm === 'selected' ? compress({ messages: ms, task: t.prompt }).messages : ms; // the arm "summary" is made in one(), because it needs a model
}
// ---------- pairs: how often the semantic cache would give the wrong answer, by limit ----------
export async function pairsTable(file = join(ROOT, 'eval/tasks/pairs.jsonl')) {
  const { hashEmbed, numbers } = await import('../src/semcache.js'), { embedder } = await import('../src/embed.js');
  const pairs = lines(file), dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0), local = embedder(), out = [];
  const same = pairs.filter(p => p.same).length, other = pairs.length - same;
  for (const [name, vec] of [['hash512', hashEmbed], ...(local.name === 'hash512' ? [] : [[local.name, local.vec]])]) {
    const s = pairs.map(p => ({ same: p.same, score: numbers(p.a) === numbers(p.b) ? dot(vec(p.a), vec(p.b)) : -1 }));
    out.push(`${name}: ${same} pairs that mean the same, ${other} that do not`, '| Limit | Wrong hits | Missed hits |', '|--:|--:|--:|');
    for (let l = 80; l <= 99; l += l < 95 ? 1 : 2) out.push(`| 0.${l} | ${s.filter(x => !x.same && x.score >= l / 100).length} of ${other} | ${s.filter(x => x.same && x.score < l / 100).length} of ${same} |`);
    out.push('');
  }
  return out.join('\n');
}

// lane and host of the final answer, and how many calls each model and lane took in all
const servedBy = (atts, lane) => ({ lane, host: lane && hostOf(lane), by: atts.reduce((n, a) => { const k = `${a.model} ${a.lane ?? '?'}`; n[k] = (n[k] ?? 0) + 1; return n; }, {}) });

// ---------- agent: real Claude Code, with three tools, repairs each folder through a gateway of its own ----------
async function agent(name, tasks, until) {
  const { SLUG, MODEL_PREFIX } = await import('../src/brand.js'), { startGateway } = await import('../test/spawn.js'), { DatabaseSync } = await import('node:sqlite'), { sessionId } = await import('../src/ledger.js');
  const dir = mkdtempSync(join(tmpdir(), 'eval-agent-')), have = await resultsOf(name, 'agent', tasks), todo = tasks.filter(t => !have.has(t.id));
  const run = (cmd, args, o) => new Promise(r => execFile(cmd, args, { timeout: 900_000, maxBuffer: 1e7, ...o }, (e, out) => r({ ok: !e, out })).stdin.end());
  const env = { ...process.env, KIF_DB: join(dir, 'l.db'), KIF_ADMIN_KEY: 'eval', KIF_KEYLESS: '0', KIF_RPM: '600' };
  delete env.PORT;
  const gw = await startGateway({ env: { ...env, PORT: '0' }, log: join(dir, 'log') });
  try {
    const { key } = await (await fetch(gw.url + '/api/keys', { method: 'POST', headers: { 'x-admin-key': 'eval', 'content-type': 'application/json' }, body: '{"team":"eval"}' })).json();
    const db = new DatabaseSync(env.KIF_DB);
    await Promise.all([1, 2].map(async () => { for (let t; Date.now() < until && (t = todo.shift());) {
      const work = join(dir, t.id), home = join(dir, 'home-' + t.id), t0 = Date.now(), model = MODEL_PREFIX + name;
      cpSync(t.at, work, { recursive: true }); mkdirSync(home);
      const session = randomUUID(); // given, so a run that is cut off can still be priced
      await run('claude', ['--session-id', session, '-p', "Running 'node test.mjs' fails. Fix the code, not the test, then run the test again until it prints PASS.", '--tools', 'Bash,Read,Edit',
        '--allowedTools', 'Bash(node test.mjs)', 'Edit', 'Read', '--permission-mode', 'acceptEdits', '--output-format', 'json'],
        { cwd: work, env: { PATH: process.env.PATH, HOME: home, USER: process.env.USER, TERM: 'xterm', ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } });

      cpSync(join(t.at, 'test.mjs'), join(work, 'test.mjs')); // its own test, whatever the agent did to it
      const ok = /^PASS$/m.test((await run(process.execPath, ['--permission', '--allow-fs-read=' + realpathSync(work), 'test.mjs'], { cwd: realpathSync(work), env: {}, timeout: 20_000 })).out);
      const sid = sessionId({}, { session, keyId: createHash('sha256').update(key).digest('hex').slice(0, 8) }), used = db.prepare('select attempts from requests where session_id=?').all(sid).flatMap(x => JSON.parse(x.attempts));
      const u = db.prepare('select count(*) n, sum(tokens_in) tin, sum(tokens_out) tout, sum(actual_usd) usd from requests where session_id=?').get(sid);
      const r = { id: t.id, task: stamp(t), at: new Date().toISOString().slice(0, 19) + 'Z', ms: Date.now() - t0, ...(u.n ? { answer: ok ? 'solved' : 'not solved' } : { error: 'the agent did not run' }), ...servedBy(used, used.at(-1)?.lane), calls: u.n, tin: u.tin ?? 0, tout: u.tout ?? 0, usd: u.usd ?? 0 };
      appendFileSync(fileOf(name, 'agent'), JSON.stringify(r) + '\n');
      console.error(`${name}@agent ${t.id}: ${r.answer ?? r.error}, ${u.n} calls, ${Math.round(r.ms / 1000)} s`);
    } }));
    db.close();
  } finally { await gw.stop('SIGTERM'); rmSync(dir, { recursive: true, force: true }); }
}

const MAX_TOKENS = 4000;

async function main() {
  const { values: o } = parseArgs({ options: { set: { type: 'string' }, models: { type: 'string', default: '' }, group: { type: 'string' }, arms: { type: 'string', default: 'full' },
    minutes: { type: 'string', default: '600' }, parallel: { type: 'string', default: '2' }, report: { type: 'boolean' }, write: { type: 'boolean' }, pairs: { type: 'boolean' }, agent: { type: 'boolean' } } });
  if (o.pairs) return console.log(await pairsTable());
  const names = o.models.split(',').map(s => s.trim().replace(/^\w+\//, '')).filter(Boolean), teamOf = name => CONFIG.models.find(m => m.id === name)?.teams?.[0];
  if (o.set) RESULTS = join(process.cwd(), o.set, 'results'); else if (names.some(teamOf)) RESULTS = join(ROOT, 'data/eval-results');
  const versus = async tasks => names.length > 1 && !o.agent ? '\n' + await against(names, o.arms.split(',')[0], tasks) : '';
  const all = loadTasks(o.set && join(process.cwd(), o.set)).filter(t => !o.group || o.group.split(',').includes(t.group));
  const tasks = o.models ? all.filter(t => (t.group === 'repair') === !!o.agent) : all;
  if (o.write && RESULTS === PUBLIC) writeFileSync(join(ROOT, 'EVAL.md'), await evalPage(loadTasks()));
  if (o.report || !o.models) return console.log(await report(tasks, o.group) + await versus(tasks));

  try { process.loadEnvFile(join(ROOT, '.env')); } catch {}
  Object.assign(process.env, { KIF_DB: ':memory:', KIF_JUDGE_RATE: '0', KIF_EMBED_URL: 'off', KIF_KEYLESS: '0' });
  const { available, callModel, probeOllama } = await import('../src/upstream.js'), { cost } = await import('../src/ledger.js');
  const { handleChat, forSize } = await import('../src/pipeline.js'), { countBody } = await import('../src/tokens.js'), { compressMessages, summarise } = await import('../src/compress.js');
  mkdirSync(RESULTS, { recursive: true });
  // only for a model that runs nowhere else, so a run on the free lanes never answers some tasks from this machine
  if (names.some(n => Object.keys(CONFIG.models.find(m => m.id === n)?.lanes ?? {}).join() === 'ollama')) await probeOllama();
  const until = Date.now() + Number(o.minutes) * 60_000, left = [];
  if (o.agent) {
    for (const name of o.models.split(',')) await agent(name.trim().replace(/^\w+\//, ''), tasks, until);
    writeFileSync(join(ROOT, 'EVAL.md'), await evalPage(loadTasks()));
    return console.log(await report(tasks, 'repair'));
  }

  await Promise.all(o.models.split(',').map(s => s.trim().replace(/^\w+\//, '')).flatMap(name => o.arms.split(',').map(async arm => {
    const have = await resultsOf(name, arm, tasks), todo = tasks.filter(t => !have.has(t.id) || (name === 'auto' && !have.get(t.id).lane)), n = todo.length;
    const model = available(undefined, undefined, {}, teamOf(name)).find(m => m.id === name);
    const gateway = name === 'auto';
    const off = lanesOff();
    const live = body => { const m = forSize([model], countBody(body), body).models[0]; if (!m) throw Object.assign(new Error('too long for the lanes that are live'), { status: 429, retryAfter: 3600 }); return m; }; // a lane with a limit per minute cannot take every prompt
    if (!gateway && !model) return left.push(`${name}: not live here, ${n} tasks left`);
    let stop = null;
    // one task; true when it is done, false when it must be asked again
    const one = async t => {
      let messages = await messagesOf(t, arm, compressMessages), extra = 0, why, limit, made;
      if (arm === 'summary') {
        const r = await summarise({ messages, over: 4000, ask: async ms => { const b = { messages: ms, max_tokens: 2000, temperature: 0, reasoning_effort: 'low' }, x = await patient(() => callModel(live(b), b)).catch(e => { limit = e; throw e; }); made = x.lane?.lane; extra += cost(model.price, x.usage?.prompt_tokens ?? 0, x.usage?.completion_tokens ?? 0); return x.choices?.[0]?.message?.content; } });
        if (limit) throw limit; // a lane at its limit says nothing about the summary: ask again later
        messages = r.messages; why = r.why;
      }
      const body = { messages, max_tokens: MAX_TOKENS, temperature: 0, ...(t.json && { response_format: { type: 'json_object' } }) };
      const t0 = Date.now(), base = { id: t.id, task: stamp(t), at: new Date().toISOString().slice(0, 19) + 'Z' }, atts = [];
      const ctx = { team: 'eval', keyId: 'eval', rand: () => 1, collect: r => atts.push(...JSON.parse(r.attempts)) };
      const save = r => { appendFileSync(fileOf(name, arm), JSON.stringify({ ...base, ms: Date.now() - t0, ...r }) + '\n'); return true; };
      if (arm === 'repeat') { // the same words twice, on a key that allows the cache: the second answer should cost nothing
        const ask = async () => { const r = await handleChat({ model: 'kif/' + name, ...body }, { ...ctx, dataVersion: 'eval' }); if (r.status !== 200) throw Object.assign(new Error(r.body.error.message), { status: r.status === 504 ? undefined : r.status, retryAfter: r.headers?.['retry-after'] }); return r; };
        const a = await ask(), b = await ask(), u = a.body.usage;
        return save({ answer: b.body.choices[0].message.content ?? '', ...servedBy(atts, a.kif.served_by.lane), cached: !!b.kif.cache.hit, tin: u.prompt_tokens, tout: u.completion_tokens, usd: +(a.kif.cost_usd + b.kif.cost_usd).toFixed(8) });
      }
      if (gateway) {
        const limits = r => (r.kif?.failures ?? r.body.error?.failures ?? []).filter(f => !['gate_failed', 'too_long', 'client_error'].includes(f.reason));
        const later = r => Object.assign(new Error(limits(r).map(f => `${f.model} ${f.reason} ${f.status ?? ''}`.trim()).join(', ') || r.body.error?.message), { status: 429, retryAfter: r.headers?.['retry-after'] });
        const r = await handleChat({ model: 'kif/' + name, ...body }, ctx);
        // Auto may answer on any lane it can route to; an answer another lane gave because the first was at its limit is marked
        if (r.status !== 200 && (limits(r).length || r.status === 429 || r.status >= 500)) throw later(r);
        if (r.status !== 200) return save({ error: r.body.error.code });
        const u = r.body.usage;
        return save({ answer: r.body.choices[0].message.content ?? '', served: r.body.model, ...servedBy(atts, r.kif.served_by.lane), ...(limits(r).length && { fell: limits(r).map(f => `${f.model} ${f.status ?? f.reason}`) }), rule: r.kif.rule, gate: r.kif.gate, tin: u.prompt_tokens, tout: u.completion_tokens, // the price of a split is all its calls, so its tokens are too
          ...(off.length && { off }), usd: r.kif.cost_usd });
      }
      const r = await patient(() => callModel(live(body), body)), u = r.usage ?? {};
      return save({ answer: r.choices?.[0]?.message?.content ?? '', cut: r.choices?.[0]?.finish_reason === 'length' || undefined, lane: r.lane?.lane, host: hostOf(r.lane?.lane), ...(made && { summary_by: made }), tin: u.prompt_tokens, tout: u.completion_tokens, usd: +(extra + cost(model.price, u.prompt_tokens ?? 0, u.completion_tokens ?? 0)).toFixed(8), ...(why && { note: why }) });
    };
    let done = 0;
    const tries = new Map();
    await Promise.all(Array.from({ length: Number(o.parallel) }, async () => {
      while (todo.length && !stop) {
        if (Date.now() > until) { stop = 'the time given with --minutes is over'; break; }
        const t = todo.shift();
        try { await one(t); if (++done % 10 === 0) console.error(`${name}@${arm} ${done} of ${n}`); }
        catch (e) {
          todo.push(t);
          const k = (tries.get(t.id) ?? 0) + 1, wait = Number(e.retryAfter) || 15;
          tries.set(t.id, k);
          if (e.status && e.status < 500 && e.status !== 429 && e.status !== 404) { todo.pop(); appendFileSync(fileOf(name, arm), JSON.stringify({ id: t.id, task: stamp(t), error: e.message }) + '\n'); continue; }
          if (wait > 120 || k > 4) stop = `${e.message}${e.retryAfter ? `, free again in ${Math.ceil(wait / 60)} min` : ''}`;
          else await new Promise(r => setTimeout(r, wait * 1000));
        }
      }
    }));
    left.push(`${name}@${arm}: ${done} answered now, ${n - done} left${stop ? `. Stopped: ${stop}` : ''}`);
  })));
  if (RESULTS === PUBLIC) writeFileSync(join(ROOT, 'EVAL.md'), await evalPage(loadTasks()));
  console.log(await report(tasks, o.group) + await versus(tasks));
  console.log('\n' + left.join('\n'));
}
if (import.meta.main) await main();
