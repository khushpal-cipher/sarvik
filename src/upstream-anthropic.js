// Claude speaks its own format, /v1/messages: a chat body goes out as one, and its answer and its events come back as
// chat completions. Built against platform.claude.com/docs (Messages, streaming, tool use, API versions), read 2026-12-27.
// No call to the real API has been made with it.
const VERSION = '2026-10-21';

// A caller of our own Messages door already wrote this format. toOpenAI (anthropic.js) leaves their body here, and it is
// sent on as they wrote it (cache_control and signed thinking blocks included) as long as nothing on the way changed the
// messages or the tools. A symbol key is copied along with the body and never written out as JSON.
export const NATIVE = Symbol('the Messages body as the caller sent it');
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

const text = t => ({ type: 'text', text: t });
const image = url => {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return { type: 'image', source: m ? { type: 'base64', media_type: m[1], data: m[2] } : { type: 'url', url } };
};
const blocks = c => typeof c === 'string' ? (c ? [text(c)] : []) : (c ?? []).flatMap(p => p.type === 'image_url' ? [image(p.image_url.url)] : p.text ? [text(p.text)] : []);
const parsed = s => { try { return JSON.parse(s) ?? {}; } catch { return {}; } }; // a model wrote it, so it can be broken

// system and developer messages go to the top; the results of one round of tool calls have to share one user message
function toMessages(b) {
  const system = [], messages = [];
  const add = (role, content) => {
    if (!content.length) return;
    if (messages.at(-1)?.role === role) messages.at(-1).content.push(...content);
    else messages.push({ role, content });
  };
  for (const m of b.messages) {
    if (m.role === 'system' || m.role === 'developer') system.push(...blocks(m.content));
    else if (m.role === 'tool') add('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: blocks(m.content) }]);
    else if (m.role === 'assistant') add('assistant', [...blocks(m.content),
      ...(m.tool_calls ?? []).map(t => ({ type: 'tool_use', id: t.id, name: t.function.name, input: parsed(t.function.arguments || '{}') }))]);
    else add('user', blocks(m.content));
  }
  return { system, messages };
}

// The call as fetch takes it. The fields newer Claude models refuse are never sent: temperature, top_p, a thinking budget,
// and (unless the lane has forced_tools) a tool_choice that forces a call, which becomes a line of instruction.
export function request(p, b, stream) {
  const n = b[NATIVE], own = n && n.messages === b.messages && n.tools === b.tools ? n.body : null;
  const { system, messages } = own ? { system: blocks(own.system).length ? [].concat(typeof own.system === 'string' ? text(own.system) : own.system) : [], messages: own.messages } : toMessages(b);
  const tools = own ? (own.tools ?? []).filter(t => t.input_schema)
    : (b.tools ?? []).map(({ function: f }) => ({ name: f.name, ...(f.description && { description: f.description }), input_schema: f.parameters ?? { type: 'object', properties: {} } }));
  const named = b.tool_choice?.function?.name, forced = named || b.tool_choice === 'required';
  const say = [];
  let choice = b.tool_choice === 'none' ? { type: 'none' } : { type: 'auto' };
  if (forced && p.forced_tools) choice = named ? { type: 'tool', name: named } : { type: 'any' };
  else if (forced) say.push(named ? `Answer by calling the tool ${named}.` : 'Answer by calling one of the tools.');
  if (b.parallel_tool_calls === false && choice.type !== 'none') choice.disable_parallel_tool_use = true;
  // shortcut: JSON is asked for in words and checked by the gate; output_config.format enforces it, but refuses some schemas
  const rf = b.response_format;
  if (rf && rf.type !== 'text') say.push(`Answer with one JSON value and nothing else: no code fence, no other words.${rf.json_schema?.schema ? ` It matches this JSON schema: ${JSON.stringify(rf.json_schema.schema)}` : ''}`);
  const asked = own?.output_config?.effort, effort = LEVELS.includes(asked) ? asked : b.reasoning_effort;
  const sys = [...system, ...say.map(text)];
  return { url: p.base_url.replace(/\/$/, '') + '/messages',
    headers: { 'content-type': 'application/json', 'anthropic-version': VERSION, ...(p.key && { 'x-api-key': p.key }) },
    body: JSON.stringify({ model: p.model, max_tokens: b.max_tokens ?? b.max_completion_tokens ?? 4096, stream,
      ...(sys.length && { system: sys }), messages, ...(tools.length && { tools, tool_choice: choice }),
      ...(effort && { output_config: { effort } }), ...(own?.thinking?.type === 'adaptive' && { thinking: own.thinking }) }) };
}

// The tokens read from and written to the prompt cache are not in input_tokens; a chat completion counts them in.
const usage = u => {
  const cached = u.cache_read_input_tokens ?? 0, written = u.cache_creation_input_tokens ?? 0, tin = (u.input_tokens ?? 0) + cached + written, tout = u.output_tokens ?? 0;
  return { prompt_tokens: tin, completion_tokens: tout, total_tokens: tin + tout, prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: written } };
};
const FINISH = { tool_use: 'tool_calls', max_tokens: 'length', model_context_window_exceeded: 'length', refusal: 'content_filter' };
const finish = r => FINISH[r] ?? 'stop';
const isThought = b => b.type === 'thinking' || b.type === 'redacted_thinking';
const created = () => Math.floor(Date.now() / 1000);
const wantsThoughts = b => !!b[NATIVE];

