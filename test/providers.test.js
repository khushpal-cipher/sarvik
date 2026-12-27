// Provider order: a configured key, then a running local Ollama, then the keyless tier as the last resort.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { available, probeOllama, callModel, streamModel, cap, config } from '../src/upstream.js';
import { ladder, decide } from '../src/taskpolicy.js';

const pulled = new Set(['gpt-oss:20b']);
// what the router does with available(): a stable sort by tier, then the first model of the lowest tier
const first = models => [...models].sort((a, b) => a.tier - b.tier)[0];
const lanes = (models, id) => models.find(m => m.id === id)?.providers.map(p => p.name);

test('all three available: the configured key first, Ollama second, keyless last', () => {
  const m = available({ GROQ_API_KEY: 'k' }, pulled);
  assert.equal(first(m).id, 'gpt-oss-20b');
  assert.deepEqual(lanes(m, 'gpt-oss-20b'), ['groq', 'ollama']);
  assert.equal(m.at(-1).id, 'openai-fast', 'the keyless model sorts after every keyed or local model');
  const tier0 = m.filter(x => x.tier === 0).map(x => x.id);
  assert.deepEqual(tier0, ['gpt-oss-20b', 'openai-fast'], 'within a tier the keyless model is the last resort');
});

test('only Ollama running: Ollama serves, keyless stays behind it', () => {
  const m = available({}, pulled);
  assert.equal(first(m).id, 'gpt-oss-20b');
  assert.deepEqual(lanes(m, 'gpt-oss-20b'), ['ollama']);
  assert.deepEqual(m.map(x => x.id), ['gpt-oss-20b', 'openai-fast']);
});

test('nothing but keyless: the keyless model is the only one live', () => {
  const m = available({}, null);
  assert.deepEqual(m.map(x => x.id), ['openai-fast']);
  assert.deepEqual(lanes(m, 'openai-fast'), ['pollinations']);
  assert.deepEqual(available({ KIF_KEYLESS: '0' }, null), [], 'and it can be switched off');
});

test('Ollama counts only when it is running and has the model pulled', async () => {
  assert.deepEqual(available({}, new Set(['llama3:8b'])).map(x => x.id), ['openai-fast'], 'running without the model: not offered');
  const srv = http.createServer((q, r) => r.end(JSON.stringify({ models: [{ name: 'gpt-oss:20b' }] }))).listen(0);
  await new Promise(r => srv.once('listening', r));
  const env = { OLLAMA_URL: `http://127.0.0.1:${srv.address().port}/v1` };
  assert.deepEqual([...await probeOllama(env)], ['gpt-oss:20b']);
  srv.close();
  assert.equal(await probeOllama({ OLLAMA_URL: 'http://127.0.0.1:9/v1' }), null, 'nothing listening: not running');
});

test('when every keyed or local rung fails, the keyless model is the last rung', () => {
  const byTier = [...available({ GROQ_API_KEY: 'k' }, pulled)].sort((a, b) => a.tier - b.tier);
  const rungs = ladder(byTier, byTier[0]).map(m => m.id);
  assert.equal(rungs[0], 'gpt-oss-20b');
  assert.equal(rungs.at(-1), 'openai-fast');
  assert.equal(rungs.filter(id => id === 'openai-fast').length, 1);
  const only = [...available({}, null)];
  assert.deepEqual(ladder(only, only[0]).map(m => m.id), ['openai-fast'], 'keyless alone: one rung, not repeated');
});

test('Cloudflare needs its token and its address, comes after Groq, and is told an answer length only when the caller gave none', async () => {
  const cf = { CLOUDFLARE_API_TOKEN: 'k', CLOUDFLARE_AI_BASE_URL: 'http://cf/ai/v1' };
  assert.deepEqual(lanes(available({ CLOUDFLARE_API_TOKEN: 'k', KIF_KEYLESS: '0' }, null), 'gpt-oss-20b'), undefined, 'no address: off');
  assert.deepEqual(lanes(available({ GROQ_API_KEY: 'k', ...cf }, null), 'gpt-oss-20b'), ['groq', 'cloudflare']);
  const m = available(cf, null).find(x => x.id === 'gpt-oss-20b'), sent = [];
  const srv = http.createServer((q, r) => { let raw = ''; q.on('data', c => raw += c); q.on('end', () => { sent.push(JSON.parse(raw)); r.setHeader('content-type', 'application/json');
    r.end('{"id":"x","created":1,"choices":[{"index":0,"message":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}'); }); }).listen(0);
  await new Promise(r => srv.once('listening', r));
  m.providers[0].base_url = `http://127.0.0.1:${srv.address().port}`;
  const body = { messages: [{ role: 'user', content: 'hi' }] };
  try {
    await callModel(m, body, { ms: 0 }); await callModel(m, { ...body, max_tokens: 9 }, { ms: 0 });
    await streamModel(m, body, { ms: 0 }, () => {}, () => {}); await streamModel(m, { ...body, max_completion_tokens: 7 }, { ms: 0 }, () => {}, () => {});
  } finally { srv.close(); }
  assert.deepEqual(sent.map(b => [b.model, b.max_tokens, b.max_completion_tokens]), [['@cf/openai/gpt-oss-20b', 4096, undefined], ['@cf/openai/gpt-oss-20b', 9, undefined], ['@cf/openai/gpt-oss-20b', 4096, undefined], ['@cf/openai/gpt-oss-20b', undefined, 7]]);
});

