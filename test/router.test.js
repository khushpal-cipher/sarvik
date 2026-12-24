import { chat, close, bodies, addKey, db } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { features, score, LOW, HIGH } from '../src/router.js';

const req = (content, extra = {}) => ({ messages: [{ role: 'user', content }], ...extra });

test('easy short prompt scores into tier 0', () => {
  const s = score(features(req('Summarize this paragraph in one line.')));
  assert.ok(s < LOW, s);
});

test('hard design prompt scores into tier 2', () => {
  const s = score(features(req('Design the architecture and refactor the module to fix the race condition in the code')));
  assert.ok(s > HIGH, s);
});

test('mid prompt lands in the ambiguous band', () => {
  const s = score(features(req('Write a function that parses dates')));
  assert.ok(s >= LOW && s <= HIGH, s);
});

test('output type detection', () => {
  assert.equal(features(req('hi', { response_format: { type: 'json_object' } })).type, 'json');
  assert.equal(features(req('hi', { tools: [{}] })).type, 'agent_step');
  assert.equal(features(req('fix this ```js\nx\n```')).type, 'code');
  assert.equal(features(req('hello')).type, 'text');
});

// ---- item P3: maths, legal, medical and money questions, and unclear ones ----
const CARE = ['A shirt costs 40 euros after a 20% discount. What did it cost before?', 'What is the probability of two sixes in three throws of a die?', 'How many ways can 5 people sit in a row?', 'If 3 machines make 3 parts in 3 minutes, how many do 100 machines make in 100 minutes?',
  'Solve for x: 3x + 7 = 22', 'What is 17*23?', 'Is 221 prime?', 'Calculate the average speed over both legs of the trip.', 'What is the remainder when 1000 is divided by 7?', 'Give a short proof that the square root of 2 is irrational.',
  'Can my landlord keep the deposit because of a scratched floor?', 'Is a verbal contract binding in Germany?', 'Which clause lets the supplier terminate early?', 'Does GDPR allow us to keep these logs for a year?', 'Can I be sued for a bad review?',
  'What is the liability cap in this agreement?', 'Is it legal to record a phone call without telling the other person?', 'Who owns the copyright of work I made for a client?', 'What notice period does the lease give the tenant?', 'Is this non-compete enforceable after two years?'];
const PLAIN = ['Summarize this paragraph in one line.', 'Translate "good morning" into French.', 'Say hello to the new team.', 'Give me three names for a cat.', 'Rewrite this sentence to sound friendlier.', 'What is the capital of France?', 'Classify this message as spam or not.',
  'Extract the city from: I live in Oslo.', 'Fix the spelling: definately.', 'Write a short birthday wish.', 'What colour is the sky on a clear day?', 'Format this list as bullet points.', 'Give a synonym for happy.', 'Which season comes after spring?', 'Shorten this to ten words.',
  'Turn this into a question.', 'What does "tl;dr" mean?', 'Suggest a title for this note.', 'Is this review positive or negative?', 'Name a fruit that is yellow.'];
test('20 maths and legal prompts never start at tier 0, whatever the classifier says; 20 easy ones still do', async () => {
  const start = async q => (await servedBy(req(q))).kif;
  for (const q of CARE) { const k = await start(q); assert.ok(k.served_by.model !== 'gpt-oss-20b', `${q} -> ${k.rule}`); }
  for (const q of PLAIN) { const k = await start(q); assert.equal(k.served_by.model, 'gpt-oss-20b', `${q} -> ${k.rule}`); }
});

// ---- items 63 and 64: a minimum tier, from the server, the key or the request ----
test.after(close);
const withEnv = async (vars, f) => {
  const was = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v == null ? delete process.env[k] : process.env[k] = v;
  try { return await f(); } finally { for (const [k, v] of Object.entries(was)) v == null ? delete process.env[k] : process.env[k] = v; }
};
const EASY = 'Summarize this paragraph in one line.';
const KINDS = { text: req(EASY), code: req('fix this ```js\nx\n```'), json: req(EASY, { response_format: { type: 'json_object' } }) };
const servedBy = async (body, headers, key) => { const n = bodies.length, r = await chat(body, headers, key), b = await r.json();
  return { status: r.status, model: b.model, rule: b.kif?.rule, error: b.error, kif: b.kif, asked: bodies.slice(n).map(x => x.model) }; };

