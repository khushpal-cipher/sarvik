import { JWT, UserRefreshClient } from 'google-auth-library';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

// Google auth shared by the Docs and Sheets connectors, read-only scopes only. Credentials, first match wins:
// 1. an OAuth client and its refresh token: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN;
// 2. GOOGLE_APPLICATION_CREDENTIALS: a service account key file, or an authorized_user file. A relative path is read
//    from the project root, not the working directory, so it holds wherever the gateway is started or moved.
// KIF_GOOGLE_ROOT_URL and KIF_GOOGLE_TOKEN_URL point both at a local stand-in (tests); unset, Google's own hosts.
export const SCOPES = { docs: 'https://www.googleapis.com/auth/documents.readonly', sheets: 'https://www.googleapis.com/auth/spreadsheets.readonly' };
export const GOOGLE_NEEDS = 'Google credentials: an OAuth client (Google Cloud console, APIs: Docs and Sheets, scopes documents.readonly and '
  + 'spreadsheets.readonly) with a refresh token in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN, '
  + 'or GOOGLE_APPLICATION_CREDENTIALS naming a service account key file the documents are shared with';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const keyPath = p => isAbsolute(p) ? p : ROOT + p;
// The key file is read here and the auth client built from it directly: google-auth-library deprecates both keyFile
// and credentials on GoogleAuth in favour of constructing the client.
// A read or parse failure names the path, never the content.
export function readKey(p) {
  const path = keyPath(p);
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) { throw new Error(`cannot read GOOGLE_APPLICATION_CREDENTIALS file ${path}: ${e.code ?? e.name}`); }
  try { return JSON.parse(text); } catch { throw new Error(`GOOGLE_APPLICATION_CREDENTIALS file ${path} is not valid JSON`); }
}

export function googleAuth(env, scope) {
  const endpoints = env.KIF_GOOGLE_TOKEN_URL ? { oauth2TokenUrl: env.KIF_GOOGLE_TOKEN_URL } : undefined;
  const user = (clientId, clientSecret, refreshToken) => new UserRefreshClient({ clientId, clientSecret, refreshToken, endpoints });
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN) return user(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, env.GOOGLE_REFRESH_TOKEN);
  if (env.GOOGLE_APPLICATION_CREDENTIALS) {
    const c = readKey(env.GOOGLE_APPLICATION_CREDENTIALS);
    if (c.type === 'service_account') return new JWT({ email: c.client_email, key: c.private_key, keyId: c.private_key_id, scopes: [scope], endpoints });
    if (c.type === 'authorized_user') return user(c.client_id, c.client_secret, c.refresh_token);
    throw new Error(`GOOGLE_APPLICATION_CREDENTIALS file ${keyPath(env.GOOGLE_APPLICATION_CREDENTIALS)} has type "${c.type}": use a service account key or an authorized_user file`);
  }
  throw new Error(`no ${GOOGLE_NEEDS}`);
}
export const googleOptions = (env, scope) => ({ auth: googleAuth(env, scope), ...(env.KIF_GOOGLE_ROOT_URL && { rootUrl: env.KIF_GOOGLE_ROOT_URL }) });

// A Google API error carries the response; keep its status and Google's short reason, never the body.
export function googleError(e, what) {
  const status = e.status ?? e.response?.status ?? e.code, reason = e.response?.data?.error?.errors?.[0]?.reason ?? e.errors?.[0]?.reason;
  return Object.assign(new Error(`${what}: Google returned ${status ?? 'an error'}${reason ? ' ' + reason : ''}`), { status });
}
