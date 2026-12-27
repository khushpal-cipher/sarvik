import { randomUUID } from 'node:crypto';
import { withAliases } from './brand.js';
import { REFUSED } from './gates.js';
import { NATIVE } from './upstream-anthropic.js';

const text = c => typeof c === 'string' ? c : (c ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
const imageUrl = s => s.type === 'base64' ? `data:${s.media_type};base64,${s.data}` : s.url;

// Tools with no input_schema run on the vendor's own servers (web_search_*, code_execution_*, ...): the gateway has
// none of them. Returns the names left out; throws when the request cannot do without one.
export function droppedTools(b) {
  const bad = (code, message) => Object.assign(new Error(message), { status: 400, code, param: 'tools' });
  const tools = Array.isArray(b.tools) ? b.tools : [], hosted = tools.filter(t => !t.input_schema), names = hosted.map(t => String(t.name ?? t.type));
  if (hosted.some(t => /^web_fetch/.test(t.type))) throw bad('web_fetch_unsupported', 'web fetch is not available here: send the page text yourself or use a client tool');
  const tc = b.tool_choice;
  if (tc?.type === 'tool' && names.includes(tc.name) || tc?.type === 'any' && tools.length && hosted.length === tools.length)
    throw bad('hosted_tool_unsupported', `this request must call ${names.join(', ')}, which runs on the vendor's servers and is not available here: use a client tool`);
  return names;
}

// Anthropic Messages body -> OpenAI chat body. thinking/redacted_thinking blocks and unknown fields are dropped.
export function toOpenAI(b) {
  const messages = [];
  const sys = text(b.system);
  if (sys) messages.push({ role: 'system', content: sys });
  for (const m of b.messages ?? []) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content ?? [];
    if (m.role === 'assistant') {
      const tool_calls = blocks.filter(x => x.type === 'tool_use').map(x =>
        ({ id: x.id, type: 'function', function: { name: x.name, arguments: JSON.stringify(x.input ?? {}) } }));
      const content = text(blocks);
      if (content || tool_calls.length) messages.push({ role: 'assistant', content: content || null, ...(tool_calls.length && { tool_calls }) });
      continue;
    }
    // tool results first: OpenAI requires them right after the assistant message that made the calls
    for (const x of blocks.filter(x => x.type === 'tool_result'))
      messages.push({ role: 'tool', tool_call_id: x.tool_use_id, content: (x.is_error ? 'Error: ' : '') + text(x.content) });
    const rest = blocks.filter(x => x.type === 'text' || x.type === 'image');
    if (!rest.length) continue;
    messages.push({ role: m.role, content: rest.some(x => x.type === 'image')
      ? rest.map(x => x.type === 'image' ? { type: 'image_url', image_url: { url: imageUrl(x.source) } } : { type: 'text', text: x.text })
      : text(rest) });
  }
  const out = { model: b.model, messages };
  const tools = (b.tools ?? []).filter(t => t.input_schema) // server tools (web_search etc.) have a type and no schema
    .map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  if (tools.length) {
    out.tools = tools;
    const tc = b.tool_choice;
    if (tc) out.tool_choice = { auto: 'auto', any: 'required', none: 'none' }[tc.type]
      ?? (tc.type === 'tool' ? { type: 'function', function: { name: tc.name } } : undefined);
  }
  if (b.max_tokens != null) out.max_tokens = b.max_tokens;
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  if (b.stop_sequences?.length) out.stop = b.stop_sequences;
  // thinking levels: output_config.effort wins; a thinking budget maps to the nearest level
  const budget = b.thinking?.type === 'enabled' ? b.thinking.budget_tokens ?? 0 : null;
  const effort = b.output_config?.effort ?? (budget == null ? undefined : budget < 4096 ? 'low' : budget < 16384 ? 'medium' : 'high');
  if (effort) out.reasoning_effort = effort;
  out[NATIVE] = { body: b, messages: out.messages, tools: out.tools };
  return out;
}