// ---- item 21: temperature ----
const { bodies, base, KEY, close } = await import('./helpers.js');
test.after(close);
test('a named_only model answers when named, and is never Auto\'s choice', async () => {
  const ask = async model => (await (await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ERROR_500_ALL' }] }) })).json()).error.failures.map(f => f.model);
  const named = ['gemini-3.5-flash-lite', 'lfm-3-1.7b', 'gemma-4-26b-a4b-it', 'nemotron-3.5-lightning', 'nemotron-3.5-lightning-30b-a3b', 'inkling-2-small'];
  assert.ok(!(await ask('kif/auto')).some(m => named.includes(m)));
  for (const m of named) assert.equal((await ask('kif/' + m))[0], m);
});

test('temperature reaches the provider unchanged on all three doors; out of range is a 400 with no call', async () => {
  const messages = [{ role: 'user', content: 'Name a random animal.' }];
  const doors = { '/v1/chat/completions': { messages }, '/v1/messages': { messages, max_tokens: 20 }, '/v1/responses': { input: 'Name a random animal.' } };
  const send = (path, temperature) => fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/gpt-oss-20b', ...doors[path], temperature }) });
  for (const path of Object.keys(doors)) {
    for (const t of [0, 1.5]) {
      bodies.length = 0;
      assert.equal((await send(path, t)).status, 200, path);
      assert.equal(bodies[0].temperature, t, path);
    }
    bodies.length = 0;
    for (const t of [-0.1, 2.1, '1']) {
      const r = await send(path, t);
      assert.deepEqual([r.status, (await r.json()).error.param], [400, 'temperature'], `${path} ${t}`);
    }
    assert.equal(bodies.length, 0);
  }
});

test('a lane with a minute limit is asked for no more output than the limit leaves', () => {
  assert.deepEqual(cap({ out: 1700 }, { max_tokens: 32000 }), { max_tokens: 1700 });
  assert.deepEqual(cap({ out: 1700 }, { max_completion_tokens: 32000 }), { max_completion_tokens: 1700 });
  assert.deepEqual(cap({ out: 1700 }, { max_tokens: 200 }), {}, 'a smaller wish stays as it is');
  assert.deepEqual(cap({ out: 1700 }, {}), { max_tokens: 1700 });
  assert.deepEqual(cap({}, { max_tokens: 32000 }), {});
});

test('every listed model has a lane when its keys are set, and none when they are not', () => {
  const keys = { GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'k', GEMINI_API_KEY: 'k', CLOUDFLARE_API_TOKEN: 'k', CLOUDFLARE_AI_BASE_URL: 'http://cf', NVIDIA_API_KEY: 'k', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', XAI_API_KEY: 'k' };
  const live = available(keys, new Set(['gpt-oss:20b', 'gemma3:4b', 'qwen3.5:4b'])).map(m => m.id);
  assert.deepEqual(config().models.map(m => m.id).filter(id => !live.includes(id)), []);
  assert.deepEqual(available({ KIF_KEYLESS: '0' }, null), [], 'no key: shown as not live');
  for (const m of config().models) for (const p of Object.keys(m.upstream)) assert.ok(config().providers[p] && m.lanes[p], `${m.id} on ${p}`);
});

test('a renamed model still answers to its old id', () => {
  assert.equal(decide({ model: 'kif/qwen3-32b' }).pick, 'qwen3.8-27b');
  assert.equal(decide({ header: 'qwen3-32b' }).pick, 'qwen3.8-27b');
});

test('a lane that refuses content: null gets an empty text next to a tool call; the others get the conversation as it came', async () => {
  const sent = [], srv = http.createServer((q, r) => { let raw = ''; q.on('data', c => raw += c); q.on('end', () => { sent.push(JSON.parse(raw).messages[1].content);
    r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} })); }); }).listen(0);
  await new Promise(r => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}`, find = env => available({ KIF_KEYLESS: '0', ...env }, null).find(m => m.id === 'gpt-oss-20b');
  const cf = find({ CLOUDFLARE_API_TOKEN: 'k', CLOUDFLARE_AI_BASE_URL: url }), groq = { ...find({ GROQ_API_KEY: 'k' }) };
  groq.providers = groq.providers.map(p => ({ ...p, base_url: url }));
  const body = { messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: null, tool_calls: [] }, { role: 'tool', tool_call_id: 'a', content: 'x' }] };
  try { await callModel(cf, body); await streamModel(cf, body, null, () => {}, () => {}); await callModel(groq, body); } finally { srv.close(); }
  assert.deepEqual(sent, ['', '', null]);
});

// ---- items 49 and P5: lanes that are resting or have no room ----
const { laneReset } = await import('../src/upstream.js');
async function twoLanes(first, need) { // a model with two lanes; first(res, n) writes the first one's n-th answer
  const hits = [], serve = (name, fn) => { let n = 0; const s = http.createServer((q, r) => { q.resume(); q.on('end', () => { hits.push(name); r.setHeader('content-type', 'application/json'); fn(r, ++n); }); }).listen(0);
    return new Promise(ok => s.once('listening', () => ok(s))); };
  const ok = r => r.end(JSON.stringify({ choices: [{ message: { content: 'fine' }, finish_reason: 'stop' }], usage: {} }));
  const a = await serve('a', (r, n) => first(r, n, ok)), b = await serve('b', ok), url = s => `http://127.0.0.1:${s.address().port}`;
  const lane = (name, s) => ({ name, base_url: url(s), model: 'same-model', tpm: name === 'a' ? 8000 : undefined, need });
  return { hits, model: { id: 'same-model', providers: [lane('a', a), lane('b', b)] }, only: { id: 'same-model', providers: [lane('a', a)] }, end: () => { a.close(); b.close(); laneReset(); } };
}
const go = { whole: async m => (await callModel(m, { messages: [] })).lane, stream: async m => { let l; await streamModel(m, { messages: [] }, null, x => { l = x; }, () => {}, 3); return l; } };