test('KIF_MIN_TIER=2: JSON, code and text all start at tier 2, and no lower model is asked anything', async () => {
  const usual = {};
  for (const [k, b] of Object.entries(KINDS)) usual[k] = (await servedBy(b)).asked[0];
  assert.deepEqual([usual.json, usual.code], ['gpt-oss-20b', 'qwen3.8-27b'], 'without it they start lower');
  await withEnv({ KIF_MIN_TIER: '2' }, async () => {
    for (const [k, b] of Object.entries(KINDS)) {
      const r = await servedBy(b);
      assert.deepEqual([r.status, r.model, r.asked], [200, 'gpt-oss-120b', ['gpt-oss-120b']], k);
      assert.match(r.rule, /minimum tier 2/);
      assert.equal(r.kif.fallback.used, false, 'a setting is not a fallback');
    }
    assert.equal((await servedBy({ ...KINDS.text, model: 'kif/gpt-oss-20b' })).model, 'gpt-oss-20b', 'a named model is what was asked for');
  });
});

test('no model of that tier is live: 503 min_tier_unavailable, never a lower one', () =>
  withEnv({ KIF_MIN_TIER: '2', FAKE_UPSTREAM_URL: null, KIF_KEYLESS: '0', NVIDIA_API_KEY: 'x', NVIDIA_BASE_URL: process.env.FAKE_UPSTREAM_URL, // tiers 0 and 1 only
    GROQ_API_KEY: null, OPENROUTER_API_KEY: null, GEMINI_API_KEY: null, CLOUDFLARE_API_TOKEN: null, OLLAMA_URL: null }, async () => {
    for (const [k, b] of Object.entries(KINDS)) {
      const r = await servedBy(b);
      assert.deepEqual([r.status, r.error?.code, r.asked], [503, 'min_tier_unavailable', []], k);
    }
    process.env.KIF_MIN_TIER = '1';
    assert.equal((await servedBy(KINDS.json)).status, 200, 'tier 1 is there');
  }));

test('x-kif-min-tier 2 sends an easy prompt to gpt-oss-120b; 9 is a 400; the highest of server, key and request wins', async () => {
  const H = n => ({ 'x-kif-min-tier': String(n) });
  assert.equal((await servedBy(KINDS.text, H(2))).model, 'gpt-oss-120b');
  for (const bad of ['9', '-1', '1.5', 'high']) { const r = await servedBy(KINDS.text, H(bad)); assert.deepEqual([r.status, r.asked], [400, []], bad); assert.match(r.error.message, /0, 1 or 2/); }
  const key = addKey('kif_min_tier', 'tiers');
  db.prepare('update keys set min_tier=2 where team=?').run('tiers');
  assert.equal((await servedBy(KINDS.json, H(0), key)).model, 'gpt-oss-120b', 'a request cannot go below its key');
  await withEnv({ KIF_MIN_TIER: '1' }, async () => {
    assert.match((await servedBy(KINDS.json, H(0))).rule, /minimum tier 1/);
    assert.equal((await servedBy(KINDS.json, H(2))).model, 'gpt-oss-120b');
  });
});

test('an answer cached from a lower tier is not served to a request with a minimum tier', async () => {
  const v = { 'x-kif-data-version': 'tiers-1' }, b = req('What does the refund policy say about sale items?');
  const low = await servedBy(b, v);
  assert.equal((await servedBy(b, v)).kif.cache.hit, true);
  const r = await servedBy(b, { ...v, 'x-kif-min-tier': '2' });
  assert.deepEqual([r.kif.cache.hit, r.model], [false, 'gpt-oss-120b'], `not the ${low.model} answer`);
});
