// The chat page's request and reply handling. A module of its own so the test suite runs the same code the page runs.

export const isAuto = model => /\/auto$/.test(model);

// The gateway's own header names (x-<slug>-*) and body key (<slug>). The page passes its slug in (the name lives only
// in src/brand.js), so the page never leans on the old names the compatibility layer still accepts.
let slug = null;
export const useSlug = s => { slug = s; };
const X = n => { if (!slug) throw new Error('call useSlug(<slug>) first'); return `x-${slug}-${n}`; };

// The page streams only a pinned model with the quality gate off. An Auto reply is asked for whole, so the whole
// answer is checked, and can still move to a stronger model, before the page shows any of it.
// files: the upload sources attached in this chat; docs: also every ingested source ("*").
export function request({ key, model, messages, chatId, docs = false, stream = false, files = [] }) {
  const raw = stream && !isAuto(model), sources = [...(docs ? ['*'] : []), ...files].join(',');
  return { raw, init: { method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', [X('tags')]: 'feature=' + chatId,
      [X('data-version')]: 'chat', [X('summary')]: chatId, ...(sources && { [X('sources')]: sources }), ...(raw && { [X('gate')]: 'off' }) },
    // meta is the page's own note on a reply (model, cost), saved with the chat but never sent to the model
    body: JSON.stringify({ model, messages: messages.map(({ meta, ...m }) => m), ...(raw && { stream: true }) }) } };
}

// Reads a successful reply either way. Buffered: one JSON body. Raw: the model's own deltas, handed to onDelta as they
// arrive, then the last chunk's usage and metadata (an error event if the upstream stopped mid-stream).
// summarised: how many old messages went to the model as a summary. Returns { summarised, mode, text, error, cost, model, cache, costByTag, sources, withdrawn }.
export async function readReply(r, onDelta = () => {}) {
  const h = n => r.headers.get(n);
  const common = { id: h('x-request-id'), summarised: Number(h(X('summary')) ?? 0), model: h(X('model')), sources: JSON.parse(h(X('sources-used')) || '[]'), withdrawn: JSON.parse(h(X('withdrawn')) || '[]') };
  if (h(X('stream')) !== 'raw') {
    const b = await r.json();
    return { ...common, mode: 'buffered', text: b.choices?.[0]?.message?.content ?? '', error: null, cost: Number(h(X('cost-usd'))),
      cache: h(X('cache')) === 'hit' ? h(X('cache-kind')) : null, costByTag: JSON.parse(h(X('cost-by-tag')) || '{}') };
  }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let text = '', tail = null, error = null, buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const data = buf.slice(0, i).replace(/^data: /, ''); buf = buf.slice(i + 2);
      if (data === '[DONE]' || data[0] === ':') continue; // a comment only says the connection is alive
      const c = JSON.parse(data);
      if (c.error) { error = c.error.message; tail = c; continue; }
      const d = c.choices?.[0]?.delta?.content;
      if (d) { text += d; onDelta(d, text); }
      if (c.usage) tail = c;
    }
  }
  const k = tail?.[slug] ?? {};
  return { ...common, model: k.served_by?.model ?? common.model, mode: 'raw', text, error, cost: tail?.usage?.cost ?? k.cost_usd ?? null, cache: null, costByTag: k.cost_by_tag ?? {} };
}

// A mark on an answer: good or not. Returns the gateway's JSON, or { error }.
export async function mark({ key, id, good, base = '' }) {
  const r = await fetch(base + '/v1/feedback', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ request_id: id, good }) });
  const b = await r.json().catch(() => ({}));
  return r.ok ? b : { error: b.error?.message || 'the gateway answered ' + r.status };
}

// Attach a file to a chat: the gateway extracts its text and ingests it as a source of that chat. The size limit is
// checked here first so a large file is refused without being sent. Returns the gateway's JSON, or { error }.
export const MAX_UPLOAD_BYTES = 256 * 1024;
const toBase64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
export async function attach({ key, chatId, name, bytes, base = '' }) {
  if (bytes.length > MAX_UPLOAD_BYTES) return { error: `"${name}" is ${bytes.length} bytes; the limit is ${MAX_UPLOAD_BYTES} bytes (256 KB)` };
  const r = await fetch(base + '/api/chat/files', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ chat: chatId, name, data: toBase64(bytes) }) });
  const j = await r.json().catch(() => ({}));
  return r.ok ? j : { error: j.error?.message ?? `upload failed (${r.status})`, status: r.status };
}

// Saved chats (one row per chat in the ledger file). save() creates the chat on its first call and updates it after.
const api = async (key, path, init = {}, base = '') => {
  const r = await fetch(base + path, { ...init, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...init.headers } });
  const j = await r.json().catch(() => ({}));
  return r.ok ? j : { error: j.error?.message ?? `request failed (${r.status})`, status: r.status };
};
export const saveChat = ({ key, chatId, messages, files = [], base }) => api(key, '/api/chats/' + encodeURIComponent(chatId), { method: 'PUT', body: JSON.stringify({ messages, files }) }, base);
export const listChats = ({ key, base }) => api(key, '/api/chats', {}, base);
export const openChat = ({ key, chatId, base }) => api(key, '/api/chats/' + encodeURIComponent(chatId), {}, base);
