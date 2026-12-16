import { randomUUID } from 'node:crypto';
import { withAliases } from './brand.js';

const text = c => typeof c === 'string' ? c : (c ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
const imageUrl = s => s.type === 'base64' ? `data:${s.media_type};base64,${s.data}` : s.url;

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
  return out;
}

// OpenAI chat.completion -> Anthropic message. Content is never empty (clients choke on []).
export function toAnthropic(c, requestedModel) {
  const m = c.choices?.[0]?.message ?? {}, content = [];
  if (m.content) content.push({ type: 'text', text: m.content });
  for (const t of m.tool_calls ?? []) {
    let input = {};
    try { input = JSON.parse(t.function.arguments); } catch { /* malformed args from the model: keep going with {} */ }
    content.push({ type: 'tool_use', id: t.id, name: t.function.name, input });
  }
  if (!content.length) content.push({ type: 'text', text: '' });
  const fr = c.choices?.[0]?.finish_reason;
  return { id: 'msg_' + randomUUID().replaceAll('-', ''), type: 'message', role: 'assistant', model: requestedModel, content,
    stop_reason: fr === 'tool_calls' ? 'tool_use' : fr === 'length' ? 'max_tokens' : 'end_turn', stop_sequence: null,
    usage: { input_tokens: c.usage?.prompt_tokens ?? 0, output_tokens: c.usage?.completion_tokens ?? 0 } };
}

// Finished message -> Anthropic SSE body (one delta per block; gates need the whole answer first).
export function toSse(msg) {
  const ev = (event, data) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data }, withAliases)}\n\n`;
  let s = ev('message_start', { message: { ...msg, content: [], stop_reason: null, usage: { input_tokens: msg.usage.input_tokens, output_tokens: 0 } } });
  msg.content.forEach((b, index) => {
    const tool = b.type === 'tool_use';
    s += ev('content_block_start', { index, content_block: tool ? { ...b, input: {} } : { type: 'text', text: '' } });
    s += ev('content_block_delta', { index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text } });
    s += ev('content_block_stop', { index });
  });
  s += ev('message_delta', { delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage: { output_tokens: msg.usage.output_tokens } });
  return s + ev('message_stop', {});
}
