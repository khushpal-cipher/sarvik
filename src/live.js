// Live text with the quality gate on. The opening of the text (200 characters or 1.5 seconds, whichever comes first)
// is held and checked, then released, and the rest passes through as it arrives. After a bad opening the answer stays
// held to its end, so the next model can be tried and this one is still there if that fails. Tool calls are held until complete, and JSON is not streamed from the provider at
// all. The whole answer is checked at the end: once a byte is out that verdict can only be reported, not acted on.
import { streamModel } from './upstream.js';
import { matcher } from './stops.js';

export const OPENING_CHARS = 200, OPENING_MS = 1500;
export const LIVE = 'live: the opening was checked before it was sent, the rest passed through as it arrived, and gate is the verdict on the whole answer';
export const BUFFERED = 'buffered: the whole answer went through the quality gate before any of it was sent, so it arrives as one chunk, not token by token';

// The rule, as the docs print it and test/chat-stream.test.js checks it.
export const RULE = [
  { id: 'text', answer: 'Text, code included', sent: 'live after its opening', opening: 'next model', ending: 'reported' },
  { id: 'short', answer: 'Text that ends within the opening', sent: 'held', opening: 'next model', ending: 'next model' },
  { id: 'tools', answer: 'Tool calls', sent: 'held', opening: 'next model', ending: 'next model' },
  { id: 'json', answer: 'JSON (response_format)', sent: 'held', opening: 'next model', ending: 'next model' },
  { id: 'strict', answer: 'Anything, with gate: strict', sent: 'held', opening: 'next model', ending: 'next model' },
  { id: 'off', answer: 'Anything, with gate: off', sent: 'live', opening: 'not checked', ending: 'not checked' },
];

// One checked try at a model. check(text) is the reason the opening is bad, or null. onRelease() runs once, right
// before the first write. said: all the model produced, for a provider that sends no usage; cut: we ended the call at a
// stop sequence. An error carries released, and partial: what the model had said, which the provider may bill.
// hold: nothing is released, the answer is only read as it comes, with the limits of a call that is not streamed.
export async function liveAttempt({ m, sent, timer, stops, check, onRelease, write, hold = false }) {
  const calls = [], thoughts = [];
  let sm = null;
  let text = '', held = '', said = '', released = false, bad = hold, clock = null, finish = null, lane, base = {};
  const release = () => {
    clearTimeout(clock);
    released = true;
    onRelease(lane);
    write({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: held, ...(thoughts.length && { thinking_blocks: thoughts }) }, finish_reason: null }] });
  };
  const look = () => { if (!released && !bad && !(bad = !!check(text))) release(); };
  const add = piece => {
    if (!piece) return;
    text += piece;
    if (released) return write({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
    held += piece;
    if (!text.trim()) return;
    clock ??= setTimeout(look, OPENING_MS);
    if (text.length >= OPENING_CHARS) look();
  };
  try {
    const got = await streamModel(m, sent, timer, l => { // a held call can be made again: it starts from nothing
      lane = l; sm = stops.length ? matcher(stops) : null; text = held = said = ''; finish = null; calls.length = thoughts.length = 0;
    }, c => {
      base = { id: c.id, object: 'chat.completion.chunk', created: c.created, model: m.id };
      const ch = c.choices[0], d = ch.delta ?? {};
      said += (d.reasoning ?? d.reasoning_content ?? '') + (d.content ?? '');
      thoughts.push(...d.thinking_blocks ?? []); // they come before the first text, so before anything is released
      add(d.content && sm ? sm.push(d.content) : d.content);
      if (sm?.hit) return false;
      for (const [i, t] of (d.tool_calls ?? []).entries()) {
        const call = calls[t.index ?? i] ??= { id: t.id, type: 'function', function: { name: '', arguments: '' } };
        call.function.name ||= t.function?.name ?? '';
        call.function.arguments += t.function?.arguments ?? '';
        said += (t.function?.name ?? '') + (t.function?.arguments ?? '');
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }, 3, hold);
    add(sm && !sm.hit ? sm.end() : '');
    const tools = sm?.hit ? [] : calls.filter(Boolean); // they would have come after the stop
    const resp = { id: got.id, object: 'chat.completion', created: got.created, model: m.id, usage: got.usage ?? undefined, choices: [{ index: 0,
      message: { role: 'assistant', content: text || null, ...(thoughts.length && { thinking_blocks: thoughts }), ...(tools.length && { tool_calls: tools }) },
      finish_reason: sm?.hit ? 'stop' : finish, ...(sm?.hit && { stop_reason: sm.hit }) }] };
    return { resp: Object.defineProperty(resp, 'lane', { value: lane }), released, said, cut: !!got.cut };
  } catch (e) {
    throw Object.assign(e, { released, partial: said });
  } finally { clearTimeout(clock); }
}

// Chat chunks for what was held back: the tool calls of a released answer, or a whole answer.
const chunk = (c, delta, more = {}) => ({ id: c.id, object: 'chat.completion.chunk', created: c.created, model: c.model, choices: [{ index: 0, delta, finish_reason: null, ...more }] });
const toolDelta = m => m.tool_calls && { tool_calls: m.tool_calls.map((t, index) => ({ index, ...t })) };
export function sendRest(sink, c) {
  const ch = c.choices[0];
  if (ch.message.tool_calls) sink.write(chunk(c, toolDelta(ch.message)));
  sink.write(chunk(c, {}, { finish_reason: ch.finish_reason ?? 'stop', ...(ch.stop_reason && { stop_reason: ch.stop_reason }) }));
}
export const sendTail = (sink, c, kif) => sink.close({ id: c.id, object: 'chat.completion.chunk', created: c.created, model: c.model, choices: [], usage: c.usage, kif });
export function sendWhole(sink, c) {
  const m = c.choices[0].message;
  sink.write(chunk(c, { role: 'assistant', content: m.content ?? '', ...(m.thinking_blocks && { thinking_blocks: m.thinking_blocks }) }));
  sendRest(sink, c);
  sendTail(sink, c, { ...c.kif, stream: BUFFERED });
}

// A sink that says it is alive: after 15 s without a byte it writes a comment (or a ping event), and again every 15 s,
// so a proxy does not drop a quiet connection. The first one has to send the headers, so they then carry only what is
// known by that time, and a later failure is an event in the stream instead of a status.
export function steady(sink) {
  const every = Number(process.env.KIF_KEEPALIVE_MS) || 15_000;
  let t = null;
  const stop = () => clearTimeout(t);
  const arm = () => { stop(); t = setTimeout(() => { s.open(); sink.ping(); arm(); }, every); };
  const s = { kif: {}, opened: false, start: arm, stop,
    open() { if (!s.opened) { s.opened = true; sink.open(s.kif); } },
    write(c) { s.open(); sink.write(c); arm(); },
    close(tail) { stop(); s.open(); sink.close(tail); },
    fail(...a) { stop(); s.open(); sink.fail(...a); } };
  return s;
}
