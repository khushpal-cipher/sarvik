// Tool search: an agent can send dozens of tool definitions with every call, and on a free lane they alone can fill the
// minute's tokens. When it is asked for, the model gets the tools it has used, the best matches for the last user turn,
// and search_tools. A call to search_tools is answered here, never by the client: the matching definitions are added and
// the model is asked again, twice at most. The gate still checks the final call against the client's own list.
import { createHash } from 'node:crypto';
import { embedder } from './embed.js';
import { textOf } from './router.js';
import { countBody } from './tokens.js';

export const SEARCH = 'search_tools', MAX_SENT = 12, ROUNDS = 2, FOUND = 4;
export const wanted = ctx => ctx.toolSearch || process.env.KIF_TOOL_SEARCH === '1';
const budget = () => Number(process.env.KIF_TOOLS_BUDGET) || 2000; // tokens of definitions sent before any search
const size = tools => countBody({ tools }) - countBody({});
const name = t => t.function?.name ?? '';
// the hidden tools' names cost little and tell the model what it can ask for: ranking by meaning alone misses some
const def = hidden => ({ type: 'function', function: { name: SEARCH, description: `Add tools that are not listed here yet. Call it first when you need one of them; give its name, or say what you need to do. ${hidden.length ? `Not listed yet: ${hidden.slice(0, 150).map(name).join(', ')}` : 'There are no others.'}`,
  parameters: { type: 'object', properties: { query: { type: 'string', description: 'The name of a tool, or what it should do' } }, required: ['query'] } } });

// What was found stays with its conversation (team, opening messages). Without it, a client whose request was refused after a
// search would send it again and search again, without end. shortcut: in memory, the newest 1,000 conversations; a restart only costs a new search
const found = new Map();
const talk = (body, team) => createHash('sha256').update(JSON.stringify([team ?? null, body.messages.slice(0, 2)])).digest('hex');

// null when the list is short and small enough to send whole, or when the client has its own search_tools.
export function toolSearch(body, team) {
  const all = body.tools ?? [];
  if (all.some(t => name(t) === SEARCH) || (all.length <= MAX_SENT && size(all) <= budget())) return null;
  const { vec } = embedder();
  const vecs = all.map(t => vec(`${name(t).replace(/([a-z])([A-Z])|[_-]+/g, '$1 $2')} ${(t.function?.description ?? '').slice(0, 200)}`));
  const rank = q => { const v = vec(q); return all.map((t, i) => ({ t, s: vecs[i].reduce((n, x, j) => n + x * v[j], 0) + (q.includes(name(t)) ? 1 : 0) })).sort((a, b) => b.s - a.s).map(x => x.t); };
  const sent = new Set(), add = t => t && sent.size < MAX_SENT - 1 && sent.add(t);
  const find = n => all.find(t => name(t) === n);
  add(find(body.tool_choice?.function?.name));
  for (const m of body.messages.toReversed()) for (const c of m.tool_calls ?? []) add(find(c.function?.name)); // newest first
  const key = talk(body, team);
  for (const n of found.get(key) ?? []) add(find(n));
  // the end of the turn, without the notes some agents wrap around the person's words
  const turn = textOf(body.messages.findLast(m => m.role === 'user')?.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').slice(-1500);
  let left = budget() - size([...sent]);
  // one long definition may not take more than half of the room
  for (const t of rank(turn)) { const n = size([t]); if (n <= Math.min(left, budget() / 2) && !sent.has(t) && sent.size < MAX_SENT - 1) { add(t); left -= n; } }
  const searched = [], tools = more => all.filter(t => sent.has(t)).concat(more ? def(all.filter(t => !sent.has(t))) : []);
  return { searched, count: sent.size, of: all.length, tools: () => tools(true),
    // call(body) asks the model once; between(resp, next) books an answer that only searched, and may throw to stop here
    async run(call, body, between) {
      let b = { ...body, tools: tools(true) };
      for (let round = 1; ; round++) {
        const got = await call(b), msg = got.resp.choices?.[0]?.message, calls = msg?.tool_calls ?? [];
        const mine = calls.filter(c => name(c) === SEARCH), real = calls.filter(c => name(c) !== SEARCH);
        if (!mine.length) return got;
        if (real.length || round > ROUNDS) { // it can go on with the real calls; or it had its searches
          if (real.length) msg.tool_calls = real; else delete msg.tool_calls;
          return got;
        }
        const results = mine.map(c => {
          let q = '';
          try { q = String(JSON.parse(c.function.arguments).query ?? ''); } catch { /* not JSON: search for nothing in particular */ }
          searched.push(q.slice(0, 200));
          let room = budget() / 2; // the best match always, more while they are small
          const hits = rank(q || turn).filter(t => !sent.has(t)).slice(0, FOUND).filter((t, i) => (room -= size([t])) >= 0 || !i);
          for (const t of hits) sent.add(t);
          found.delete(key);
          found.set(key, [...sent].map(name).reverse()); // newest first: the oldest are what gives way
          if (found.size > 1000) found.delete(found.keys().next().value);
          return { role: 'tool', tool_call_id: c.id, content: hits.length ? `Now available: ${hits.map(t => `${name(t)} (${(t.function.description ?? '').slice(0, 120)})`).join('; ')}` : 'No other tools exist.' };
        });
        b = { ...b, tools: tools(round < ROUNDS), messages: [...b.messages, { role: 'assistant', content: msg.content ?? null, tool_calls: mine }, ...results] };
        between(got.resp, b);
      }
    } };
}
