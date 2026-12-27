import { chat, close, bodies, addKey, db, base } from './helpers.js';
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

// ---- items 53, 52 and 61: what was measured, and what people marked ----
const { graded, heldOut, addMarks, marks } = await import('../scripts/train-router.mjs');
const { rank } = await import('../src/router.js');
const { writeFileSync, mkdtempSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const dir = mkdtempSync(join(tmpdir(), 'router-'));
let files = 0;
const withScores = (scores, f, more = {}) => { const path = join(dir, `${++files}.json`); writeFileSync(path, JSON.stringify({ scores, cheap: null, ...more })); return withEnv({ KIF_ROUTER: 'measured', KIF_ROUTER_WEIGHTS: path }, f); };
const s = (passed, n, usd) => ({ passed, n, usd });

test('item 53: on graded answers it did not see, the trained model is right more often than the hand-set score', async () => {
  const h = heldOut((await graded()).rows), pct = x => (100 * x).toFixed(1) + '%';
  console.log(`held out, ${h.n} answers, ${h.wrong} wrong: trained ${pct(h.trained)}, hand-set ${pct(h.old)}, the 14 keywords ${pct(h.old_words_only)}, always "right" ${pct(h.always_cheap)}; wrong ones caught ${h.caught}`);
  assert.ok(h.n >= 100);
  assert.ok(h.trained > h.old && h.trained > h.old_words_only);
});

test('item 53: a trained file sends a hard prompt up, and a missing file leaves the hand-set score', async () => {
  const w = new Array(256 + 10).fill(0); w[256] = 5; // always "wrong"
  await withScores({}, async () => assert.notEqual((await servedBy(KINDS.text)).model, 'gpt-oss-20b'), { cheap: { model: 'gpt-oss-20b', embedder: (await import('../src/embed.js')).embedder().name, w } });
  await withEnv({ KIF_ROUTER: 'measured', KIF_ROUTER_WEIGHTS: join(dir, 'none.json') }, async () => { const r = await servedBy(KINDS.text); assert.equal(r.model, 'gpt-oss-20b'); assert.match(r.rule, /score/); });
});

test('item 52: Auto takes the cheapest right answer above the bar for each kind of work', () => withScores({
  text: { 'gpt-oss-20b': s(24, 25, 0.006), 'gpt-oss-120b': s(25, 25, 0.009) },
  code: { 'gpt-oss-20b': s(20, 25, 0.001), 'qwen3.8-27b': s(25, 25, 0.02), 'gpt-oss-120b': s(24, 25, 0.01) }, // the cheapest is below the bar
  json: { 'gpt-oss-20b': s(5, 5, 0.0001), 'gpt-oss-120b': s(25, 25, 0.009) }, // too few tasks to count
}, async () => {
  const first = async k => { const r = await servedBy(KINDS[k]); assert.match(r.rule, /% of our graded tasks/); return r.asked[0]; };
  assert.deepEqual([await first('text'), await first('code'), await first('json')], ['gpt-oss-20b', 'gpt-oss-120b', 'gpt-oss-120b']);
  const care = await servedBy(req('Solve for x: 3x + 7 = 22'));
  assert.notEqual(care.model, 'gpt-oss-20b', 'no scores for maths: item P3 still holds');
  assert.equal((await servedBy({ ...KINDS.code, model: 'kif/qwen3.8-27b' })).model, 'qwen3.8-27b', 'a named model is what was asked for');
}));

test('item 52: when the best lane is down, the next measured model answers', () => withScores({
  text: { 'gpt-oss-20b': s(24, 25, 0.006), 'qwen3.8-27b': s(25, 25, 0.02), 'gpt-oss-120b': s(24, 25, 0.01) },
}, async () => {
  const r = await servedBy(req('ERROR_500_FIRST please'));
  assert.equal(r.status, 200);
  assert.equal(r.model, 'qwen3.8-27b', 'the most often right of the others');
}));

test('item 61: 30 bad marks on one kind of prompt move it up; 1,000 from one key count as 3', async () => {
  const scores = { text: { 'gpt-oss-20b': s(24, 25, 0.006) } };
  const post = (body, key) => fetch(base + '/v1/feedback', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ids = async (key, n) => { const out = []; for (let i = 0; i < n; i++) { const r = await chat(req(`${EASY} ${key} ${i}`), {}, key); await r.text(); out.push(r.headers.get('x-request-id')); } return out; };
  const one = addKey('kif_marks', 'marks'), [a] = await ids(one, 1);
  assert.equal((await post({ request_id: a, good: false }, addKey('kif_strangers', 'strangers'))).status, 404, 'another organisation cannot mark it');
  assert.equal((await post({ request_id: a }, one)).status, 400);
  assert.equal((await post({ request_id: a, good: false }, one)).status, 200);
  assert.equal((await post({ request_id: a, good: true }, one)).status, 200);
  assert.deepEqual(db.prepare('select good from feedback').all().map(x => x.good), [1], 'a second mark replaces the first');
  db.exec('delete from feedback');
  // one key, 1,000 answers marked bad
  const row = db.prepare('select * from requests order by id desc limit 1').get(), put = db.prepare('insert into requests (ts, team, key_id, served_model, features) values (?,?,?,?,?)'), bad = db.prepare('insert into feedback (request, key_id, good, created) values (?,?,0,?)');
  for (let i = 0; i < 1000; i++) bad.run(put.run(Date.now(), 'marks', row.key_id, 'gpt-oss-20b', row.features).lastInsertRowid, row.key_id, i);
  assert.equal(marks(db).reduce((n, m) => n + m.n, 0), 3);
  assert.equal(await withScores(addMarks(scores, marks(db)), async () => (await servedBy(KINDS.text)).model), 'gpt-oss-20b', 'one person cannot move it');
  // ten keys, three marks each
  db.exec('delete from feedback');
  for (let k = 0; k < 10; k++) { const key = addKey('kif_marks' + k, 'marks'); for (const id of await ids(key, 3)) assert.equal((await post({ request_id: id, good: false }, key)).status, 200); }
  const m = marks(db);
  assert.equal(m.reduce((n, x) => n + x.n, 0), 30);
  assert.deepEqual(rank('text', [{ id: 'gpt-oss-20b' }], addMarks(scores, m)), []);
  assert.notEqual(await withScores(addMarks(scores, m), async () => (await servedBy(KINDS.text)).model), 'gpt-oss-20b', 'the kind starts higher now');
  assert.doesNotMatch(JSON.stringify(db.prepare('select * from feedback').all()), /Summarize/, 'no text is kept');
});
