// Local stand-in for Google: the OAuth token endpoint, Docs API v1 documents.get and Sheets API v4 (spreadsheets.get,
// values.get), shaped like Google's own responses. It only answers a refresh-token grant from the test client, and
// only serves API calls carrying the access token it issued. calls[] records every request for the tests to check.
import http from 'node:http';

export const CLIENT = { GOOGLE_CLIENT_ID: 'standin-client.apps.example', GOOGLE_CLIENT_SECRET: 'standin-secret', GOOGLE_REFRESH_TOKEN: 'standin-refresh' };
const TOKEN = 'standin-access-1';
export const store = { docs: new Map(), sheets: new Map() }; // id -> Google-shaped resource
export const calls = [];

export const doc = (id, title, revisionId, text) => store.docs.set(id, { documentId: id, title, revisionId,
  body: { content: [{ sectionBreak: {} }, ...text.split('\n').map(line => ({ paragraph: { elements: [{ textRun: { content: line + '\n' } }] } }))] } });
export const sheet = (id, title, values) => store.sheets.set(id, { properties: { title }, values });

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const gerr = (res, code, status, reason) => json(res, code, { error: { code, message: status, status, errors: [{ reason, message: status }] } });

const server = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c);
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: url.pathname, fields: url.searchParams.get('fields'), auth: req.headers.authorization ?? null });
    if (req.method === 'POST' && url.pathname === '/token') {
      const f = new URLSearchParams(raw);
      const ok = f.get('grant_type') === 'refresh_token' && f.get('client_id') === CLIENT.GOOGLE_CLIENT_ID
        && f.get('client_secret') === CLIENT.GOOGLE_CLIENT_SECRET && f.get('refresh_token') === CLIENT.GOOGLE_REFRESH_TOKEN;
      return ok ? json(res, 200, { access_token: TOKEN, expires_in: 3599, token_type: 'Bearer', scope: 'readonly' })
        : json(res, 400, { error: 'invalid_grant', error_description: 'Bad Request' });
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return gerr(res, 401, 'UNAUTHENTICATED', 'authError');
    let m;
    if ((m = /^\/v1\/documents\/([^/]+)$/.exec(url.pathname))) {
      const d = store.docs.get(decodeURIComponent(m[1]));
      if (!d) return gerr(res, 404, 'NOT_FOUND', 'notFound');
      return json(res, 200, url.searchParams.get('fields') === 'documentId,revisionId' ? { documentId: d.documentId, revisionId: d.revisionId } : d);
    }
    if ((m = /^\/v4\/spreadsheets\/([^/]+)\/values\/(.+)$/.exec(url.pathname))) {
      const s = store.sheets.get(decodeURIComponent(m[1]));
      return s ? json(res, 200, { range: decodeURIComponent(m[2]), majorDimension: 'ROWS', values: s.values }) : gerr(res, 404, 'NOT_FOUND', 'notFound');
    }
    if ((m = /^\/v4\/spreadsheets\/([^/]+)$/.exec(url.pathname))) {
      const s = store.sheets.get(decodeURIComponent(m[1]));
      return s ? json(res, 200, { properties: s.properties }) : gerr(res, 404, 'NOT_FOUND', 'notFound');
    }
    gerr(res, 404, 'NOT_FOUND', 'notFound');
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
export const ENV = { ...CLIENT, KIF_GOOGLE_ROOT_URL: base + '/', KIF_GOOGLE_TOKEN_URL: base + '/token' };
export const close = () => server.close();