// OpenAI chat.completion -> Anthropic message. Content is never empty (clients choke on []).
export function toAnthropic(c, requestedModel) {
  const m = c.choices?.[0]?.message ?? {}, content = [...(m.thinking_blocks ?? [])];
  if (m.content) content.push({ type: 'text', text: m.content });
  for (const t of m.tool_calls ?? []) {
    let input = {};
    try { input = JSON.parse(t.function.arguments); } catch { /* malformed args from the model: keep going with {} */ }
    content.push({ type: 'tool_use', id: t.id, name: t.function.name, input });
  }
  if (!content.length) content.push({ type: 'text', text: '' });
  const fr = c.choices?.[0]?.finish_reason, stop = c.choices?.[0]?.stop_reason; // stop_reason: the stop sequence that matched
  const hit = typeof stop === 'string' ? stop : null, refused = fr === 'content_filter' || c.kif?.gate?.reason === REFUSED;
  return { id: 'msg_' + randomUUID().replaceAll('-', ''), type: 'message', role: 'assistant', model: requestedModel, content,
    stop_reason: fr === 'tool_calls' ? 'tool_use' : fr === 'length' ? 'max_tokens' : refused ? 'refusal' : hit != null ? 'stop_sequence' : 'end_turn', stop_sequence: hit,
    usage: { input_tokens: c.usage?.prompt_tokens ?? 0, output_tokens: c.usage?.completion_tokens ?? 0 } };
}

// A signed thinking block of a Claude model as its events; redacted_thinking has everything in its start.
const thought = (b, index) => [['content_block_start', { index, content_block: b.type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' } : b }],
  ...(b.thinking ? [['content_block_delta', { index, delta: { type: 'thinking_delta', thinking: b.thinking } }]] : []),
  ...(b.signature ? [['content_block_delta', { index, delta: { type: 'signature_delta', signature: b.signature } }]] : []), ['content_block_stop', { index }]];

// The pipeline's token sink for a live answer: chat chunks in, Anthropic events out as they arrive. A tool call comes
// whole (live.js holds it) and gets a block of its own. The input count is only known at the end, so message_start says
// 0 and message_delta carries both counts, with the metadata block and its verdict.
export function messagesSink(res, model, head, errType) {
  const ev = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data }, withAliases)}\n\n`);
  let index = -1, inText = false, said = false, finish = {};
  const endText = () => { if (inText) ev('content_block_stop', { index }); inText = false; };
  const startText = () => { if (!inText) ev('content_block_start', { index: ++index, content_block: { type: 'text', text: '' } }); inText = said = true; };
  return {
    open: kif => { head(kif); ev('message_start', { message: { ...toAnthropic({}, model), content: [], stop_reason: null } }); },
    ping: () => ev('ping', {}),
    write: c => {
      const ch = c.choices?.[0], d = ch?.delta ?? {};
      if (ch?.finish_reason) finish = ch;
      for (const b of d.thinking_blocks ?? []) { endText(); thought(b, ++index).forEach(e => ev(...e)); }
      if (d.content) { startText(); ev('content_block_delta', { index, delta: { type: 'text_delta', text: d.content } }); }
      if (!d.tool_calls) return;
      endText(); said = true;
      for (const { input, ...b } of toAnthropic({ choices: [{ message: d }] }, model).content.filter(b => b.type === 'tool_use')) {
        ev('content_block_start', { index: ++index, content_block: { ...b, input: {} } });
        ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
        ev('content_block_stop', { index });
      }
    },
    close: tail => {
      if (!said) startText(); // a message has at least one block
      endText();
      const { stop_reason, stop_sequence, usage } = toAnthropic({ choices: [{ ...finish, message: {} }], usage: tail.usage, kif: tail.kif }, model);
      ev('message_delta', { delta: { stop_reason, stop_sequence }, usage: { ...usage, cost: tail.usage?.cost }, kif: tail.kif });
      ev('message_stop', {});
      res.end();
    },
    fail: (message, kif, code = 'upstream_unavailable') => { ev('error', { error: { type: errType(code), message, code }, kif }); res.end(); },
  };
}

// Finished message -> Anthropic SSE body: an answer that was held whole, one delta per block.
export function toSse(msg) {
  const ev = (event, data) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data }, withAliases)}\n\n`;
  let s = ev('message_start', { message: { ...msg, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: msg.usage.input_tokens, output_tokens: 0 } } });
  msg.content.forEach((b, index) => {
    if (/thinking$/.test(b.type)) { s += thought(b, index).map(e => ev(...e)).join(''); return; }
    const tool = b.type === 'tool_use';
    s += ev('content_block_start', { index, content_block: tool ? { ...b, input: {} } : { type: 'text', text: '' } });
    s += ev('content_block_delta', { index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text } });
    s += ev('content_block_stop', { index });
  });
  s += ev('message_delta', { delta: { stop_reason: msg.stop_reason, stop_sequence: msg.stop_sequence }, usage: { output_tokens: msg.usage.output_tokens }, kif: msg.kif });
  return s + ev('message_stop', {});
}
