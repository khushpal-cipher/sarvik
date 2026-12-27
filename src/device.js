// Signing a program in through the browser. The program shows a short code; a person types it on /device next to their own
// key, or after signing in with Google or GitHub; the program then collects the key, once.
// The code is typed and never part of a link: a link with a code in it could sign a stranger's program in with one click.
import crypto from 'node:crypto';
import { db } from './db.js';
import { issueKey } from './orgs.js';

const err = (status, message, code = 'invalid_request') => Object.assign(new Error(message), { status, code });
const token = () => crypto.randomBytes(32).toString('base64url');
export const TTL = 600_000, MAX = 200;
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, no digits: easy to type, spells nothing

// shortcut: kept in this process's memory, so the key is never written to disk; two processes behind one address would
// need the same process to see the whole sign-in.
const waiting = new Map(), states = new Map(), people = new Map(); // device code -> request; provider state; signed-in person
const put = (map, k, v) => {
  const now = Date.now();
  for (const [x, y] of map) if (y.expires <= now) map.delete(x);
  if (map.size >= MAX) throw err(429, 'too many sign-ins are waiting: try again in a few minutes', 'rate_limited');
  map.set(k, { ...v, expires: now + TTL });
};
const take = (map, k) => { const v = map.get(String(k ?? '')); if (!v || v.expires <= Date.now()) return null; map.delete(String(k)); return v; };

export function start() {
  const device_code = token(), user_code = Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('').replace(/(.{4})/, '$1-');
  put(waiting, device_code, { user_code });
  return { device_code, user_code, verification_path: '/device', expires_in: TTL / 1000, interval: 2 };
}

// { user_code } with the person's own key, or with { signin } from a provider sign-in, which makes that person a new key.
export function approve(body = {}, key = null) {
  const code = String(body.user_code ?? '').toUpperCase().replace(/[^A-Z]/g, '').replace(/^(.{4})(.{4})$/, '$1-$2');
  const w = [...waiting.values()].find(x => x.user_code === code && x.expires > Date.now() && !x.key);
  if (!w) throw err(404, 'no program is waiting with that code: codes last 10 minutes and work once');
  if (!key) {
    const p = take(people, body.signin);
    if (!p) throw err(401, 'that sign-in is used or too old: sign in again', 'authentication_error');
    key = issueKey({ team: p.team, personId: p.id }).key;
  }
  w.key = key;
  return { approved: true };
}

export function collect(body = {}) {
  const w = waiting.get(String(body.device_code ?? ''));
  if (!w || w.expires <= Date.now()) throw err(404, 'that code is used or too old: start again');
  if (!w.key) return { status: 'waiting' };
  waiting.delete(body.device_code);
  return { status: 'approved', key: w.key };
}

// --- Google and GitHub. Off until the app's id and secret are set (docs: Command line, Sign in with Google or GitHub).
// verified(token) gives the verified email addresses of the account.
const json = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { accept: 'application/json', ...opts.headers }, redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!r?.ok) throw err(502, 'the sign-in service did not answer as expected: try again', 'upstream_unavailable');
  return r.json();
};
const bearer = t => ({ headers: { authorization: 'Bearer ' + t } });
export const PROVIDERS = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', api: 'https://openidconnect.googleapis.com/v1/userinfo', scope: 'openid email',
    verified: async (api, t) => { const u = await json(api, bearer(t)); return u.email_verified === true ? [u.email] : []; } },
  github: { authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', api: 'https://api.github.com/user/emails', scope: 'user:email',
    verified: async (api, t) => (await json(api, bearer(t))).filter(e => e.verified === true).map(e => e.email) },
};
const app = n => { const E = n.toUpperCase(), id = process.env[`${E}_SIGNIN_CLIENT_ID`], secret = process.env[`${E}_SIGNIN_CLIENT_SECRET`]; return PROVIDERS[n] && id && secret ? { ...PROVIDERS[n], id, secret } : null; };
export const signInWith = () => Object.keys(PROVIDERS).filter(app);
const back = n => `${(process.env.KIF_PUBLIC_URL || `http://127.0.0.1:${process.env.PORT || 8787}`).replace(/\/+$/, '')}/api/signin/${n}/callback`;
const known = n => app(n) ?? (() => { throw err(404, 'that sign-in is not set up on this gateway', 'not_found'); })();

// Where to send the browser, and the cookie that ties the answer to this same browser.
export function begin(n) {
  const p = known(n), state = token(), verifier = token(), cookie = token();
  put(states, state, { n, verifier, cookie });
  const q = new URLSearchParams({ client_id: p.id, redirect_uri: back(n), response_type: 'code', scope: p.scope, state, code_challenge_method: 'S256',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), prompt: 'select_account' });
  return { location: `${p.authorize}?${q}`, cookie: `signin=${cookie}; Path=/api/signin; HttpOnly; SameSite=Lax; Max-Age=600${back(n).startsWith('https:') ? '; Secure' : ''}` };
}

// The provider sent the browser back. The account's verified address must be the name of a member an admin added.
export async function finish(n, q, cookies = '') {
  const p = known(n), s = take(states, q.get('state')), mine = /(?:^|;\s*)signin=([\w-]+)/.exec(cookies)?.[1];
  if (!s || s.n !== n || s.cookie !== mine) throw err(400, 'that sign-in was started in another browser or is too old: start again');
  if (!q.get('code')) throw err(400, 'the sign-in was cancelled');
  const t = await json(p.token, { method: 'POST', body: new URLSearchParams({ client_id: p.id, client_secret: p.secret, code: q.get('code'), code_verifier: s.verifier, redirect_uri: back(n), grant_type: 'authorization_code' }) });
  if (!t.access_token) throw err(502, 'the sign-in service did not answer as expected: try again', 'upstream_unavailable');
  const emails = new Set((await p.verified(p.api, t.access_token)).map(e => String(e).toLowerCase()));
  const found = db.prepare('select id, team, person from people where removed is null').all().filter(x => emails.has(x.person.toLowerCase()));
  if (!found.length) throw err(403, 'no member of this gateway has that email address: ask your admin to add you by it', 'permission_denied');
  if (found.length > 1) throw err(409, 'that address is a member of more than one organisation here: use a key instead');
  const signin = token();
  put(people, signin, found[0]);
  return '/device#signin=' + signin;
}
