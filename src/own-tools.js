// x-kif-tools: a request can ask the gateway to run tools itself, so a chat can use the files, memories, skills and sources a
// person has here, and the MCP servers they connected. Never on by itself: without the header nothing is added.
// A tool that deletes is never offered, and a client's own tool of the same name always wins.
import { OWN, runOwn, searchOn } from './tools/own.js';
import { serversOf, callRemote } from './remote.js';

export const GROUPS = ['files', 'memory', 'skills', 'connections', 'settings', 'web'];
const ROUNDS = 6, MAX_RESULT = 20_000, PART = 14_000; // answers that only call tools, characters of one result the model gets, and of one file at a time
const bad = m => Object.assign(new Error(m), { status: 400, code: 'invalid_request' });

// The header's words -> { tool name: { def, run } }. "mcp" is every connected server, "mcp:<name>" one.
export function pick(want, a) {
  const tools = new Map(), add = (name, description, parameters, run) => tools.set(name, { def: { type: 'function', function: { name, description, parameters } }, run });
  for (const w of new Set(want.split(',').map(s => s.trim()).filter(Boolean))) {
    if (w === 'web' && !searchOn()) throw bad('x-kif-tools: web search is not set up on this gateway (KIF_SEARCH_KEY)');
    if (GROUPS.includes(w)) for (const t of OWN.filter(t => t.group === w)) add(t.name, t.description, t.inputSchema, async (args, body) => { const r = await runOwn(t.name, args, { ...a, body, room_chars: PART }); return { text: JSON.stringify(r), cost_usd: r?.cost_usd }; });
    else if (w === 'mcp' || w.startsWith('mcp:')) {
      const all = serversOf(a), servers = w === 'mcp' ? all : all.filter(s => s.name === w.slice(4));
      if (w !== 'mcp' && !servers.length) throw bad(`x-kif-tools: you have no MCP server called "${w.slice(4)}"`);
      for (const s of servers) for (const t of s.tools.filter(t => t.on)) add(`${s.name}__${t.name}`, t.description, t.inputSchema, args => callRemote(s, t.name, args));
    } else throw bad(`x-kif-tools: "${w}" is not one of ${GROUPS.join(', ')}, mcp or mcp:<server>`);
  }
  return tools;
}

// ask(body, last) is one full request through the pipeline: each round has its own ledger row and price. Returns the last one, with
// the cost of all of them and the list of what ran in its metadata.
export async function withOwnTools(chat, tools, ask, step, attach) {
  const done = r => { // the document of x-kif-document is made from the last answer only
    if (attach && r.status === 200) try { r.kif.document = attach(r.body.choices[0].message.content ?? ''); } catch (e) { if (!e.status) console.error(`document: ${e.stack}`); r.kif.warning = [r.kif.warning, `no document was made: ${e.status ? e.message : 'internal error'}`].filter(Boolean).join('; '); }
    return r;
  };
  const theirs = new Set((chat.tools ?? []).map(t => t.function?.name)), mine = [...tools].filter(([n]) => !theirs.has(n));
  if (!mine.length) return done(await ask(chat));
  const own = new Map(mine), ran = [], sum = { cost_usd: 0, baseline_usd: 0, saved_usd: 0 };
  let body = { ...chat, tools: [...(chat.tools ?? []), ...mine.map(([, t]) => t.def)] };
  for (let round = 1; ; round++) {
    const r = await ask(body, round > ROUNDS), msg = r.body?.choices?.[0]?.message, calls = msg?.tool_calls ?? [];
    for (const k of Object.keys(sum)) sum[k] = Math.round((sum[k] + (r.kif?.[k] ?? 0)) * 1e8) / 1e8;
    const ours = calls.filter(c => own.has(c.function?.name)), others = calls.filter(c => !own.has(c.function?.name));
    if (!ours.length || others.length || round > ROUNDS) { // an answer, a call for the client to make, or enough rounds
      if (ours.length) { // never handed to a client that does not know them
        msg.tool_calls = others;
        if (!others.length) { msg.tool_calls = undefined; msg.content ||= `(stopped after ${ROUNDS} rounds of tools without an answer)`; r.body.choices[0].finish_reason = 'stop'; }
      }
      if (r.kif && ran.length) Object.assign(r.kif, sum, { tools_run: ran });
      if (r.body?.usage && ran.length) r.body.usage.cost = sum.cost_usd;
      return done(r);
    }
    const results = await Promise.all(ours.map(async c => {
      const name = c.function.name, t0 = Date.now();
      step?.('tool', { tool: name });
      let text, ok = true;
      try {
        let args;
        try { args = JSON.parse(c.function.arguments || '{}'); } catch { throw bad('the arguments are not JSON'); }
        const out = await own.get(name).run(args, chat); // text, or { text, cost_usd } for a tool that costs money
        text = out.text ?? out; sum.cost_usd += out.cost_usd ?? 0;
      } catch (e) { ok = false; if (!e.status) console.error(`tool ${name}: ${e.stack}`); text = `Error: ${e.status ? e.message : 'internal error'}`; }
      ran.push({ name, ok, ms: Date.now() - t0 });
      return { role: 'tool', tool_call_id: c.id, content: text.length > MAX_RESULT ? text.slice(0, MAX_RESULT) + `\n(cut: ${text.length} characters, and ${MAX_RESULT} is the most a result can hold)` : text };
    }));
    body = { ...body, messages: [...body.messages, { role: 'assistant', content: msg.content ?? null, tool_calls: ours }, ...results] };
    if (round === ROUNDS) { // the last one has to be an answer: our tools are taken away, because not every provider obeys tool_choice "none"
      results.at(-1).content += '\n\n(No more tools can be used. Answer now from the results above, and say plainly what they do not show.)';
      if (chat.tools?.length) Object.assign(body, { tools: chat.tools, tool_choice: 'none' }); else { delete body.tools; delete body.tool_choice; delete body.parallel_tool_calls; }
    }
    if (body.tool_choice && body.tool_choice !== 'none' && body.tool_choice !== 'auto') body.tool_choice = 'auto'; // a forced tool was called: asking again would never end
  }
}
