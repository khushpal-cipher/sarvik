// Reads a ChatGPT or Claude data export in the browser, so only the words of the chats are sent to the gateway: no
// pictures, no account details. Checked against made-up files in the two published shapes, see test/chat-import.test.js.
import { sendImport } from './chat-send.js';

const when = t => { const ms = typeof t === 'number' ? t * 1000 : Date.parse(t); return Number.isFinite(ms) ? Math.round(ms) : undefined; };
// Several messages in a row from one side (an answer around a tool call) become one
const joined = list => list.reduce((out, m) => {
  const content = m.content.trim(); if (!content) return out;
  if (out.at(-1)?.role === m.role) out.at(-1).content += '\n\n' + content; else out.push({ role: m.role, content });
  return out;
}, []);

// ChatGPT keeps a tree, one branch for each edit: the branch that was open last is the chat
function fromChatGPT(c) {
  const map = c.mapping, path = [], seen = new Set();
  let id = map[c.current_node] ? c.current_node : Object.keys(map).findLast(k => !map[k].children?.length);
  for (; id && map[id] && !seen.has(id); id = map[id].parent) { seen.add(id); path.unshift(map[id].message); }
  const messages = path.filter(m => m && ['user', 'assistant'].includes(m.author?.role) && ['text', 'multimodal_text'].includes(m.content?.content_type)
    && (m.recipient ?? 'all') === 'all' && !m.metadata?.is_visually_hidden_from_conversation)
    .map(m => ({ role: m.author.role, content: (m.content.parts ?? []).map(p => typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '[a picture or a file, not imported]').join('\n') }));
  return { from: 'chatgpt', id: c.conversation_id ?? c.id, title: c.title, created: when(c.create_time), updated: when(c.update_time ?? c.create_time), messages: joined(messages) };
}
function fromClaude(c) {
  const messages = c.chat_messages.filter(m => ['human', 'assistant'].includes(m.sender)).map(m => {
    const text = (m.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n\n') || m.text || '';
    const names = [...(m.attachments ?? []), ...(m.files ?? [])].map(f => f.file_name).filter(Boolean);
    return { role: m.sender === 'human' ? 'user' : 'assistant', content: text + names.map(n => `\n[file ${n}, not imported]`).join('') };
  });
  return { from: 'claude', id: c.uuid, title: c.name, created: when(c.created_at), updated: when(c.updated_at ?? c.created_at), messages: joined(messages) };
}
// text of one file -> the chats in it. Throws a sentence for the page when it is not such a file.
export function readExport(text) {
  let list; try { list = JSON.parse(text); } catch { throw new Error('this is not a JSON file. Unzip the export first and choose conversations.json'); }
  if (!Array.isArray(list)) list = list?.conversations;
  const chats = (Array.isArray(list) ? list : []).flatMap(c => c?.mapping && typeof c.mapping === 'object' ? [fromChatGPT(c)] : Array.isArray(c?.chat_messages) ? [fromClaude(c)] : []);
  if (!chats.length) throw new Error('no ChatGPT or Claude chats were found in it. The file is called conversations.json, or conversations-000.json and so on');
  return chats.filter(c => c.id && c.messages.length);
}

// Sends them in batches the gateway accepts. Returns { added, known, too_long } or { error } with what was done so far.
const BATCH = 4_000_000;
export async function importChats({ key, chats, base, onProgress = () => {} }) {
  const sum = { added: 0, known: 0, too_long: 0 }; let batch = [], size = 0, sent = 0;
  const flush = async () => {
    if (!batch.length) return;
    const r = await sendImport({ key, chats: batch, base }); if (r.error) throw r;
    for (const k in sum) sum[k] += r[k];
    sent += batch.length; onProgress(sent, chats.length); batch = []; size = 0;
  };
  try {
    for (const c of chats) {
      const n = new Blob([JSON.stringify(c)]).size;
      if (n > BATCH) { sum.too_long++; continue; }
      if (size + n > BATCH || batch.length === 200) await flush();
      batch.push(c); size += n;
    }
    await flush(); return sum;
  } catch (e) { return { ...sum, error: e.error ?? 'could not reach the gateway' }; }
}
