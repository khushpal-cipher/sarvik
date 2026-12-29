process.env.KIF_DB = ':memory:';
process.env.KIF_KEYLESS = '0';
process.env.KIF_JUDGE_RATE = '0';
process.env.KIF_EMBED_URL = 'off';
process.env.KIF_BACKOFF_MS = '1';
import { say, OPEN } from './say.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The live line of the chat page: the steps the gateway reports while a request is out (x-<slug>-steps: 1), read by the
// page's own code. plays: what the provider does on each next call.
const plays = [], seen = [], wait = ms => new Promise(r => setTimeout(r, ms));
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => { const b = JSON.parse(raw); seen.push(b); (plays.shift() ?? (s => { s.text(OPEN); s.end(); }))(say(res, b), b); });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;
const { createApp } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.address().port}`;
test.after(() => { app.closeAllConnections(); app.close(); upstream.closeAllConnections(); upstream.close(); });
db.prepare('insert into keys (hash,team,created) values (?,?,?)').run(crypto.createHash('sha256').update('kif_steps').digest('hex'), 'steps', Date.now());
const { request, watch, readReply, sayStep, useSlug } = await import('../public/assets/chat-send.js');
const { SLUG, HEADER_PREFIX } = await import('../src/brand.js');
useSlug(SLUG);

const post = (o, key = 'kif_steps') => fetch(base + '/v1/chat/completions', request({ key, model: 'kif/auto', messages: [{ role: 'user', content: o.text }], chatId: 'c-steps', steps: true, ...o }).init);
async function ask(o) {
  const steps = [], onStep = s => steps.push(s), r = await watch(await post(o), onStep);
  return { r, steps, names: steps.map(s => s.step).filter(s => s !== 'tokens'), rep: r.ok ? await readReply(r, undefined, onStep) : null };
}
const lastRow = () => db.prepare('select * from requests order by id desc limit 1').get();

test('Auto: every step in the order it happens, the answer held to its end, and the usual reply after it', async () => {
  plays.push(async s => { s.text(OPEN); await wait(300); s.text('More.'); s.end(); });
  const { r, steps, names, rep } = await ask({ text: 'What is a port?' });
  assert.equal(r.status, 200);
  assert.deepEqual(names, ['received', 'cache', 'judge', 'route', 'lane', 'call', 'check']);
  assert.ok(seen.at(-1).stream, 'the provider was asked to stream, so its tokens can be counted');
  assert.ok(steps.find(s => s.step === 'tokens').tokens > 10);
  assert.equal(rep.mode, 'buffered');
  assert.equal(rep.text, OPEN + 'More.');
  assert.equal(rep.lane, steps.find(s => s.step === 'call').lane, 'the lane that was called is the lane that answered');
  assert.deepEqual([rep.usage.prompt_tokens, rep.usage.completion_tokens], [12, 5], 'the last count is the provider\'s own');
  assert.equal(rep.cost, lastRow().actual_usd);
  assert.equal(lastRow().form_ok, 1, 'the quality gate ran');
});

test('a saved answer calls no model, and no step says so', async () => {
  const n = seen.length, { names, rep } = await ask({ text: 'What is a port?' });
  assert.deepEqual(names, ['received', 'cache']);
  assert.ok(rep.cache);
  assert.equal(seen.length, n);
});

test('a provider that does not stream: the steps are there, a token count is not', async () => {
  plays.push(s => s.whole({ content: OPEN }));
  const { steps, names, rep } = await ask({ text: 'What is a socket?' });
  assert.ok(names.includes('call') && names.includes('check'));
  assert.ok(!steps.some(s => s.step === 'tokens'));
  assert.equal(rep.text, OPEN);
});

test('an answer that fails the check, then a provider that refuses: both are said, with the next model', async () => {
  plays.push(s => { s.text('   '); s.end(); }, s => { s.res.writeHead(429, { 'content-type': 'application/json' }); s.res.end('{"error":{"message":"SECRET"}}'); });
  const { steps, names, rep } = await ask({ text: 'What is a packet?' });
  const failed = steps.filter(s => s.step === 'failed'), calls = steps.filter(s => s.step === 'call');
  assert.equal(failed.length, 2);
  assert.equal(failed[0].checked, true);
  assert.match(failed[1].reason, /429/);
  assert.equal(new Set(calls.map(c => c.model)).size, 3, 'three models were called');
  assert.equal(names.at(-1), 'check');
  assert.equal(rep.model, calls.at(-1).model);
  assert.doesNotMatch(JSON.stringify(steps), /SECRET/);
});

test('a second try at the same lane says so, and why', async () => {
  plays.push(s => { s.res.writeHead(500); s.res.end(); });
  const calls = (await ask({ text: 'What is a router?' })).steps.filter(s => s.step === 'call');
  assert.deepEqual(calls.map(c => c.try), [1, 2]);
  assert.match(sayStep(calls[1])[0], /, try 2$/);
  assert.match(sayStep(calls[1])[1], /failed: .*500/);
});

test('watching changes no limit: a whole answer past its time moves on, one cut half way is made again, and no half stays', async () => {
  process.env.KIF_FIRST_OUTPUT_TIMEOUT_MS = '250';
  plays.push(async s => { for (let i = 0; i < 8; i++) { s.text('slow '); await wait(60); } s.end(); }, s => { s.text('Half an'); setTimeout(s.cut, 30); });
  const { steps, rep } = await ask({ text: 'What is a modem?' }).finally(() => { delete process.env.KIF_FIRST_OUTPUT_TIMEOUT_MS; });
  const calls = steps.filter(s => s.step === 'call');
  assert.equal(steps.filter(s => s.step === 'failed').length, 1, 'only the slow one failed');
  assert.match(steps.find(s => s.step === 'failed').reason, /no whole answer within/);
  assert.equal(calls[1].model, calls[2].model);
  assert.deepEqual(calls.map(c => c.try), [1, 1, 2]);
  assert.equal(rep.text, OPEN);
});

test('a pinned model streamed raw: nothing is judged or checked, so neither is said', async () => {
  const { names, rep } = await ask({ text: 'What is a switch?', model: 'kif/gpt-oss-20b', stream: true });
  assert.deepEqual(names, ['received', 'route', 'lane', 'call']);
  assert.equal(rep.mode, 'raw');
  assert.equal(rep.text, OPEN);
  assert.ok(rep.lane && rep.usage.completion_tokens === 5);
  assert.match(sayStep({ step: 'route', picked: true, model: 'm' })[0], /the model you picked/);
});

test('a refused key is a plain 401 before any step; every other refusal keeps its own status', async () => {
  const r = await post({ text: 'hello' }, 'kif_wrong');
  assert.equal(r.status, 401);
  assert.equal(r.headers.get(HEADER_PREFIX + 'steps'), null);
  assert.equal((await watch(r, () => {})).status, 401);
  plays.push(...Array(9).fill(s => { s.res.writeHead(429, { 'content-type': 'application/json' }); s.res.end('{}'); }));
  const all = await ask({ text: 'What is a hub?' });
  plays.length = 0;
  assert.equal(all.r.status, 429);
  assert.equal((await all.r.json()).error.code, 'rate_limited');
  const bad = await ask({ text: 'x', model: 'kif/no-such-model' });
  assert.equal(bad.r.status, 404);
});

test('a letter cut in two between the head and the body arrives whole', async () => {
  const bytes = new TextEncoder().encode('event: head\ndata: {"status":200,"headers":{}}\n\n{"t":"é€"}'), cut = bytes.length - 3;
  const r = new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, cut)); c.enqueue(bytes.slice(cut)); c.close(); } }), { headers: { [HEADER_PREFIX + 'steps']: '1' } });
  assert.equal((await (await watch(r, () => {})).json()).t, 'é€');
});

test('without the header nothing changes: no steps, and the provider is not asked to stream', async () => {
  plays.push(s => s.whole({ content: OPEN }));
  const r = await post({ text: 'What is a gateway?', steps: false });
  assert.match(r.headers.get('content-type'), /^application\/json/);
  assert.equal((await r.json()).choices[0].message.content, OPEN);
  assert.ok(!seen.at(-1).stream);
});

test('the page says a refused key and an absent gateway in its alert, each with what to do', () => {
  const page = readFileSync(new URL('../public/chat.html', import.meta.url), 'utf8');
  assert.match(page, /id="alert" role="alert"/);
  for (const s of ['The gateway rejected this key', 'node scripts/keys.js create my-team', 'The gateway is not reachable', 'npm start']) assert.ok(page.includes(s), s);
});

test('the scripts of the chat page parse', () => {
  const page = readFileSync(new URL('../public/chat.html', import.meta.url), 'utf8');
  for (const src of [/<script type="module">([\s\S]*?)<\/script>/.exec(page)[1], readFileSync(new URL('../public/assets/chat-setup.js', import.meta.url), 'utf8')]) {
    const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: src, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
});

// last: the cut request goes on trying other models after its caller has gone
test('a gateway that goes away in the middle is an error, never a silent wait', async () => {
  plays.push(s => { s.text('Hel'); app.closeAllConnections(); s.cut(); });
  const steps = [];
  await assert.rejects(async () => { const r = await watch(await post({ text: 'What is a bridge?' }), s => steps.push(s.step)); await readReply(r); });
  assert.ok(steps.includes('call'));
});
