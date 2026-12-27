// Zero-dependency MCP server logic: JSON-RPC 2.0 messages in, responses out. Transports: stdio in scripts/kif-mcp.mjs,
// streamable HTTP at POST /mcp in server.js (ctx.chat runs `ask` under the caller's key; ctx.allow limits the tools).
import { report, render, costByTag, sinceMs } from './status.js';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { NAME, SLUG, DB_FILE, MODEL_PREFIX } from './brand.js';
import { OWN, runOwn, searchOn } from './tools/own.js';

const PROTOCOL = '2025-06-18';
const since = { type: 'string', description: 'Window such as 1h, 24h or 7d. Default: everything.' };
const scope = { type: 'string', enum: ['own', 'team', 'all'], description: 'Whose calls: own (default), team (needs the right usage:team) or all (needs admin).' };
// These read the ledger under the rights of the key that asks.
export const OWN_TOOLS = ['call_usage', 'why_model', 'usage_summary'];
// These make or read a document. They need chat, the right that also covers files and saved chats.
export const MAKE_TOOLS = ['make_pdf', 'make_slides', 'read_pdf'];
// What a person keeps here, is connected to and has set (tools/own.js). They need chat too.
export const KEPT_TOOLS = OWN.map(t => t.name);
const DOC_TEXT = 'Markdown, 200,000 characters at most. A chart is a block that starts with ```chart, ends with ``` and holds JSON: {"type": "bar", "title": "Spend", "labels": ["Jan", "Feb"], "series": [{"name": "Paid", "values": [3, 2]}]}. "type" is bar, line or pie.';
export const TOOLS = [
  { name: 'ask', description: `Ask the ${NAME} gateway. Returns the answer, then the ${NAME} metadata (model, rule, cache, cost, saving).`,
    inputSchema: { type: 'object', required: ['prompt'], properties: {
      prompt: { type: 'string' },
      task: { type: 'string', description: 'code, json, agent_step or text; picks the model from task-policy.json' },
      data_version: { type: 'string', description: 'Version of the data behind the answer; set it to let the cache answer repeats' } } } },
  { name: 'make_pdf', description: 'Make a PDF from Markdown: headings, lists, tables, quotes, code and charts. Returns a link that works for 15 minutes and needs the same key.',
    inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string', description: DOC_TEXT }, title: { type: 'string', description: 'Title and file name. Default: the first heading.' } } } },
  { name: 'make_slides', description: 'Make a slide deck (.pptx, for PowerPoint, Keynote or Google Slides) from Markdown: each # or ## heading, or a --- line, starts a slide. Returns a link that works for 15 minutes and needs the same key.',
    inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string', description: DOC_TEXT }, title: { type: 'string', description: 'Title slide and file name. Default: the first heading.' } } } },
  { name: 'read_pdf', description: 'The text of a PDF, page by page. Up to 5 MB and 200 pages. A scanned page has no text in the file; set scans to have a model read its picture.',
    inputSchema: { type: 'object', properties: { data: { type: 'string', description: 'The PDF, base64.' }, path: { type: 'string', description: 'A PDF on this machine, in place of data. Only when this server runs as a local process.' },
      pages: { type: 'string', description: 'Which pages, such as 1-3,7. Default: all.' },
      scans: { type: 'boolean', description: 'Send scanned pages, 10 at most, to a model that reads images. Each is a normal request with a cost. Default: false.' } } } },
  ...OWN.map(({ group, ...t }) => t),
  { name: 'whoami', description: 'Which key this is: its team, person and rights, and what it has spent and has left this month.', inputSchema: { type: 'object', properties: {} } },
  { name: 'call_usage', description: 'The latest calls, one by one: model, tokens, cost, session and request id.',
    inputSchema: { type: 'object', properties: { since, scope, limit: { type: 'integer', description: 'How many, 1 to 200. Default 20.' }, before: { type: 'integer', description: 'The "next" of the page before.' },
      session: { type: 'string' }, tag: { type: 'string', description: 'key=value, such as pr=431' } } } },
  { name: 'why_model', description: 'Why one earlier call went to the model it did: the rule in words, what was tried and what each try cost.',
    inputSchema: { type: 'object', required: ['request_id'], properties: { request_id: { type: 'string', description: 'The x-request-id of the answer, or request_id from call_usage' }, scope } } },
  { name: 'usage_summary', description: 'Totals for a window, and the same by model, day and tag. Spend that no check called correct is shown next to the total.',
    inputSchema: { type: 'object', properties: { since, scope } } },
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

// stdio: no gateway to hold a link, so the document goes into the folder the client started this process in. Never over a file that is there.
async function saveHere({ title, ext, body }) {
  const { writeFileSync } = await import('node:fs'), { resolve } = await import('node:path'), { fileName } = await import('./made.js');
  const name = fileName(title, ext);
  for (let i = 0; ; i++) {
    const path = resolve(i ? name.replace(/(\.\w+)$/, `-${i}$1`) : name);
    try { writeFileSync(path, body, { flag: 'wx' }); return { name, path, bytes: body.length }; } catch (e) { if (e.code !== 'EEXIST' || i > 99) throw e; }
  }
}

async function readPdfTool(a, local, chat) {
  const { readPdf, asText, MAX_PDF_BYTES } = await import('./tools/readpdf.js'), bad = m => Object.assign(new Error(m), { rpc: -32602 });
  if (a.path != null && !local) throw bad('path works only when this server runs as a local process: send the file in data');
  let bytes;
  if (typeof a.path === 'string') {
    const { readFileSync, statSync } = await import('node:fs');
    if (!statSync(a.path).isFile() || statSync(a.path).size > MAX_PDF_BYTES) throw new Error(`not a file of ${MAX_PDF_BYTES} bytes (5 MB) or less: ${a.path}`);
    bytes = readFileSync(a.path);
  } else { if (typeof a.data !== 'string' || !a.data) throw bad('data is required'); bytes = Buffer.from(a.data, 'base64'); }
  const { pages } = readPdf(bytes), want = a.pages == null ? undefined : new Set();
  for (const part of want ? String(a.pages).split(',') : []) {
    const [, from, to = from] = /^\s*(\d{1,4})\s*(?:-\s*(\d{1,4})\s*)?$/.exec(part) ?? []; // "3" or "2-5"
    if (!from || +from < 1 || +to < +from || +to > pages.length) throw bad(`pages must be like 1-3,7 and the file has ${pages.length}`);
    for (let i = +from; i <= +to; i++) want.add(i - 1);
  }
  if (a.scans !== true) return asText(pages, want);
  const { readScans } = await import('./tools/scans.js'), did = await readScans(pages, b => chat({ ...b, model: MODEL_PREFIX + 'auto' }, {}), want);
  return `${asText(pages, want)}\n\n(${did.read} scanned page(s) read by a model, cost $${did.cost_usd.toFixed(6)})`;
}

async function call(name, a = {}, ctx = {}) {
  if (ctx.allow && !ctx.allow.includes(name)) throw Object.assign(new Error(['ask', ...MAKE_TOOLS, ...KEPT_TOOLS].includes(name) ? 'this key does not have the right "chat"'
    : OWN_TOOLS.includes(name) ? 'this key does not have the right "usage:own"' : `tool "${name}" reads the whole ledger: over HTTP it needs the admin key (x-admin-key)`), { rpc: -32602 });
  if (name === 'ask') {
    if (typeof a.prompt !== 'string' || !a.prompt) throw Object.assign(new Error('prompt is required'), { rpc: -32602 });
    const r = await (ctx.chat ?? localChat)({ model: MODEL_PREFIX + 'auto', messages: [{ role: 'user', content: a.prompt }] },
      { task: a.task, dataVersion: a.data_version });
    if (r.status !== 200) return { ...text(`${r.body.error.code}: ${r.body.error.message}`), isError: true };
    return { content: [{ type: 'text', text: r.body.choices[0].message.content ?? '' },
      { type: 'text', text: 'kif: ' + JSON.stringify(r.kif) }] };
  }
  if (name === 'read_pdf') return text(await readPdfTool(a, !ctx.allow, ctx.chat ?? localChat));
  if (MAKE_TOOLS.includes(name)) {
    if (typeof a.text !== 'string' || !a.text) throw Object.assign(new Error('text is required'), { rpc: -32602 });
    const { MAKERS } = await import('./tools/make.js'), ext = name === 'make_pdf' ? 'pdf' : 'pptx';
    const d = MAKERS[ext](a.text, { title: a.title, strict: true }), kept = await (ctx.keep ?? saveHere)({ title: d.title, ext, body: d.body });
    return text([kept.url ? `${kept.name}, ${d.pages} ${ext === 'pdf' ? 'page' : 'slide'}(s), ${kept.bytes} bytes: ${kept.url}\nThe link works until ${kept.expires_at}, and only with the key that made it: curl -H "Authorization: Bearer <key>" -o ${kept.name} ${kept.url}` : `${kept.name}, ${d.pages} ${ext === 'pdf' ? 'page' : 'slide'}(s), saved as ${kept.path}`, ...(d.missing ? [d.missing] : [])].join('\n'));
  }
  // stdio: a local process with no key keeps its things as itself
  if (KEPT_TOOLS.includes(name)) return text(JSON.stringify(await runOwn(name, a, ctx.reader ?? { team: 'mcp', keyId: 'mcp', scopes: ['admin'], door: 'mcp' }), null, 1));
  if (name === 'whoami') return text(JSON.stringify(ctx.whoami ? ctx.whoami() : { local: true, ledger: dbPath(), scopes: ['admin'], note: 'a local process without a key: it reads the whole ledger file' }, null, 1));
  if (OWN_TOOLS.includes(name)) {
    if (!ctx.reader && !existsSync(dbPath())) return text('No ledger yet: no requests recorded.');
    const usage = await import('./usage.js'), reader = ctx.reader ?? { scopes: ['admin'] }; // stdio: the file is already open to whoever runs this
    const q = Object.fromEntries(Object.entries(a).filter(([k, v]) => ['since', 'scope', 'limit', 'before', 'session', 'tag'].includes(k) && v != null).map(([k, v]) => [k, String(v)]));
    if (name === 'why_model' && typeof a.request_id !== 'string') throw Object.assign(new Error('request_id is required'), { rpc: -32602 });
    return text(JSON.stringify(name === 'call_usage' ? usage.calls(reader, { limit: '20', ...q }) : name === 'why_model' ? usage.one(reader, a.request_id, { scope: q.scope }) : usage.summary(reader, q), null, 1));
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
    case 'tools/list': return reply({ tools: TOOLS.filter(t => (!ctx.allow || ctx.allow.includes(t.name)) && (t.name !== 'web_search' || searchOn())) });
    case 'tools/call':
      try { return reply(await call(msg.params?.name, msg.params?.arguments, ctx)); }
      catch (e) { return e.rpc ? error(e.rpc, e.message) : reply({ ...text(e.message), isError: true }); }
    default: return error(-32601, `method not found: ${msg.method}`);
  }
}