for (const [how, call] of Object.entries(go)) test(`a lane that answered 429 is passed over by the next call, and used again when its rest is over (${how})`, async () => {
  const t = await twoLanes((r, n, ok) => n === 1 ? r.writeHead(429, { 'retry-after': '0.3' }).end('{}') : ok(r));
  try {
    assert.deepEqual(await call(t.model), { lane: 'b', region: undefined, tried: ['a 429'] }, 'the reply names the lane that answered');
    assert.equal((await call(t.model)).lane, 'b');
    assert.deepEqual(t.hits, ['a', 'b', 'b'], 'the resting lane was not asked again');
    await new Promise(r => setTimeout(r, 320));
    assert.equal((await call(t.model)).lane, 'a');
  } finally { t.end(); }
});

test('a lane with 0 tokens left is passed over before the call; so is one with too few for this request', async () => {
  for (const [left, need] of [['0', 100], ['2000', 6000]]) {
    const t = await twoLanes((r, n, ok) => { r.setHeader('x-ratelimit-remaining-tokens', left); r.setHeader('x-ratelimit-remaining-requests', '50'); ok(r); }, need);
    try { await go.whole(t.model); assert.equal((await go.whole(t.model)).lane, 'b'); assert.deepEqual(t.hits, ['a', 'b']); } finally { t.end(); }
  }
});

test('no requests left for the day: passed over until the time the provider gave', async () => {
  const t = await twoLanes((r, n, ok) => { r.setHeader('x-ratelimit-remaining-requests', '0'); r.setHeader('x-ratelimit-reset-requests', '17h2m24s'); ok(r); }, 10);
  try { await go.whole(t.model); await go.whole(t.model); assert.deepEqual(t.hits, ['a', 'b']); } finally { t.end(); }
});

test('with no other lane it waits a moment when that is enough, and asks anyway when it is not', async () => {
  const t = await twoLanes((r, n, ok) => { if (n === 1) r.writeHead(429, { 'retry-after': '0.2' }).end('{}'); else if (n === 3) r.writeHead(429, { 'retry-after': '40' }).end('{}'); else ok(r); });
  try {
    await assert.rejects(go.whole(t.only), { status: 429 });
    let t0 = Date.now(); await go.whole(t.only); assert.ok(Date.now() - t0 >= 150, 'waited');
    await assert.rejects(go.whole(t.only), { status: 429 });
    t0 = Date.now(); await go.whole(t.only); assert.ok(Date.now() - t0 < 2000, 'did not wait 40 seconds');
  } finally { t.end(); }
});

