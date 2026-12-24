import { randomUUID } from 'node:crypto';
import { withAliases } from './brand.js';

// OpenAI Responses API <-> chat completions, so /v1/responses runs on the same pipeline, cache, ledger and budget.
// Stateless: nothing is stored server side, so previous_response_id and the hosted tools are refused, never faked.
const id = p => p + '_' + randomUUID().replaceAll('-', '');
const bad = (message, param, code = 'invalid_request') => Object.assign(new Error(message), { status: 400, code, param });
const HOSTED = 'the gateway runs function tools only; hosted tools (web search, file search, code interpreter, computer use) are not available';

function part(p) {
  if (p.type === 'input_text' || p.type === 'output_text' || p.type === 'text') return { type: 'text', text: p.text ?? '' };
  if (p.type === 'input_image') {
    if (!p.image_url) throw bad('input_image needs image_url (a URL or a data: URL); file_id needs stored files, which the gateway does not keep', 'input');
    return { type: 'image_url', image_url: { url: p.image_url, ...(p.detail && { detail: p.detail }) } };
  }
  throw bad(`input content type "${p.type}" is not supported`, 'input');
}

// Responses body -> chat completions body.
export function fromResponses(b) {
  if (b.previous_response_id) throw bad('previous_response_id is not supported: the gateway stores no responses; send the whole conversation in input', 'previous_response_id');
  const messages = [];
  if (b.instructions) messages.push({ role: 'system', content: b.instructions });
  const items = typeof b.input === 'string' ? [{ role: 'user', content: b.input }] : Array.isArray(b.input) ? b.input : [];
  for (const it of items) {
    const type = it.type ?? 'message';
    if (type === 'message') {
      const parts = typeof it.content === 'string' ? [{ type: 'text', text: it.content }] : (it.content ?? []).map(part);
      const content = parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : parts;
      messages.push({ role: it.role === 'developer' ? 'system' : it.role, content });
    } else if (type === 'function_call') {
      // consecutive calls are one assistant turn, as chat completions expects
      const call = { id: it.call_id, type: 'function', function: { name: it.name, arguments: it.arguments ?? '{}' } };
      const prev = messages.at(-1);
      if (prev?.role === 'assistant' && prev.tool_calls) prev.tool_calls.push(call);
      else messages.push({ role: 'assistant', content: null, tool_calls: [call] });
    } else if (type === 'function_call_output') {
      messages.push({ role: 'tool', tool_call_id: it.call_id, content: typeof it.output === 'string' ? it.output : JSON.stringify(it.output) });
    } else if (type !== 'reasoning') throw bad(`input item type "${type}" is not supported`, 'input');
  }
  const out = { model: b.model, messages }; // no model: the pipeline's default, the same as chat completions
  if (b.tools?.length) {
    if (b.tools.some(t => t.type !== 'function' && /fetch/.test(t.type))) throw bad('web fetch is not available here: send the page text yourself or use a client tool', 'tools', 'web_fetch_unsupported');
    if (b.tools.some(t => t.type !== 'function')) throw bad(HOSTED, 'tools');
    out.tools = b.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters,
      ...(t.strict != null && { strict: t.strict }) } }));
  }
  // tool_choice: mapped or refused, never dropped
  const tc = b.tool_choice;
  if (typeof tc === 'string') out.tool_choice = tc;
  else if (tc?.type === 'function') out.tool_choice = { type: 'function', function: { name: tc.name } };
  else if (tc?.type === 'allowed_tools') throw bad('tool_choice "allowed_tools" is not supported: send only the allowed tools in tools, with tool_choice "auto" or "required"', 'tool_choice');
  else if (tc) throw bad(`tool_choice type "${tc.type}" is not supported: ${HOSTED}`, 'tool_choice');
  if (b.parallel_tool_calls != null) out.parallel_tool_calls = b.parallel_tool_calls;
  if (b.max_output_tokens != null) out.max_tokens = b.max_output_tokens;
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  const f = b.text?.format;
  if (f?.type === 'json_schema') out.response_format = { type: 'json_schema', json_schema: { name: f.name, schema: f.schema, ...(f.strict != null && { strict: f.strict }) } };
  else if (f?.type === 'json_object') out.response_format = { type: 'json_object' };
  if (b.reasoning?.effort) out.reasoning_effort = b.reasoning.effort;
  return out;
}

