// Zero-dependency MCP server logic: JSON-RPC 2.0 messages in, responses out. Transports: stdio in scripts/kif-mcp.mjs,
// streamable HTTP at POST /mcp in server.js (ctx.chat runs `ask` under the caller's key; ctx.allow limits the tools).
import { report, render, costByTag, sinceMs } from './status.js';
import { DatabaseSync } from 'node:sqlite';
import { NAME, SLUG, DB_FILE, MODEL_PREFIX } from './brand.js';

const PROTOCOL = '2025-06-18';
const since = { type: 'string', description: 'Window such as 1h, 24h or 7d. Default: everything.' };
export const TOOLS = [
  { name: 'ask', description: `Ask the ${NAME} gateway. Returns the answer, then the ${NAME} metadata (model, rule, cache, cost, saving).`,
    inputSchema: { type: 'object', required: ['prompt'], properties: {
      prompt: { type: 'string' },
      task: { type: 'string', description: 'code, json, agent_step or text; picks the model from task-policy.json' },
      data_version: { type: 'string', description: 'Version of the data behind the answer; set it to let the cache answer repeats' } } } },
  { name: 'status', description: 'Savings, cache hit rate, escalation rate and request count for a window.',
    inputSchema: { type: 'object', properties: { since } } },
  { name: 'cost_by_tag', description: 'Spend and savings grouped by pr, ticket, feature and task.',
    inputSchema: { type: 'object', properties: { since } } },
];

const dbPath = () => process.env.KIF_DB || DB_FILE;
const text = s => ({ content: [{ type: 'text', text: s }] });
const window = a => {
  const s = a.since ? sinceMs(a.since) : 0;
  if (s === null) throw Object.assign(new Error('since takes a number and s, m, h or d, e.g. 24h'), { rpc: -32602 });
  return s;
};

// stdio: a local process with no gateway key, recorded as team "mcp"
async function localChat(body, x) {
  const { handleChat } = await import('./pipeline.js'); // opens the ledger read-write only when asked
  const { resolveTags } = await import('./tagging.js');
  return handleChat(body, { team: 'mcp', keyId: 'mcp', door: 'mcp', tags: await resolveTags({ cwd: process.cwd() }), ...x });
}

async function call(name, a = {}, ctx = {}) {
  if (ctx.allow && !ctx.allow.includes(name)) throw Object.assign(new Error(name === 'ask' ? 'this key does not have the right "chat"'
    : `tool "${name}" reads the whole ledger: over HTTP it needs the admin key (x-admin-key)`), { rpc: -32602 });
  if (name === 'ask') {
    if (typeof a.prompt !== 'string' || !a.prompt) throw Object.assign(new Error('prompt is required'), { rpc: -32602 });
    const r = await (ctx.chat ?? localChat)({ model: MODEL_PREFIX + 'auto', messages: [{ role: 'user', content: a.prompt }] },
      { task: a.task, dataVersion: a.data_version });
    if (r.status !== 200) return { ...text(`${r.body.error.code}: ${r.body.error.message}`), isError: true };
    return { content: [{ type: 'text', text: r.body.choices[0].message.content ?? '' },
      { type: 'text', text: 'kif: ' + JSON.stringify(r.kif) }] };
  }
  if (name === 'status') {
    let d;
    try { d = report(dbPath(), { since: window(a) }); } catch (e) { if (e.rpc) throw e; return text('No ledger yet: no requests recorded.'); }
    return text(render(d, { oneline: true }) + `\nmodel mix: ${d.models.map(m => `${m.model} ${m.share_pct}%`).join(', ') || 'none'}`);
  }
  if (name === 'cost_by_tag') {
    const s = window(a);
    let rows;
    try {
      const db = new DatabaseSync(dbPath(), { readOnly: true });
      try { rows = costByTag(db, { since: s }); } finally { db.close(); }
    } catch { return text('No ledger yet: no requests recorded.'); }
    if (!rows.length) return text('No pr, ticket, feature or task tags in this window.');
    return text(rows.map(r => `${r.tag}  ${r.requests} req  cost $${r.cost_usd.toFixed(6)}  unchecked $${r.unchecked_usd.toFixed(6)}  saved on answers checked correct $${r.saved_usd.toFixed(6)}`).join('\n'));
  }
  throw Object.assign(new Error(`unknown tool "${name}"`), { rpc: -32602 });
}

// One JSON-RPC message -> one response object, or null for a notification.
export async function handle(msg, ctx = {}) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const error = (code, message) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });
  if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'invalid request');
  if (msg.id === undefined) return null; // notifications (initialized, cancelled) need no answer
  switch (msg.method) {
    case 'initialize': return reply({ protocolVersion: msg.params?.protocolVersion ?? PROTOCOL,
      capabilities: { tools: {} }, serverInfo: { name: SLUG, title: NAME, version: '0.2.0' } });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: ctx.allow ? TOOLS.filter(t => ctx.allow.includes(t.name)) : TOOLS });
    case 'tools/call':
      try { return reply(await call(msg.params?.name, msg.params?.arguments, ctx)); }
      catch (e) { return e.rpc ? error(e.rpc, e.message) : reply({ ...text(e.message), isError: true }); }
    default: return error(-32601, `method not found: ${msg.method}`);
  }
}