// ---- NVIDIA: best effort ----
test('NVIDIA is off without its key, its address can be set, and Auto finds its two models last in their tier', () => {
  const groq = { GROQ_API_KEY: 'k', CLOUDFLARE_API_TOKEN: 'k', CLOUDFLARE_AI_BASE_URL: 'http://cf', KIF_KEYLESS: '0' }, nv = { ...groq, NVIDIA_API_KEY: 'k' };
  const at = env => available(env, null).filter(m => m.providers.some(p => p.name === 'nvidia'));
  assert.deepEqual(at(groq), []);
  assert.deepEqual(at(nv).map(m => m.providers[0].model).sort(), ['nvidia/nemotron-3.5-lightning-30b-a3b', 'poolside/laguna-xs-2.1', 'qwen/qwen4-35b-a3b', 'thinkingmachines/inkling-2-small']);
  assert.equal(at(nv)[0].providers[0].base_url, 'https://integrate.api.nvidia.com/v1');
  assert.equal(at({ ...nv, NVIDIA_BASE_URL: 'http://nim/v1' })[0].providers[0].base_url, 'http://nim/v1');
  const auto = tier => available(nv, null).filter(m => !m.named_only && m.tier === tier).map(m => m.id);
  assert.deepEqual([auto(0), auto(1)], [['gpt-oss-20b', 'laguna-xs-2.1'], ['qwen3.8-27b', 'glm-4.7-flash', 'qwen4-35b-a3b']]);
  const all = available(nv, null).sort((a, b) => a.tier - b.tier);
  for (const m of at(nv)) assert.ok(ladder(all, m).slice(1).some(x => ['groq', 'cloudflare'].includes(x.providers[0].name)), `${m.id} has a Groq or Cloudflare model behind it`);
});

test('a provider that hangs is left after its own time limit, whole and streamed, and the next lane answers', async () => {
  const t = await twoLanes(() => {}); // the first lane never answers
  t.model.providers[0].timeout_ms = 150;
  try {
    for (const call of Object.values(go)) { const t0 = Date.now(); assert.equal((await call(t.model)).lane, 'b'); assert.ok(Date.now() - t0 < 2000); }
    await assert.rejects(callModel({ ...t.only, providers: [t.model.providers[0]] }, { messages: [] }), { code: 'first_output_timeout', message: 'no output within 0.15 s' });
  } finally { t.end(); }
});

