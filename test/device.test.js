// Signing a program in through the browser (src/device.js), with a key and with a stand-in for Google and GitHub.
import { base, close, db, addKey } from './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { PROVIDERS, TTL, MAX } from '../src/device.js';
import { addMember, saveOrg, removeMember } from '../src/orgs.js';
test.after(close);

const KEY = addKey('kif_device', 'dev');
const post = async (path, body = {}, headers = {}) => { const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const bearer = k => ({ authorization: 'Bearer ' + k });

test('a program gets the key once, only after its code was typed next to a working key', async () => {
  const d = await post('/api/device'), ask = () => post('/api/device/token', { device_code: d.device_code });
  assert.match(d.user_code, /^[B-Z]{4}-[B-Z]{4}$/);
  assert.equal((await ask()).status, 'waiting');
  assert.equal((await post('/api/device/approve', { user_code: d.user_code })).status, 401, 'no key');
  assert.equal((await post('/api/device/approve', { user_code: d.user_code }, bearer('wrong'))).status, 401);
  assert.equal((await post('/api/device/approve', { user_code: 'BBBB-BBBB' }, bearer(KEY))).status, 404);
  assert.equal((await post('/api/device/approve', { user_code: d.user_code.toLowerCase().replace('-', ' ') }, bearer(KEY))).approved, true, 'typed loosely is fine');
  assert.equal((await post('/api/device/approve', { user_code: d.user_code }, bearer(addKey('kif_other', 'other')))).status, 404, 'an approved code cannot be taken over');
  assert.deepEqual([(await ask()).key, (await ask()).status], [KEY, 404], 'once');
});

test('codes run out, and only so many may wait', async t => {
  const d = await post('/api/device');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + TTL + 1 });
  assert.equal((await post('/api/device/approve', { user_code: d.user_code }, bearer(KEY))).status, 404);
  assert.equal((await post('/api/device/token', { device_code: d.device_code })).status, 404);
  let last; for (let i = 0; i <= MAX; i++) last = await post('/api/device');
  assert.equal(last.status, 429);
  t.mock.timers.setTime(Date.now() + TTL + 1);
  assert.ok((await post('/api/device')).user_code, 'old ones make room');
});

// The stand-in keeps the challenge, and hands out a token only for the matching verifier and secret.
let account, challenge;
const idp = http.createServer((req, res) => { let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
  const q = new URLSearchParams(raw), ok = q.get('client_secret') === 's3cret' && crypto.createHash('sha256').update(q.get('code_verifier') ?? '').digest('base64url') === challenge;
  const out = req.url === '/token' ? (ok ? { access_token: 'tok' } : { error: 'bad' }) : req.headers.authorization === 'Bearer tok' ? account : null;
  res.writeHead(out ? 200 : 401, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); }); });
await new Promise(r => idp.listen(0, '127.0.0.1', r));
test.after(() => idp.close());
for (const [n, p] of Object.entries(PROVIDERS)) { Object.assign(p, { token: `http://127.0.0.1:${idp.address().port}/token`, api: `http://127.0.0.1:${idp.address().port}/me` });
  process.env[`${n.toUpperCase()}_SIGNIN_CLIENT_ID`] = 'app'; process.env[`${n.toUpperCase()}_SIGNIN_CLIENT_SECRET`] = 's3cret'; }
const go = async (n, { cookie } = {}) => {
  const a = await fetch(`${base}/api/signin/${n}`, { redirect: 'manual' }), to = new URL(a.headers.get('location'));
  challenge = to.searchParams.get('code_challenge');
  return fetch(`${base}/api/signin/${n}/callback?code=c&state=${to.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: cookie ?? a.headers.get('set-cookie').split(';')[0] } });
};

test('Google and GitHub: a verified address of a member makes that member a key; anything else does not', async () => {
  saveOrg({ name: 'mail' }); addMember('mail', { person: 'ana@example.com', monthly_cap_usd: 5 });
  assert.deepEqual((await (await fetch(base + '/api/config')).json()).sign_in, ['google', 'github']);
  for (const [n, yes, no] of [['google', { email: 'Ana@example.com', email_verified: true }, { email: 'ana@example.com', email_verified: false }],
    ['github', [{ email: 'x@y.z', verified: true }, { email: 'ana@example.com', verified: true }], [{ email: 'ana@example.com', verified: false }]]]) {
    account = no; assert.equal((await go(n)).status, 403, n + ': an unverified address proves nothing');
    account = yes; assert.equal((await go(n, { cookie: 'signin=other' })).status, 400, n + ': another browser');
    const r = await go(n); assert.equal(r.status, 303);
    const signin = r.headers.get('location').split('#signin=')[1], d = await post('/api/device');
    assert.equal((await post('/api/device/approve', { user_code: 'BBBB-BBBB', signin })).status, 404, 'a mistyped code does not use the sign-in up');
    assert.equal((await post('/api/device/approve', { user_code: d.user_code, signin })).approved, true);
    const { key } = await post('/api/device/token', { device_code: d.device_code }), me = await (await fetch(base + '/v1/me', { headers: bearer(key) })).json();
    assert.deepEqual([me.team, me.person, me.scopes, me.person_budget.monthly_cap_usd], ['mail', 'ana@example.com', ['chat', 'usage:own'], 5], 'their own budget holds');
    assert.equal((await post('/api/device/approve', { user_code: (await post('/api/device')).user_code, signin })).status, 401, 'once');
  }
  removeMember('mail', 'ana@example.com');
  assert.equal((await go('github')).status, 403, 'someone who left cannot come back');
});