// The signed thinking blocks are for a Messages caller, who sends them back unchanged on the next turn. Only those before
// the first text or tool call are passed on: the order of any later one would be lost, and Claude checks the order.
export function whole(m, sent) {
  const cut = m.content.findIndex(b => !isThought(b)), thoughts = cut < 0 ? m.content : m.content.slice(0, cut);
  const calls = m.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
  return { id: m.id, object: 'chat.completion', created: created(), model: m.model, usage: usage(m.usage ?? {}),
    choices: [{ index: 0, finish_reason: finish(m.stop_reason), message: { role: 'assistant', content: m.content.filter(b => b.type === 'text').map(b => b.text).join('') || null,
      ...(calls.length && { tool_calls: calls }), ...(wantsThoughts(sent) && thoughts.length && { thinking_blocks: thoughts }) } }] };
}

// One stream's events, one at a time -> a chat chunk, { error }, or null for an event that says nothing.
export function reader(sent) {
  let id, used = {}, block = null, calls = 0, spoken = false, args = false;
  const at = created(), chunk = (delta, more = {}) => ({ id, object: 'chat.completion.chunk', created: at, choices: [{ index: 0, delta, finish_reason: null }], ...more });
  const arg = s => chunk({ tool_calls: [{ index: calls - 1, function: { arguments: s } }] });
  return e => {
    if (e.type === 'error') return { error: e.error ?? {} };
    if (e.type === 'message_start') { id = e.message?.id; used = { ...e.message?.usage }; return null; }
    if (e.type === 'content_block_start') {
      block = { ...e.content_block };
      if (!isThought(block)) spoken = true;
      if (block.type === 'text' && block.text) return chunk({ content: block.text });
      if (block.type !== 'tool_use') return null;
      calls++; args = false;
      return chunk({ tool_calls: [{ index: calls - 1, id: block.id, type: 'function', function: { name: block.name, arguments: '' } }] });
    }
    if (e.type === 'content_block_delta') {
      const d = e.delta;
      if (d.type === 'text_delta') return chunk({ content: d.text });
      if (d.type === 'input_json_delta') { args ||= !!d.partial_json; return arg(d.partial_json); }
      if (d.type === 'signature_delta') block.signature = (block.signature ?? '') + d.signature;
      if (d.type !== 'thinking_delta') return null;
      block.thinking = (block.thinking ?? '') + d.thinking;
      return chunk({ reasoning: d.thinking });
    }
    if (e.type === 'content_block_stop') {
      const b = block;
      block = null;
      if (b?.type === 'tool_use' && !args) return arg('{}'); // a call without arguments
      return b && isThought(b) && !spoken && wantsThoughts(sent) ? chunk({ thinking_blocks: [b] }) : null;
    }
    if (e.type !== 'message_delta') return null; // ping, message_stop, and events that did not exist when this was written
    used = { ...used, ...e.usage };
    const c = chunk({}, { usage: usage(used) });
    if (e.delta?.stop_reason) c.choices[0].finish_reason = finish(e.delta.stop_reason);
    return c;
  };
}