// chat.completion -> Response object.
// kif: the pipeline's kif block. On a gateway cache hit no input was sent upstream, so all of it counts as cached;
// otherwise cached_tokens is the provider's own figure when it reports one, else 0.
export function toResponse(c, b, kif) {
  const ch = c.choices?.[0] ?? {}, m = ch.message ?? {}, u = c.usage ?? {}, output = [];
  if (m.content) output.push({ type: 'message', id: id('msg'), status: 'completed', role: 'assistant',
    content: [{ type: 'output_text', text: m.content, annotations: [] }] });
  for (const t of m.tool_calls ?? []) output.push({ type: 'function_call', id: id('fc'), call_id: t.id, name: t.function.name,
    arguments: t.function.arguments ?? '{}', status: 'completed' });
  const cut = { length: 'max_output_tokens', content_filter: 'content_filter' }[ch.finish_reason];
  const cached = kif?.cache?.hit ? u.prompt_tokens ?? 0 : u.prompt_tokens_details?.cached_tokens ?? 0;
  return { id: id('resp'), object: 'response', created_at: Math.floor(Date.now() / 1000), status: cut ? 'incomplete' : 'completed',
    error: null, incomplete_details: cut ? { reason: cut } : null, instructions: b.instructions ?? null,
    max_output_tokens: b.max_output_tokens ?? null, model: kif?.requested_model ?? b.model ?? null, output, parallel_tool_calls: b.parallel_tool_calls ?? true,
    previous_response_id: null, reasoning: { effort: b.reasoning?.effort ?? null, summary: null }, store: false,
    ...(b.store !== false && { kif_notice: 'not stored: this gateway keeps no responses, so store is false and previous_response_id is refused' }),
    temperature: b.temperature ?? null, top_p: b.top_p ?? null, text: { format: b.text?.format ?? { type: 'text' } },
    tool_choice: b.tool_choice ?? 'auto', tools: b.tools ?? [], truncation: 'disabled', metadata: b.metadata ?? {}, user: null,
    usage: { input_tokens: u.prompt_tokens ?? 0, input_tokens_details: { cached_tokens: cached }, output_tokens: u.completion_tokens ?? 0,
      output_tokens_details: { reasoning_tokens: u.completion_tokens_details?.reasoning_tokens ?? 0 },
      total_tokens: (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0) } };
}

