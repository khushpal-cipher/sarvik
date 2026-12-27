// Shared stack for the HTTP tests: a fake OpenAI-compatible upstream plus the gateway, on random ports.
// Import this before anything from src/ so KIF_DB and FAKE_UPSTREAM_URL are set first.
process.env.KIF_DB = ':memory:';
process.env.KIF_ADMIN_KEY = 'admin-secret';
process.env.KIF_BACKOFF_MS = '1';
process.env.KIF_EMBED_URL = 'off';
process.env.KIF_ROUTER ??= 'tiers'; // the measured scores change with every eval run; the tests that need them name a file of their own
process.env.KIF_JUDGE_RATE = '0'; // the 10% sampled judge adds an upstream call at random; tests must not depend on it
import http from 'node:http';
import crypto from 'node:crypto';

// Markers in the prompt: RATE_LIMIT_ALL -> every model 429 with Retry-After 7; BAD_JSON_ALL -> no model returns JSON;
// ERROR_500_ALL -> every model 500; ERROR_500_FIRST -> gpt-oss-20b 500, the rest answer; NOT_FOUND_ALL -> 404 model_not_found;
// SLEEP_<ms> -> answer after that delay; REPLY_<word> -> the answer is that word.
// Default: gpt-oss-20b returns broken JSON when JSON is asked for, the others behave.
// script: replies to give next, in order, before any marker applies: { status, body, headers }, or a function of the request.
export const bodies = [];
export const script = [];
const upstream = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', async () => {
    const b = JSON.parse(raw);
    bodies.push(b);
    if (script.length) {
      const next = script.shift(), s = typeof next === 'function' ? next(b) : next;
      res.writeHead(s.status ?? 200, { 'content-type': 'application/json', ...s.headers });
      return res.end(JSON.stringify(s.body));
    }
    const ms = /SLEEP_(\d+)/.exec(raw)?.[1];
    if (ms) await new Promise(r => setTimeout(r, +ms));
    if (res.destroyed) return;
    const fail = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (raw.includes('ERROR_500_ALL') || (raw.includes('ERROR_500_FIRST') && b.model === 'gpt-oss-20b'))
      return fail(500, { error: { message: 'SECRET_UPSTREAM_DETAIL boom' } });
    if (raw.includes('NOT_FOUND_ALL')) return fail(404, { error: { message: `The model ${b.model} does not exist`, code: 'model_not_found' } });
    if (raw.includes('RATE_LIMIT_ALL')) {
      res.writeHead(429, { 'retry-after': '7', 'content-type': 'application/json' });
      return res.end('{"error":{"message":"SECRET_UPSTREAM_DETAIL"}}');
    }
    let content = 'A perfectly fine answer about the topic.';
    if (b.max_tokens === 3) content = 'EASY';
    else if (/REPLY_([\w-]+)/.test(raw)) content = 'Here it is: ' + /REPLY_([\w-]+)/.exec(raw)[1];
    else if (b.response_format) content = b.model === 'gpt-oss-20b' || raw.includes('BAD_JSON_ALL') ? 'not json at all' : '{"ok":true}';
    res.writeHead(200, { 'content-type': 'application/json', 'x-region': 'eu-test-1' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: b.model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }));
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
process.env.FAKE_UPSTREAM_URL = `http://127.0.0.1:${upstream.address().port}`;

const { createApp } = await import('../src/server.js');
export const { db } = await import('../src/db.js');
const app = createApp();
await new Promise(r => app.listen(0, '127.0.0.1', r));
export const base = `http://127.0.0.1:${app.address().port}`;
export const close = () => { app.close(); upstream.close(); };

export function addKey(key, team = 'web', { cap = null, expires = null } = {}) {
  db.prepare('insert into keys (hash,team,created,monthly_cap_usd,expires_at) values (?,?,?,?,?)')
    .run(crypto.createHash('sha256').update(key).digest('hex'), team, Date.now(), cap, expires);
  return key;
}
export const KEY = addKey('kif_testkey');
export const chat = (body, headers = {}, key = KEY) => fetch(base + '/v1/chat/completions', {
  method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model: 'kif/auto', ...body }) });
export const lastRow = () => db.prepare('select * from requests order by id desc limit 1').get();
