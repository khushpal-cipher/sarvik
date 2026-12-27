// A person's own MCP servers (streamable HTTP, spec 2025-06-18), used in the chat through x-kif-tools: mcp. The gateway calls
// an address somebody typed in, so it only goes out over https to public addresses, checked on the connection itself, and
// follows no redirect. KIF_MCP_LOCAL=1 also allows http and private addresses, for servers on the gateway's own network.
// shortcut: a server that wants an OAuth sign-in cannot be connected, only one that takes a fixed token or none.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { db } from './db.js';
import { teamId } from './ledger.js';
import { sealed, unsealed, canSeal } from './secrets.js';

db.exec(`create table if not exists mcp_servers (id integer primary key, team text not null, owner text not null, key_id text not null, person_id text,
  name text not null, url text not null, sealed text, tools text not null, created integer not null, unique (owner, name));`);

const MAX_SERVERS = 10, MAX_TOOLS = 50, MAX_BYTES = 2 * 1024 * 1024, TIMEOUT = 30_000;
const bad = (status, message, code = 'invalid_request') => Object.assign(new Error(message), { status, code });
const owner = a => a.personId ?? 'k_' + a.keyId, local = () => process.env.KIF_MCP_LOCAL === '1';

const inside = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) inside.addSubnet(ip, bits, 'ipv4');
// only 2000::/3 is public, and 2002::/16 and 2001::/32 carry an IPv4 address inside
const publicV6 = new net.BlockList(); publicV6.addSubnet('2000::', 3, 'ipv6');
const tunnel = new net.BlockList(); tunnel.addSubnet('2002::', 16, 'ipv6'); tunnel.addSubnet('2001::', 32, 'ipv6');
export const isPublic = ip => net.isIPv4(ip) ? !inside.check(ip, 'ipv4') : net.isIPv6(ip) && publicV6.check(ip, 'ipv6') && !tunnel.check(ip, 'ipv6');
// the address that is checked is the address that is connected to
const lookup = (host, o, cb) => dns.lookup(host, { ...o, all: true }, (e, list) => {
  if (e) return cb(e);
  if (!local() && !list.every(x => isPublic(x.address))) return cb(bad(400, `${host} is not a public address`));
  o.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
});

function address(text) {
  let u;
  try { u = new URL(text); } catch { throw bad(400, '"url" must be a full address, such as https://example.com/mcp'); }
  const ip = u.hostname.replace(/^\[|\]$/g, '');
  if (u.username || u.password) throw bad(400, 'put the token in "token", not in the address');
  if (u.protocol !== 'https:' && !(local() && u.protocol === 'http:')) throw bad(400, 'an MCP server needs an https address');
  if (!local() && net.isIP(ip) && !isPublic(ip)) throw bad(400, `${ip} is not a public address`);
  u.hash = '';
  return u;
}

