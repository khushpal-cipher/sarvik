#!/usr/bin/env node
// Compares models.json with what each provider's own list says today: gone, new, changed price, changed limits.
// It changes nothing. npm run models:check [-- --file other.json]
// Exit 0: everything that could be compared matches. 1: something differs. 2: a list could not be read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const per1M = x => +(Number(x) * 1e6).toFixed(6), prop = (m, id) => m.properties?.find(p => p.property_id === id)?.value;
// each list as { id: { in, out, context, max_output } }, prices in USD per 1M; undefined = the list does not say
const READ = {
  groq: j => j.data.map(m => [m.id, { ...(m.pricing && { in: per1M(m.pricing.prompt), out: per1M(m.pricing.completion) }), context: m.context_window, max_output: m.max_completion_tokens }]),
  openrouter: j => j.data.map(m => [m.id, { in: per1M(m.pricing.prompt), out: per1M(m.pricing.completion), context: m.context_length, max_output: m.top_provider?.max_completion_tokens ?? undefined,
    long: m.pricing.overrides?.map(o => ({ over: o.min_prompt_tokens, in: per1M(o.prompt), out: per1M(o.completion) }))[0] }]),
  cloudflare: j => j.result.filter(m => m.task?.name === 'Text Generation').map(m => {
    const p = u => prop(m, 'price')?.find(x => x.unit === `per M ${u} tokens`)?.price;
    return [m.name, { in: p('input'), out: p('output'), context: Number(prop(m, 'context_window')) || undefined }];
  }),
  gemini: j => j.models.map(m => [m.name.replace('models/', ''), { context: m.inputTokenLimit, max_output: m.outputTokenLimit }]),
  nvidia: j => j.data.map(m => [m.id, { context: m.context_window }]),
  pollinations: j => j.map(m => [m.name, {}]),
};
export const readList = (name, json) => Object.fromEntries(READ[name](json));

// -> { bad: [lines], fresh: [lines], unpriced: [ids] }
export function compare(cfg, lists) {
  const bad = [], fresh = [], unpriced = [];
  const price = (id, want, got, where) => { for (const k of ['in', 'out']) if (got[k] !== undefined && got[k] !== want[k]) bad.push(`price: ${id}, ${k} is $${want[k]} here and $${got[k]} on ${where}`); };
  for (const m of cfg.models) {
    for (const [p, up] of Object.entries(m.upstream)) {
      const got = lists[p]?.[up];
      if (!lists[p]) continue;
      if (!got) { bad.push(`gone: ${m.id}, ${p} does not list ${up}`); continue; }
      // a limit of ours below theirs is our own ceiling, so only one above it is wrong
      for (const k of ['context', 'max_output']) if (got[k] && m.lanes[p][k] > got[k]) bad.push(`limit: ${m.id} on ${p}, ${k} is ${m.lanes[p][k]} here and ${got[k]} there`);
    }
    const [p, up] = m.price_from ?? [], got = lists[p]?.[up];
    if (!m.price_from) unpriced.push(m.id);
    else if (got) price(m.id, m.price, got, p);
    else if (lists[p]) bad.push(`gone: ${m.id}, ${p} does not list ${up}, the model its price is taken from`);
  }
  for (const [id, b] of Object.entries(lists.openrouter ? cfg.baselines : {})) {
    const got = lists.openrouter['anthropic/' + id.replace(/-(\d+)-(\d+)$/, '-$1.$2')];
    if (!got) { bad.push(`gone: baseline ${id}, openrouter does not list it`); continue; }
    price('baseline ' + id, b, got, 'openrouter');
    const { over, in: tin, out } = b.long ?? {}, here = JSON.stringify(b.long ? { over, in: tin, out } : null), there = JSON.stringify(got.long ?? null);
    if (here !== there) bad.push(`price: baseline ${id}, the price for long prompts is ${here} here and ${there} on openrouter`);
  }
  const known = new Set(cfg.models.flatMap(m => [...Object.values(m.upstream), m.price_from?.[1]]));
  for (const [p, list] of Object.entries(lists)) {
    const ids = Object.keys(list).filter(id => !known.has(id) && (p !== 'openrouter' || id.endsWith(':free'))); // OpenRouter lists hundreds: only the free ones
    if (ids.length) fresh.push(`${p}: ${ids.length} not in models.json: ${ids.join(', ')}`);
  }
  return { bad, fresh, unpriced };
}

async function main() {
  const root = fileURLToPath(new URL('..', import.meta.url)), { values } = parseArgs({ options: { file: { type: 'string', default: join(root, 'models.json') } } });
  const cfg = JSON.parse(readFileSync(values.file)), e = process.env, bearer = k => ({ authorization: 'Bearer ' + k });
  const where = {
    groq: e.GROQ_API_KEY && ['https://api.groq.com/openai/v1/models', bearer(e.GROQ_API_KEY)],
    openrouter: ['https://openrouter.ai/api/v1/models'],
    cloudflare: e.CLOUDFLARE_API_TOKEN && e.CLOUDFLARE_AI_BASE_URL && [e.CLOUDFLARE_AI_BASE_URL.replace(/\/v1\/?$/, '') + '/models/search?per_page=500', bearer(e.CLOUDFLARE_API_TOKEN)],
    gemini: e.GEMINI_API_KEY && ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=500', { 'x-goog-api-key': e.GEMINI_API_KEY }],
    nvidia: e.NVIDIA_API_KEY && ['https://integrate.api.nvidia.com/v1/models', bearer(e.NVIDIA_API_KEY)],
    pollinations: ['https://text.pollinations.ai/models'],
  };
  const lists = {};
  let unread = 0;
  await Promise.all(Object.entries(where).map(async ([name, w]) => {
    if (!w) return console.log(`not compared: ${name}, its key is not set`);
    try {
      const r = await fetch(w[0], { headers: w[1], signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      lists[name] = readList(name, await r.json());
    } catch (err) { unread++; console.log(`not compared: ${name}, its list could not be read (${err.message})`); }
  }));
  const { bad, fresh, unpriced } = compare(cfg, lists);
  if (unpriced.length) console.log(`no price to compare: ${unpriced.join(', ')}`);
  if (fresh.length) console.log('new\n  ' + fresh.join('\n  '));
  console.log(bad.length ? `\n${bad.length} ${bad.length === 1 ? 'difference' : 'differences'}\n  ${bad.join('\n  ')}` : `\nNo difference in ids, prices or limits (${Object.keys(lists).join(', ')}).`);
  process.exitCode = bad.length ? 1 : unread ? 2 : 0;
}
if (import.meta.main) await main();
