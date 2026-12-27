import crypto from 'node:crypto';
import { db } from './db.js';
import { config } from './upstream.js';

// An organisation's own provider keys, encrypted with AES-256-GCM under a key made from KIF_SECRET_KEY. The team and the
// provider are part of what is signed, so a row copied to another team does not open. Nothing here returns a key except
// keysFor, which the pipeline reads just before a call. Without KIF_SECRET_KEY none can be saved.
db.exec('create table if not exists provider_keys (team text not null, provider text not null, sealed text not null, created integer not null, primary key (team, provider))');
const bad = (status, message) => Object.assign(new Error(message), { status, code: status === 404 ? 'not_found' : 'invalid_request' });
const made = new Map(); // scrypt is slow on purpose: once per secret
const secret = () => { const s = process.env.KIF_SECRET_KEY; if (s && !made.has(s)) made.set(s, crypto.scryptSync(s, 'provider-keys', 32)); return s ? made.get(s) : null; };
const label = parts => Buffer.from(JSON.stringify(parts));
export const canSeal = () => !!secret();

// parts: what the text belongs to. It opens only with the same parts.
export function sealed(parts, text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', secret(), iv).setAAD(label(parts));
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
}
export function unsealed(parts, sealed) {
  const b = Buffer.from(sealed, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', secret(), b.subarray(0, 12)).setAAD(label(parts)).setAuthTag(b.subarray(-16));
  return d.update(b.subarray(12, -16), undefined, 'utf8') + d.final('utf8');
}

const rows = db.prepare('select provider, sealed from provider_keys where team=?');
// { provider: key }, or null for one that does not open (another KIF_SECRET_KEY, or none): that provider is then off for
// this team, because calling it with the server's key instead would send their request out on the wrong account.
export const keysFor = team => Object.fromEntries(rows.all(team ?? '').map(r => { try { return [r.provider, unsealed([team, r.provider], r.sealed)]; } catch { return [r.provider, null]; } }));
export const listProviderKeys = team => db.prepare('select provider, created from provider_keys where team=? order by provider').all(team);

// A provider whose address is set per account (base_env and no base_url) needs more than a key.
export const storable = p => !!(p.key_env && p.base_url);
export function saveProviderKey(team, provider, body = {}) {
  if (!secret()) throw bad(403, 'KIF_SECRET_KEY is not set on the gateway, so provider keys cannot be stored');
  const can = Object.entries(config().providers).filter(([, p]) => storable(p)).map(([n]) => n);
  if (!can.includes(provider)) throw bad(400, `a key can be stored for ${can.join(', ')}`);
  if (typeof body.key !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(body.key)) throw bad(400, '"key" must be 8 to 512 characters without spaces or line breaks');
  db.prepare('insert or replace into provider_keys (team, provider, sealed, created) values (?,?,?,?)').run(team, provider, sealed([team, provider], body.key), Date.now());
  return { organisation: team, provider };
}
export function dropProviderKey(team, provider) {
  if (!db.prepare('delete from provider_keys where team=? and provider=?').run(team, provider).changes) throw bad(404, `${team} has no key stored for ${provider}`);
  return { organisation: team, provider, removed: true };
}
