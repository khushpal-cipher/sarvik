// The chat page's request and reply handling. A module of its own so the test suite runs the same code the page runs.

export const isAuto = model => /\/auto$/.test(model);

// Token by token is honest only on a pinned model with the quality gate off: Auto routing checks the whole answer
// before choosing whether to escalate, so an Auto reply is always buffered, whatever the stream box says.
export function request({ key, model, messages, chatId, docs = false, stream = false }) {
  const raw = stream && !isAuto(model);
  return { raw, init: { method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', 'x-kif-tags': 'feature=' + chatId,
      'x-kif-data-version': 'chat', ...(docs && { 'x-kif-sources': '*' }), ...(raw && { 'x-kif-gate': 'off' }) },
    body: JSON.stringify({ model, messages, ...(raw && { stream: true }) }) } };
}

// Reads a successful reply either way. Buffered: one JSON body. Raw: the model's own deltas, handed to onDelta as they
// arrive, then the last chunk's usage and metadata (an error event if the upstream stopped mid-stream).
// Returns { mode, text, error, cost, model, cache, costByTag, sources, withdrawn }.
export async function readReply(r, onDelta = () => {}) {
  const h = n => r.headers.get(n);
  const common = { model: h('x-kif-model'), sources: JSON.parse(h('x-kif-sources-used') || '[]'), withdrawn: JSON.parse(h('x-kif-withdrawn') || '[]') };
  if (h('x-kif-stream') !== 'raw') {
    const b = await r.json();
    return { ...common, mode: 'buffered', text: b.choices?.[0]?.message?.content ?? '', error: null, cost: Number(h('x-kif-cost-usd')),
      cache: h('x-kif-cache') === 'hit' ? h('x-kif-cache-kind') : null, costByTag: JSON.parse(h('x-kif-cost-by-tag') || '{}') };
  }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let text = '', tail = null, error = null, buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const data = buf.slice(0, i).replace(/^data: /, ''); buf = buf.slice(i + 2);
      if (data === '[DONE]') continue;
      const c = JSON.parse(data);
      if (c.error) { error = c.error.message; tail = c; continue; }
      const d = c.choices?.[0]?.delta?.content;
      if (d) { text += d; onDelta(d, text); }
      if (c.usage) tail = c;
    }
  }
  const k = tail?.kif ?? {};
  return { ...common, mode: 'raw', text, error, cost: tail?.usage?.cost ?? k.cost_usd ?? null, cache: null, costByTag: k.cost_by_tag ?? {} };
}