// One JSON-RPC message out, the matching answer back, as JSON or as an event stream
function post(server, msg, session) {
  const u = address(server.url), body = JSON.stringify(msg);
  return new Promise((resolve, reject) => {
    const fail = why => reject(bad(502, `the MCP server ${server.name} ${why}`, 'upstream_unavailable'));
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', lookup, signal: AbortSignal.timeout(TIMEOUT),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(body), 'mcp-protocol-version': '2025-06-18',
        ...(server.token && { authorization: 'Bearer ' + server.token }), ...(session && { 'mcp-session-id': session }) } }, res => {
      const id = res.headers['mcp-session-id'], stream = /text\/event-stream/.test(res.headers['content-type'] ?? ''); let text = '';
      const answer = m => m && m.id === msg.id && (m.result !== undefined || m.error) && (resolve({ session: id ?? session, ...m }), req.destroy(), true);
      if (res.statusCode === 401 || res.statusCode === 403) { req.destroy(); return fail('refused the token, or wants a sign-in this gateway cannot do'); }
      if (res.statusCode >= 300) { req.destroy(); return fail(`answered ${res.statusCode}`); }
      if (msg.id === undefined) { req.destroy(); return resolve({ session: id ?? session }); }
      res.setEncoding('utf8');
      res.on('data', d => {
        text += d;
        if (text.length > MAX_BYTES) { req.destroy(); return fail('sent more than 2 MB'); }
        if (stream) for (let m; (m = /\r?\n\r?\n/.exec(text));) {
          const event = text.slice(0, m.index); text = text.slice(m.index + m[0].length);
          const data = event.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
          try { if (data && answer(JSON.parse(data))) return; } catch { /* not a message for us */ }
        }
      });
      res.on('end', () => { try { if (!stream && answer(JSON.parse(text))) return; } catch { /* said below */ } fail('did not answer in the way MCP asks for'); });
      res.on('error', () => fail('broke the connection'));
    });
    req.on('error', e => (e.status ? reject(e) : fail(e.name === 'TimeoutError' ? 'took more than 30 seconds' : 'could not be reached')));
    req.end(body);
  });
}
async function talk(server, method, params) {
  const hello = await post(server, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gateway', version: '1' } } });
  if (hello.error) throw bad(502, `the MCP server ${server.name} refused: ${String(hello.error.message).slice(0, 200)}`, 'upstream_unavailable');
  await post(server, { jsonrpc: '2.0', method: 'notifications/initialized' }, hello.session);
  const r = await post(server, { jsonrpc: '2.0', id: 2, method, params }, hello.session);
  if (r.error) throw bad(502, `the MCP server ${server.name} said: ${String(r.error.message).slice(0, 500)}`, 'upstream_unavailable');
  return r.result;
}

const label = (o, name) => ['mcp', o, name];
const row = r => ({ name: r.name, url: r.url, tools: JSON.parse(r.tools), has_token: !!r.sealed, created: new Date(r.created).toISOString() });
const rows = a => db.prepare('select * from mcp_servers where owner=? order by name').all(owner(a));
export const listServers = a => rows(a).map(r => ({ ...row(r), tools: row(r).tools.map(({ inputSchema, ...t }) => t) }));
export const serversOf = a => rows(a).map(r => {
  let token = null, locked = false;
  try { token = r.sealed && unsealed(label(r.owner, r.name), r.sealed); } catch { locked = true; } // another KIF_SECRET_KEY, or none
  return { ...row(r), token, locked };
});

// Connects, reads the tools, and keeps them. On: the ones the server marks as only reading, or exactly the ones named in "tools".
export async function saveServer(a, name, { url, token, tools } = {}) {
  if (a.noStore) throw bad(403, 'this key stores nothing (no-store)', 'permission_denied');
  if (!/^[a-z0-9][a-z0-9-]{0,19}$/.test(name)) throw bad(400, 'the name of a server is 1 to 20 small letters, digits or -');
  if (token != null && (typeof token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token))) throw bad(400, '"token" is up to 4,096 characters without spaces');
  if (token && !canSeal()) throw bad(403, 'KIF_SECRET_KEY is not set on the gateway, so a token cannot be stored');
  if (tools != null && (!Array.isArray(tools) || tools.some(t => typeof t !== 'string'))) throw bad(400, '"tools" is a list of tool names');
  const have = rows(a);
  const old = have.find(r => r.name === name);
  if (url == null && token == null && old && tools) { // only which tools are on: nothing to connect to
    const list = JSON.parse(old.tools), unknown = tools.filter(t => !list.some(u => u.name === t));
    if (unknown.length) throw bad(400, `${name} has no tool called ${unknown.join(', ').slice(0, 300)}`);
    db.prepare('update mcp_servers set tools=? where id=?').run(JSON.stringify(list.map(t => ({ ...t, on: tools.includes(t.name) }))), old.id);
    return listServers(a).find(s => s.name === name);
  }
  if (have.length >= MAX_SERVERS && !old) throw bad(429, `${MAX_SERVERS} servers are the most one person can connect`, 'quota_exceeded');
  const server = { name, url: address(url).href, token }, found = (await talk(server, 'tools/list', {})).tools;
  if (!Array.isArray(found)) throw bad(502, `the MCP server ${name} gave no list of tools`, 'upstream_unavailable');
  const usable = found.filter(t => typeof t?.name === 'string' && /^[\w-]+$/.test(t.name) && `${name}__${t.name}`.length <= 64).slice(0, MAX_TOOLS);
  const unknown = (tools ?? []).filter(t => !usable.some(u => u.name === t));
  if (unknown.length) throw bad(400, `${name} has no tool called ${unknown.join(', ').slice(0, 300)}. It has: ${usable.map(t => t.name).join(', ').slice(0, 2000)}`);
  const kept = usable.map(t => ({ name: t.name, description: String(t.description ?? '').slice(0, 1000), inputSchema: t.inputSchema?.type === 'object' ? t.inputSchema : { type: 'object', properties: {} },
    reads_only: t.annotations?.readOnlyHint === true, on: tools ? tools.includes(t.name) : t.annotations?.readOnlyHint === true }));
  const text = JSON.stringify(kept);
  if (text.length > 200_000) throw bad(413, `the list of tools of ${name} is too long to keep`, 'payload_too_large');
  db.prepare('delete from mcp_servers where owner=? and name=?').run(owner(a), name);
  db.prepare('insert into mcp_servers (team, owner, key_id, person_id, name, url, sealed, tools, created) values (?,?,?,?,?,?,?,?,?)')
    .run(teamId(a.team), owner(a), a.keyId, a.personId ?? null, name, server.url, token ? sealed(label(owner(a), name), token) : null, text, Date.now());
  return listServers(a).find(s => s.name === name);
}
export function dropServer(a, name) {
  if (!db.prepare('delete from mcp_servers where owner=? and name=?').run(owner(a), name).changes) throw bad(404, `you have no MCP server called "${name}"`, 'not_found');
  return { name, removed: true };
}

export async function callRemote(server, tool, args) {
  if (server.locked) throw bad(502, `the token of ${server.name} cannot be opened: connect it again`, 'upstream_unavailable');
  const r = await talk(server, 'tools/call', { name: tool, arguments: args }), parts = Array.isArray(r?.content) ? r.content : [];
  const text = parts.map(p => (p.type === 'text' ? p.text : `(a ${p.type} the chat cannot show)`)).join('\n') || JSON.stringify(r?.structuredContent ?? null);
  if (r?.isError) throw bad(502, text, 'upstream_unavailable');
  return text;
}
