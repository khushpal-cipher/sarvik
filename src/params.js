// The body fields each door takes. A field that is not here, or has a value the gateway cannot honour, is refused by
// name before any call, instead of a provider's unexplained 400 or a silent drop. Checked against Groq on 2026-12-24.
const PASS = () => true;
const only = (...ok) => Object.assign(v => ok.some(x => JSON.stringify(x) === JSON.stringify(v)), { drop: true }); // the default value: fine, and not worth sending
const DROP = Object.assign(() => true, { drop: true }); // about the caller's own account, no effect on the answer: accepted, not sent on
const all = (rule, ...names) => Object.fromEntries(names.map(n => [n, rule]));

const TESTS = v => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every(t => typeof t === 'string' && t.trim() && t.length <= 2000);
const TIER = only('auto', 'default');
export const FIELDS = {
  openai: { ...all(PASS, 'model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'stream', 'stream_options', 'max_tokens', 'max_completion_tokens',
      'temperature', 'top_p', 'stop', 'seed', 'user', 'response_format', 'reasoning_effort', 'frequency_penalty', 'presence_penalty'),
    ...all(DROP, 'metadata', 'store', 'safety_identifier', 'prompt_cache_key', 'prompt_cache_retention'),
    tests: TESTS, n: only(1), logprobs: only(false), top_logprobs: only(0), logit_bias: only({}), modalities: only(['text']), service_tier: TIER },
  // fromResponses reads what it uses, so nothing here needs removing
  responses: { ...all(PASS, 'model', 'input', 'instructions', 'previous_response_id', 'tools', 'tool_choice', 'parallel_tool_calls', 'stream', 'stream_options',
      'max_output_tokens', 'temperature', 'top_p', 'text', 'reasoning', 'store', 'metadata', 'client_metadata', 'user', 'safety_identifier', 'prompt_cache_key', 'prompt_cache_retention'),
    background: only(false), truncation: only('disabled'), top_logprobs: only(0), service_tier: TIER, include: only([], ['reasoning.encrypted_content']) },
  anthropic: all(PASS, 'model', 'messages', 'system', 'max_tokens', 'metadata', 'stop_sequences', 'stream', 'temperature', 'top_p', 'tools', 'tool_choice', 'thinking', 'output_config'),
};
const HINT = { functions: ': send tools instead', function_call: ': send tool_choice instead', tests: ': it is a list of 1 to 20 JavaScript expressions', n: ': one answer a request, send it again for another' };

// -> { body } to go on with, plus `ignored` names on Messages: Claude Code sends new fields often, so there they are said, not refused.
export function checkParams(door, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('the request body must be a JSON object'), { status: 400, code: 'invalid_request' });
  const table = FIELDS[door], out = { ...body }, ignored = [];
  for (const [k, v] of Object.entries(body)) {
    const rule = Object.hasOwn(table, k) ? table[k] : null, name = k.slice(0, 64);
    if (v == null) { delete out[k]; continue; } // null is the same as not sent
    if (rule?.(v)) { if (rule.drop) delete out[k]; continue; }
    if (door === 'anthropic') { ignored.push(name); continue; }
    throw Object.assign(new Error(`"${name}" ${rule ? 'cannot have this value here' : 'is not supported here'}${HINT[k] ?? ''}`), { status: 400, code: 'unsupported_parameter', param: name });
  }
  return { body: out, ignored };
}