test('a model that thinks first is given at least 200 tokens, and the answer says so; the others get what was asked', async () => {
  const ask = async (model, extra) => { bodies.length = 0; const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kif/' + model, messages: [{ role: 'user', content: `Name a colour, ${model} ${JSON.stringify(extra).replace(/\W/g, ' ')}` }], ...extra }) }); assert.equal(r.status, 200); return [bodies[0], r.headers.get('x-kif-warning')]; };
  for (const m of ['nemotron-3.5-lightning-30b-a3b', 'inkling-2-small']) {
    const [b, w] = await ask(m, { max_tokens: 20 });
    assert.equal(b.max_tokens, 200); assert.match(w, /200 tokens instead of 20/);
    assert.equal((await ask(m, { max_completion_tokens: 900 }))[0].max_completion_tokens, 900);
  }
  assert.equal((await ask('laguna-xs-2.1', { max_tokens: 20 }))[0].max_tokens, 20);
});

// ---- items 67, 69, 70, 72, 73: paid providers, against a stand-in ----
const { handleChat } = await import('../src/pipeline.js');
async function paid(env, run) { // the real provider entries, sent to a stand-in
  const seen = [], srv = http.createServer((q, r) => { let raw = ''; q.on('data', c => raw += c); q.on('end', () => { seen.push({ url: q.url, key: q.headers.authorization, body: JSON.parse(raw) }); r.setHeader('content-type', 'application/json');
    r.end(JSON.stringify({ id: 'x', created: 1, choices: [{ index: 0, message: { role: 'assistant', content: 'A fine answer about the topic.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1400, prompt_tokens_details: { cached_tokens: 600 } } })); }); }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  const names = ['openai', 'xai', 'gemini'], old = names.map(n => config().providers[n].base_url), was = { ...process.env };
  for (const n of names) config().providers[n].base_url = `http://127.0.0.1:${srv.address().port}/${n}`;
  delete process.env.FAKE_UPSTREAM_URL; Object.assign(process.env, { KIF_KEYLESS: '0', ...env });
  try { await run(seen); } finally { names.forEach((n, i) => { config().providers[n].base_url = old[i]; }); for (const k of Object.keys(process.env)) if (!(k in was)) delete process.env[k]; Object.assign(process.env, was); srv.close(); }
}
const hello = { messages: [{ role: 'user', content: 'Tell me about tea.' }] };

test('OpenAI is sent max_completion_tokens and no temperature; the answer says what was left out, and cached tokens cost their own price', () => paid({ OPENAI_API_KEY: 'sk' }, async seen => {
  const r = await handleChat({ model: 'kif/gpt-6.2-sol', ...hello, max_tokens: 2000, temperature: 0.3, reasoning_effort: 'high' }, { team: 't' });
  assert.equal(r.status, 200);
  const { url, key, body: b } = seen[0];
  assert.deepEqual([url, key, b.model, b.max_completion_tokens, 'max_tokens' in b, 'temperature' in b, b.reasoning_effort], ['/openai/chat/completions', 'Bearer sk', 'gpt-6.2-sol', 2000, false, false, 'high']);
  assert.match(r.kif.warning, /does not take temperature/);
  assert.equal(r.kif.cost_usd, +((400 * 2 + 600 * 0.1 + 400 * 10) / 1e6).toFixed(8), '100 tokens of answer and 300 of thinking that only the total counts');
  const tools = [{ type: 'function', function: { name: 'f', parameters: { type: 'object', properties: {} } } }];
  await handleChat({ model: 'kif/gpt-6-luna', ...hello, tools, reasoning_effort: 'high' }, { team: 't' });
  assert.equal(seen[1].body.reasoning_effort, 'none', 'luna takes tools at one level only');
  const no = await handleChat({ model: 'kif/gpt-6.3-astra', ...hello, tools }, { team: 't' });
  assert.deepEqual([no.status, no.body.error.param, seen.length], [400, 'tools', 2]);
}));

test('xAI is sent no penalties; without its key Auto and the other models are as before', () => paid({ XAI_API_KEY: 'xk' }, async seen => {
  await handleChat({ model: 'kif/grok-4.7', ...hello, presence_penalty: 1, temperature: 0.3 }, { team: 't' });
  assert.deepEqual([seen[0].url, 'presence_penalty' in seen[0].body, seen[0].body.temperature], ['/xai/chat/completions', false, 0.3]);
  const auto = await handleChat({ model: 'kif/auto', ...hello }, { team: 't' });
  assert.deepEqual([auto.status, seen.length], [503, 1], 'a paid key alone gives Auto nothing to use');
}));

test('a key that stores nothing never reaches Gemini on a free key, and does on a paid one', () => paid({ GEMINI_API_KEY: 'g' }, async seen => {
  const ask = noStore => handleChat({ model: 'kif/gemini-4-carbon', ...hello }, { team: 't', noStore });
  const no = await ask(true);
  assert.deepEqual([no.status, no.body.error.code, seen.length], [403, 'permission_denied', 0]);
  assert.equal((await ask(false)).status, 200);
  process.env.KIF_GEMINI_PAID = '1';
  assert.equal((await ask(true)).status, 200);
  assert.deepEqual(seen.map(s => s.url), ['/gemini/chat/completions', '/gemini/chat/completions']);
}));

test('every paid model is reached by name only, is marked paid, and has a dated price', () => {
  const ids = config().models.filter(m => m.paid).map(m => m.id);
  assert.equal(ids.length, 12);
  for (const m of config().models.filter(m => m.paid)) assert.ok(m.named_only && /checked 20\d\d-\d\d-\d\d$/i.test(m.price_source), m.id);
});

test("Auto's published ladder holds only models that Auto may pick", async () => {
  const { createApp } = await import('../src/server.js'), app = createApp().listen(0, '127.0.0.1');
  await new Promise(r => app.once('listening', r));
  const { issueKey } = await import('../src/orgs.js'), { key } = issueKey({ team: 'ladder' });
  const was = process.env.FAKE_UPSTREAM_URL; process.env.FAKE_UPSTREAM_URL = 'http://127.0.0.1:1';
  try {
    const { data } = await (await fetch(`http://127.0.0.1:${app.address().port}/v1/models`, { headers: { authorization: 'Bearer ' + key } })).json();
    const rungs = data[0].kif.ladder.map(id => id.split('/')[1]), named = new Set(config().models.filter(m => m.named_only).map(m => m.id));
    assert.ok(rungs.length > 3 && data.length > rungs.length + 1);
    assert.deepEqual(rungs.filter(id => named.has(id)), []);
  } finally { if (was == null) delete process.env.FAKE_UPSTREAM_URL; else process.env.FAKE_UPSTREAM_URL = was; app.close(); }
});