// Finished Response -> Responses SSE (the gates need the whole answer first, so each item arrives as one delta).
export function toResponseSse(r) {
  let n = 0;
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: n++, ...data }, withAliases)}\n\n`;
  const start = { ...r, status: 'in_progress', output: [], usage: null, incomplete_details: null,
    kif_stream: 'buffered: the quality gate needs the whole answer, so each output item arrives as one delta, not token by token' };
  let s = ev('response.created', { response: start }) + ev('response.in_progress', { response: start });
  r.output.forEach((item, output_index) => {
    if (item.type === 'message') {
      const text = item.content[0].text, at = { item_id: item.id, output_index, content_index: 0 };
      s += ev('response.output_item.added', { output_index, item: { ...item, status: 'in_progress', content: [] } });
      s += ev('response.content_part.added', { ...at, part: { type: 'output_text', text: '', annotations: [] } });
      s += ev('response.output_text.delta', { ...at, delta: text, logprobs: [] });
      s += ev('response.output_text.done', { ...at, text, logprobs: [] });
      s += ev('response.content_part.done', { ...at, part: item.content[0] });
    } else {
      s += ev('response.output_item.added', { output_index, item: { ...item, arguments: '', status: 'in_progress' } });
      s += ev('response.function_call_arguments.delta', { item_id: item.id, output_index, delta: item.arguments });
      s += ev('response.function_call_arguments.done', { item_id: item.id, output_index, name: item.name, arguments: item.arguments });
    }
    s += ev('response.output_item.done', { output_index, item });
  });
  return s + ev(r.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: r });
}

// Gate off on /v1/responses: the pipeline's raw sink, writing Responses events as the model's deltas arrive (chat
// chunks in, Responses SSE out). The same events as toResponseSse, only token by token, and with no gate behind them.
export function responsesSink(res, b, head) {
  let n = 0, start, text = '', msg = null, finish = null;
  const calls = [], ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: n++, ...data }, withAliases)}\n\n`);
  const items = () => [...(msg ? [msg] : []), ...calls.filter(Boolean)];
  const doneAll = (status = 'completed') => {
    if (msg) {
      const at = { item_id: msg.id, output_index: msg.index, content_index: 0 }, part = { type: 'output_text', text, annotations: [] };
      ev('response.output_text.done', { ...at, text, logprobs: [] });
      ev('response.content_part.done', { ...at, part });
      ev('response.output_item.done', { output_index: msg.index, item: msg.item = { type: 'message', id: msg.id, status, role: 'assistant', content: [part] } });
    }
    for (const c of calls.filter(Boolean)) {
      ev('response.function_call_arguments.done', { item_id: c.id, output_index: c.index, name: c.name, arguments: c.args });
      ev('response.output_item.done', { output_index: c.index, item: c.item = { type: 'function_call', id: c.id, call_id: c.call_id, name: c.name, arguments: c.args, status } });
    }
  };
  let next = 0;
  return {
    open: kif => {
      head({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-kif-stream': 'raw', 'x-kif-gate': 'off' }, kif);
      start = { ...toResponse({ choices: [{ message: {} }], usage: {} }, b, kif), status: 'in_progress', usage: null,
        kif_stream: "raw: the model's own deltas, passed through as they arrive; no quality gate ran" };
      ev('response.created', { response: start }); ev('response.in_progress', { response: start });
    },
    write: c => {
      const ch = c.choices?.[0];
      if (!ch) return;
      if (ch.finish_reason) finish = ch.finish_reason;
      const d = ch.delta ?? {};
      if (d.content) {
        if (!msg) {
          msg = { id: start.id.replace('resp_', 'msg_'), index: next++ };
          ev('response.output_item.added', { output_index: msg.index, item: { type: 'message', id: msg.id, status: 'in_progress', role: 'assistant', content: [] } });
          ev('response.content_part.added', { item_id: msg.id, output_index: msg.index, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
        }
        text += d.content;
        ev('response.output_text.delta', { item_id: msg.id, output_index: msg.index, content_index: 0, delta: d.content, logprobs: [] });
      }
      for (const t of d.tool_calls ?? []) {
        let call = calls[t.index ?? 0];
        if (!call) {
          call = calls[t.index ?? 0] = { id: start.id.replace('resp_', 'fc_') + (t.index ?? 0), index: next++, call_id: t.id, name: t.function?.name ?? '', args: '' };
          ev('response.output_item.added', { output_index: call.index, item: { type: 'function_call', id: call.id, call_id: call.call_id, name: call.name, arguments: '', status: 'in_progress' } });
        }
        const a = t.function?.arguments ?? '';
        if (a) { call.args += a; ev('response.function_call_arguments.delta', { item_id: call.id, output_index: call.index, delta: a }); }
      }
    },
    close: tail => {
      doneAll();
      const cut = { length: 'max_output_tokens', content_filter: 'content_filter' }[finish], u = tail.usage ?? {};
      const r = { ...start, status: cut ? 'incomplete' : 'completed', incomplete_details: cut ? { reason: cut } : null,
        output: items().sort((x, y) => x.index - y.index).map(i => i.item), kif: tail.kif,
        usage: { input_tokens: u.prompt_tokens ?? 0, input_tokens_details: { cached_tokens: 0 }, output_tokens: u.completion_tokens ?? 0,
          output_tokens_details: { reasoning_tokens: 0 }, total_tokens: (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0), cost: u.cost } };
      ev(cut ? 'response.incomplete' : 'response.completed', { response: r });
      res.end();
    },
    fail: (message, kif, code = 'upstream_unavailable') => {
      doneAll('incomplete');
      ev('response.failed', { response: { ...start, status: 'failed', error: { code, message }, output: items().map(i => i.item), kif } });
      ev('error', { code, message, param: null }); // the OpenAI SDK throws on this event only; response.failed alone it hands back as a result
      res.end();
    },
  };
}
