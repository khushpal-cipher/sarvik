// The settings an agent may ask about. Only these are ever shown: a variable that holds a key, a password, an address or a
// path on the server is not in the list, so it cannot be read here even by its name.
const GATEWAY = {
  KIF_OFFLINE: ['0', 'With 1, no outside model provider is used: prompts go only to the local Ollama.'],
  KIF_MIN_TIER: ['none', 'The lowest model tier a request may be answered from. A key can have a higher one.'],
  KIF_UNKNOWN_MODEL: ['refuse', 'With auto, a model name the gateway does not know is routed like auto. Without it the call is a 404.'],
  KIF_ROUTER: ['measured', 'With tiers, Auto always starts on the lowest tier instead of using the measured scores in router-weights.json.'],
  KIF_JUDGE_RATE: ['0.1', 'The share of hard text answers that a second model also grades. The grade is logged and never blocks an answer.'],
  KIF_SEM_MIN: ['off', 'A limit between 0 and 1: cached answers are then also matched by meaning, at that similarity or more.'],
  KIF_COMPRESS: ['0', 'With 1, older passages that do not relate to the question are left out of long requests.'],
  KIF_SUMMARY_OVER: ['6000', 'Tokens after which a saved chat sends its older messages as one summary.'],
  KIF_TOOL_SEARCH: ['0', 'With 1, a long list of tools is not sent whole: the model gets the likely ones and can search for the others.'],
  KIF_TOOLS_BUDGET: ['2000', 'Tokens of tool definitions sent before any tool search.'],
  KIF_RUN_TESTS: ['0', 'With 1, the tests a code request brings are run against the answer.'],
  KIF_RPM: ['600', 'Requests a minute for one person over all their keys, or for a key that belongs to no person.'],
  KIF_TEAM_RPM: ['600', 'Requests a minute for a whole team.'],
  KIF_CONCURRENCY: ['64', 'Calls of one key that may run at the same moment. 0 turns the limit off.'],
  KIF_MCP_LOCAL: ['0', 'With 1, people may connect MCP servers over http and on private addresses. Without it only https and public addresses.'],
  KIF_GUEST_USD: ['off', 'What all guests together may cost in a calendar month. With it, anyone who can open the chat page can try it without a key.'],
  KIF_GEMINI_PAID: ['0', 'With 1, the Gemini key belongs to a paid project, whose prompts Google does not use to improve its products. Without it, a key that stores nothing cannot reach Gemini.'],
  KIF_PAYMENTS: ['off', 'With stand-in, automatic top-ups add credit without any money moving, for trying them out. stand-in-refuses refuses every payment. No real payment provider is built in.'],
  KIF_TAX_RATE: ['0', 'The tax rate in percent on monthly statements. Whether tax may be charged is a question for a tax adviser.'],
  KIF_SEARCH: ['tavily', 'Which provider answers web searches: tavily or brave. It works once the gateway has a key for it.'],
  KIF_SEARCH_USD: ['0', 'What one web search costs, counted in the ledger and against every monthly limit. 0 on a free plan.'],
  KIF_MAX_BODY_MB: ['32', 'The largest request body in MB on the model endpoints. Elsewhere it is 10 at most.'],
  KIF_FIRST_OUTPUT_TIMEOUT_MS: ['300000', 'How long a model may take to give its first output.'],
  KIF_STALL_TIMEOUT_MS: ['60000', 'How long a stream may go quiet before it is ended.'],
  KIF_KEEPALIVE_MS: ['15000', 'How often a quiet stream sends a keep-alive.'],
};
const KEY = {
  scopes: ['chat, usage:own', 'What the key may do: chat, usage:own, usage:team, admin.', a => a.scopes.join(', ')],
  monthly_cap_usd: ['none', 'The most this key can spend in a calendar month (UTC).', a => a.monthlyCap ?? null],
  person_monthly_cap_usd: ['none', 'The most this person can spend in a calendar month, over all their keys.', a => a.personCap ?? null],
  min_tier: ['none', 'The lowest model tier this key is answered from.', a => a.minTier ?? null],
  no_store: ['false', 'With true, nothing this key sends is stored: no cache, chats, files, memories or documents.', a => !!a.noStore],
  cache: ['none', 'With exact, the same request at temperature 0 is answered from the cache without a data version.', a => a.cache ?? null],
  expires_at: ['never', 'When the key stops working.', a => (a.expires ? new Date(a.expires).toISOString() : null)],
};
export const NAMES = [...Object.keys(KEY), ...Object.keys(GATEWAY)];
const HOW = { key: 'Set when a key is made: ask whoever runs the gateway for a new key.', gateway: 'An environment variable, read when the gateway starts: whoever runs it sets it and restarts.' };

const one = (a, name) => {
  if (Object.hasOwn(KEY, name)) return { name, of: 'key', value: KEY[name][2](a), default: KEY[name][0] };
  if (Object.hasOwn(GATEWAY, name)) return { name, of: 'gateway', value: process.env[name] || null, default: GATEWAY[name][0] };
  throw Object.assign(new Error(`no setting called "${String(name).slice(0, 80)}". The settings are: ${NAMES.join(', ')}`), { status: 404, code: 'not_found' });
};
// value null: not set, so the default holds
export const settings = (a, name) => name == null ? NAMES.map(n => one(a, n)) : [one(a, name)];
export const explain = (a, name) => { const s = one(a, name); return { ...s, what: (KEY[name] ?? GATEWAY[name])[1], how_to_change: HOW[s.of] }; };
