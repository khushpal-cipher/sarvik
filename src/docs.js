// The docs site at /docs: pages written from the shipped code (request and response shapes, headers, limits), a
// grouped sidebar, and a search over the same text. Names come from brand.js, so the docs follow a rename.
import { NAME, SLUG, MODEL_PREFIX as M, KEY_PREFIX as K, HEADER_PREFIX as H } from './brand.js';
import { renderPage } from './site.js';
import { RULE, OPENING_CHARS, OPENING_MS } from './live.js';

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const c = s => `<code>${esc(s)}</code>`;
const pre = s => `<pre class="code"><code>${esc(s.replace(/^\n/, ''))}</code></pre>`;
const table = (head, rows) => `<div class="wrap"><table class="data"><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${
  rows.map(r => `<tr>${r.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const h2 = (id, text) => `<h2 id="${id}">${text}</h2>`;
const BASE = 'http://127.0.0.1:8787';

// Sidebar groups, in order. Each page: slug ('' is /docs), group, title, desc (meta description), lede, body.
export const GROUPS = ['Start', 'Models and routing', 'Chat API', 'Chat page', 'Teams and budgets', 'Reference'];
export const PAGES = [
  { slug: '', group: 'Start', title: 'Overview', h1: `${NAME} documentation`,
    desc: `How to call the ${NAME} gateway: keys, models, chat completions, streaming, function tools, the Responses endpoint, files, saved chats, budgets and headers.`,
    lede: `${NAME} is a self-hosted gateway that speaks the OpenAI and Anthropic APIs. Each request starts at a cheap model, a failed check moves it to a stronger one, and every cost lands in a ledger on your machine.`,
    body: `
${h2('doors', 'Endpoints')}
<p>The gateway listens on ${c(BASE)} by default (set ${c('HOST')} and ${c('PORT')} to change it). These are its routes:</p>
${table(['Route', 'What it does', 'Key'], [
  [c('POST /v1/chat/completions'), `OpenAI chat completions, with streaming and function tools. See <a href="/docs/chat-completions">Chat completions</a>.`, 'gateway key'],
  [`${c('POST /v1/responses')}, ${c('POST /responses')}`, `OpenAI Responses, translated onto the same pipeline. See <a href="/docs/responses">The Responses endpoint</a>.`, 'gateway key'],
  [c('POST /v1/messages'), 'Anthropic Messages. The quality gate always runs here; a stream is live after its opening.', 'gateway key'],
  [c('POST /v1/messages/count_tokens'), `The input tokens, counted with the tokenizer gpt-oss uses: within 5% of the provider's count on ten recorded requests. Other models are corrected by what the ledger has seen them count. Without ${c('npm install')} it falls back to characters divided by 4.`, 'gateway key'],
  [`${c('GET /v1/models')}, ${c('GET /v1/models/{id}')}`, `The model list. See <a href="/docs/models">Models and the auto router</a>.`, 'gateway key'],
  [c('POST /v1/feedback'), `Mark an answer of your organisation: ${c('{"request_id": "<its x-request-id>", "good": true}')}. No text is stored, and a second mark by the same key replaces the first. See <a href="/docs/models#measured">How Auto ranks models</a>.`, 'gateway key'],
  [c('POST /api/chat/files'), `Attach a text file to a chat. See <a href="/docs/files">Attached files</a>.`, 'gateway key'],
  [`${c('GET /api/kept/{kind}')}, ${c('GET|PUT|DELETE /api/kept/{kind}/{name}')}`, `What you set up for your chats. See <a href="/docs/setup">Settings for your chats</a>.`, 'gateway key'],
  [`${c('GET /api/chats')}, ${c('GET|PUT /api/chats/{id}')}`, `Saved chat history. See <a href="/docs/chats">Saved chat history</a>.`, 'gateway key'],
  [`${c('GET|POST /api/orgs')}, ${c('POST /api/orgs/{name}/members')}`, `Organisations and budgets. See <a href="/docs/organisations">Organisations and budgets</a>.`, 'admin key'],
  [c('GET /v1/documents/{id}'), `A document made here, for 15 minutes. See <a href="/docs/documents">PDFs and slides</a>.`, 'the key that made it'],
  [c('GET /v1/me'), `What this key may do and what it has left this month. See <a href="/docs/keys#me">What a key has left</a>.`, 'gateway key'],
  [`${c('GET /v1/usage')} and the routes under it`, `Totals, every call, sessions step by step, cost per workflow, pull request or job, a live view and the monthly report. See <a href="/docs/usage">Usage and traces</a>.`, 'gateway key'],
  [`${c('GET /v1/me/export')}, ${c('DELETE /v1/me/data')}`, `Take out, or erase, everything this key's person has stored. See <a href="/docs/keys#data">Export and erase</a>.`, 'gateway key'],
  [`${c('GET /api/orgs/{name}/export')}, ${c('DELETE /api/orgs/{name}/data')}`, `The same for an organisation, or for one member under ${c('/members/{person}')}. See <a href="/docs/keys#data">Export and erase</a>.`, 'admin key'],
  [`${c('POST /api/keys')}, ${c('POST /api/keys/{prefix}/revoke')}`, `Make or revoke a key. See <a href="/docs/keys#rights">What a key may do</a>.`, 'admin key'],
  [c('GET /api/stats'), 'The ledger totals behind the dashboard.', 'admin key'],
  [`${c('GET /api/config')}, ${c('GET /api/settings')}`, 'Models, prices, providers and the settings in use. No secret values, only the names of the variables.', 'none'],
  [c('POST /mcp'), 'The MCP tools over HTTP, from a local origin only.', 'gateway key'],
  [`${c('GET /install.sh')}, ${c('GET /agent-setup')}, ${c('GET /device')}`, `Installing and signing in the command line tool. See <a href="/docs/command-line">Command line and agents</a>.`, 'none'],
  [c('GET /health'), `Returns ${c('{"ok": true}')}.`, 'none'],
])}
${h2('metadata', 'What every answer carries')}
<p>A successful answer has the provider's usual shape plus ${c('usage.cost')} (US dollars at list price) and a metadata block, sent twice under two names: ${c(SLUG)} and ${c('kif')}, with the same value. The same facts are flattened into response headers, so a client that never parses the body still sees the model, the rule that picked it and the cost. See <a href="/docs/headers">Response headers</a>.</p>
${h2('rename', 'Names from before the rename')}
<p>The old API names keep working: ${c('kif/<id>')} model ids, ${c('x-kif-*')} headers (read, and also sent on every response), ${c('kif')} and ${c('kif_*')} body fields, and keys that start with ${c('kif_')}. New names win when a request sends both.</p>
${h2('scope', 'What these pages cover')}
<p>Each page describes what the code does today, with the request and response fields it actually reads and writes. Where a feature has a known gap, the page says so.</p>` },

  { slug: 'command-line', group: 'Start', title: 'Command line and agents',
    desc: `Install the ${NAME} command line tool, sign in, check the setup, list models, read your usage, and connect Claude Code, Codex, pi, omp, Hermes or OpenClaw.`,
    lede: 'One small program for the terminal. It signs in to the gateway, says what is wrong with a setup, and connects a coding agent in one command that can be undone.',
    body: `
${h2('install', 'Install')}
<p>It needs Python 3.9 or newer and nothing else. From this repository:</p>
${pre('uv tool install ./cli')}
<p>${c('pipx install ./cli')} does the same. Once the person who runs the gateway has built the package (${c('npm run cli:build')}), any machine that reaches the gateway installs it with one line:</p>
${pre(`curl -fsS ${BASE}/install.sh | sh`)}
<p>The script checks the package against a SHA-256 checksum before it installs anything. Checksum and package come from the same gateway, so this catches a broken download, not a gateway someone has taken over. The tool is not published anywhere else.</p>
${h2('sign-in', 'Sign in')}
${pre(`${SLUG} login                    # asks for your gateway key
${SLUG} login --browser          # opens a page of the gateway instead
${SLUG} login gateway.example.com`)}
<p>The key goes to the macOS keychain or the Linux desktop key store. Without one it goes to a file only you can read, and the tool says which. The key is never accepted as an argument, where other programs could read it, and it is sent only over https or to your own machine. In a script, pipe it in with ${c('--key-stdin')}, or set ${c(SLUG.toUpperCase() + '_URL')} and ${c(SLUG.toUpperCase() + '_KEY')}.</p>
<p>With ${c('--browser')} the terminal shows a code of eight letters. Type it on ${c('/device')} next to your key. Codes last 10 minutes and work once. Never type a code someone sent you: it would give them your access.</p>
${h2('providers', 'Sign in with Google or GitHub')}
<p>Off until whoever runs the gateway registers an app at Google or GitHub and sets ${c('GOOGLE_SIGNIN_CLIENT_ID')} and ${c('GOOGLE_SIGNIN_CLIENT_SECRET')}, or the two ${c('GITHUB_SIGNIN_')} variables. The app's return address is ${c(BASE + '/api/signin/google/callback')} (or ${c('github')}); set ${c('KIF_PUBLIC_URL')} when the gateway has another address. The page then offers the button. It works for a member whose name in the organisation is their email address, and only if the provider says the address is verified. They get a new key under their own budget. Tested against a stand-in, not yet against Google or GitHub.</p>
${h2('commands', 'Commands')}
${table(['Command', 'What it does'], [
  [c('doctor'), 'Checks address, key, rights, budget and models, and says how to fix each fault. Its exit code is 1 when something is wrong.'],
  [c('models'), 'Every model your key can use, with price, context and who answers. Add --json for a program.'],
  [`${c('usage')} ${c('--by session|model|tag|day')}`, `What your calls cost at list price, the last 7 days by default. ${c('--since')}, ${c('--scope')} and ${c('--limit')} narrow it.`],
  [`${c('setup')}, ${c('undo')}, ${c('agents')}`, 'Connect a coding agent, put it back, and see which are connected.'],
  [`${c('whoami')}, ${c('logout')}`, 'Whose key this is; remove it from this machine.'],
  [c('statusline'), 'One line with the cost and calls of the last 24 hours, for a status bar.'],
])}
<p>When the gateway has a newer version of the tool, ${c('doctor')} says so, and other commands do at most once a day. Only your gateway is asked.</p>
${h2('agents', 'Connect a coding agent')}
${pre(`${SLUG} setup claude     # or codex, pi, omp, hermes, openclaw
${SLUG} undo claude`)}
<p>It lists the files and settings it would change and asks first. ${c('undo')} restores each file byte for byte; if you edited a file in between, only the tool's own settings are taken out. A file with comments in JSON, or a form it does not know, is left alone and it says so.</p>
${table(['Agent', 'Your key', 'All models in its picker', 'Status line', 'Checked'], [
  ['Claude Code', 'asked for when needed', 'yes', 'cost and calls', 'a real run fixed a bug; the picker was not seen on screen'],
  ['OpenClaw', 'asked for when needed', 'yes', 'no', 'a real conversation, in a separate home folder'],
  ['Codex', 'asked for when needed', 'no, name one with -m', 'model, provider and context only: it has no item for other figures', 'settings only'],
  ['pi', 'asked for when needed', 'yes', 'cost and calls', 'settings only'],
  ['omp', 'asked for when needed', 'yes', 'cost and calls', 'settings only'],
  ['Hermes', 'asked for when needed', `${c('/model custom:gateway:<model>')}`, 'no: it has no place for other figures', 'settings only'],
])}
<p>"Settings only" means the files follow the agent's documentation and were read back, but the agent itself was not run with them.</p>
${h2('sentence', 'Or let the agent do it')}
<p>Paste this into the agent. It reads the steps from your gateway, shows you the changes and asks before it makes them:</p>
${pre(`Read ${BASE}/agent-setup and follow it.`)}` },

  { slug: 'keys', group: 'Start', title: 'Keys and authentication',
    desc: `Create ${NAME} gateway keys, send them as a Bearer token or x-api-key, and read the refusals for bad, expired, capped or rate-limited keys and the admin key.`,
    lede: 'Every spending route needs a gateway key. The admin key opens the ledger-wide routes: stats and organisations.',
    body: `
${h2('create', 'Create a key')}
<p>Keys are made on the machine that runs the gateway. The key is printed once; only its SHA-256 hash is stored.</p>
${pre(`
node scripts/keys.js create my-team
node scripts/keys.js create my-team --person alice --cap 25 --expires 2027-01-31`)}
${table(['Option', 'Effect'], [
  [c('--person <name>'), `Binds the key to a person in the team, so the person's budget and the organisation cap apply. See <a href="/docs/organisations">Organisations and budgets</a>.`],
  [c('--cap <usd>'), 'A monthly cap for this key alone, in US dollars, counted per calendar month in UTC from the ledger.'],
  [c('--expires <date>'), `The key stops working at this date or ISO time, with ${c('401 key_expired')}.`],
])}
<p>New keys start with ${c(K)}. Keys from before the rename start with ${c('kif_')} and still work, because a key is looked up by its hash, not its prefix.</p>
${h2('send', 'Send a key')}
<p>Every door accepts both forms:</p>
${pre(`
Authorization: Bearer ${K}...
x-api-key: ${K}...`)}
${h2('refusals', 'Refusals')}
${table(['Status', 'Code', 'When'], [
  ['401', c('authentication_error'), 'No key, or a key the ledger does not know.'],
  ['401', c('key_expired'), 'The key passed its expiry.'],
  ['401', c('key_revoked'), `The key was revoked: ${c('node scripts/keys.js list')} shows every key's id, ${c('node scripts/keys.js revoke <prefix or key id>')} revokes one, as does ${c('POST /api/keys/{prefix}/revoke')} with the admin key. A call already running finishes; the ledger rows stay.`],
  ['403', c('permission_denied'), `The key does not have the right this route needs. See <a href="#rights">What a key may do</a>.`],
  ['429', c('quota_exceeded'), `The monthly cap of the key is reached, or this call's worst case does not fit in what is left of it; no provider was called. See <a href="/docs/organisations#refusals">Refusals</a>. ${c('retry-after')} is the number of seconds to the first of next month, UTC.`],
  ['429', c('rate_limited'), `More than ${c('KIF_RPM')} requests a minute for this person over all their keys, or for a key that belongs to no person, or more than ${c('KIF_TEAM_RPM')} for the whole workspace (each 600 unless set, 0 turns it off). The message says which; ${c('retry-after')} says when a request passes again.`],
])}
<p>At most ${c('KIF_CONCURRENCY')} calls of one key run at the same moment (default 64, 0 turns it off). One more gets a 429 ${c('too_many_concurrent')} with ${c('retry-after: 1')}. The place is free again when the answer is out or the client has hung up. Gateway processes that share one database file share this count, and a process that crashed holds no place.</p>
<p>The rate limit is counted in the ledger file: a restart does not clear it, and gateway processes on the same file share it. It looks at the last 60 seconds, so a burst around the change of minute does not get twice the number.</p>
${h2('rights', 'What a key may do')}
${table(['Right', 'Opens'], [
  [c('chat'), `Every door that sends a request to a model, saved chats, attached files, and the ${c('ask')} tool.`],
  [c('usage:own'), `${c('GET /v1/me')} for this key, and <a href="/docs/usage">${c('/v1/usage')}</a> for the calls of its person, over all their keys. A key without a person sees its own calls.`],
  [c('usage:team'), `${c('GET /api/orgs/{name}')} of its own organisation, the organisation's figures in ${c('/v1/me')}, and ${c('/v1/usage')} with ${c('scope=team')}.`],
  [c('admin'), `Everything the admin key opens, for every organisation. It includes both usage rights, not ${c('chat')}.`],
])}
<p>A key made without naming any right gets ${c('chat')} and ${c('usage:own')}, and so does every key made before rights existed. Name others with ${c('node scripts/keys.js create acme --scopes admin')} or over HTTP:</p>
${pre(`
curl -X POST ${BASE}/api/keys -H "x-admin-key: $KIF_ADMIN_KEY" \\
  -H "content-type: application/json" -d '{"team": "acme", "scopes": ["admin"]}'`)}
${h2('data', 'Export and erase')}
<p>${c('GET /v1/me/export')} returns one JSON file with what this key's person has stored: the chats they started, their files, cached answers, saved replies, marks, ledger rows and their own record. ${c('DELETE /v1/me/data')} counts the same things and erases nothing; send it again with ${c('{"confirm": "<the exact name>"}')} to erase them in one transaction, their keys included. That cannot be undone. Both need the rights ${c('chat')} and ${c('usage:own')}, and a key that belongs to a person.</p>
<p>With the admin key, ${c('/api/orgs/{name}/export')} and ${c('/api/orgs/{name}/data')} do it for a whole organisation, and ${c('/api/orgs/{name}/members/{person}/export')} and ${c('.../data')} for one member. When two people have had the same name, the answer is a ${c('409')} with both ids to choose from.</p>
<p>Ledger rows stay, because spending must still add up: they keep the model, tokens and amounts, and lose the person, key, tags and every field taken from the request. ${c('not_covered')} counts what cannot be tied to the person: chats a colleague started and they wrote in, and records from before the key was kept with them. Those go only with the whole organisation. Erasing does not reach backups, files you exported, what a model provider kept, or names in ${c('sources.json')}.</p>
${h2('me', 'What a key has left')}
<p>${c('GET /v1/me')} returns the key's team, person, rights and ${c('expires_at')}, when the month ends (${c('resets_at')}), and for the key and its person: ${c('monthly_cap_usd')}, ${c('spent_usd')}, ${c('held_usd')} (what running calls could still cost) and ${c('left_usd')}. Left is the cap minus the other two; without a cap it is ${c('null')}. An answer of a key with a cap also carries ${c(H + 'cap-left-usd')}: the smaller of what the key and its person have left. On a live stream it is what was left when the stream began.</p>
${h2('admin', 'The admin key')}
<p>Set ${c('KIF_ADMIN_KEY')} before starting the gateway and send it as ${c('x-admin-key')}. A gateway key with the right ${c('admin')} works in the same place, so the shared one is only needed to make the first of those. It is needed for ${c('/api/stats')}, every ${c('/api/orgs')} route, and the ${c('status')} and ${c('cost_by_tag')} MCP tools over HTTP. Without the variable those routes answer ${c('403')}; with a wrong key, ${c('401')}. The dashboard and the organisations page ask for it and keep it in the browser tab's session storage only.</p>
${h2('correlation', 'Correlation ids')}
<p>Every response, refusals included, carries ${c('x-correlation-id')}, ${c('x-request-id')} and ${c('request-id')} with one value. Send your own ${c('x-correlation-id')} (1 to 128 letters, digits, ${c('_ . : -')}) to have it used; otherwise the gateway makes one. It is also written to the ledger row and to ${c('correlation_id')} in the metadata block.</p>
${h2('idempotency', 'Idempotency-Key')}
<p>With ${c('Idempotency-Key')}, the same key and the same body within 24 hours replays the stored result, without a model call or a charge, and adds ${c('idempotent-replayed: true')}. The same key with a different body is a ${c('422')}; a request still running under that key is a ${c('409')}; a key over 255 characters is a ${c('400')}. A ${c('429')} or ${c('5xx')} result is not kept, so you can retry under the same key. Local-only mode (${c('KIF_OFFLINE=1')}) stores no answers, so it replays nothing.</p>` },

  { slug: 'models', group: 'Models and routing', title: 'Models and the auto router',
    desc: `The ${NAME} model list from /v1/models, model ids and pins, the task map, how ${M}auto scores a request and climbs the ladder, and where to see the rule used.`,
    lede: `${M}auto picks a tier for each request; ${M}<id> pins one model. Either way the answer is checked, and a failed check or a provider error climbs to the next tier.`,
    body: `
${h2('list', 'The model list')}
<p>${c('GET /v1/models')} needs a gateway key. It lists ${c(M + 'auto')} first, then every model with a live provider. Model ids and prices come from ${c('models.json')}.</p>
${pre(`
{
  "object": "list",
  "data": [
    { "id": "${M}auto", "object": "model", "created": 0, "owned_by": "${SLUG}",
      "${SLUG}": { "router": true, "task_policy": { ... }, "ladder": ["${M}gpt-oss-20b", "${M}qwen3.8-27b", "..."] } },
    { "id": "${M}gpt-oss-20b", "object": "model", "created": 0, "owned_by": "${SLUG}",
      "${SLUG}": { "tier": 0, "licence": "Apache-2.0",
        "price_usd_per_mtok": { "input": 0.17, "output": 0.36 },
        "price_source": "Groq list price for openai/gpt-oss-20b, ...", "price_public": true,
        "limits": { "context": 131072, "max_output": 65536 },
        "reasoning_effort": ["low", "medium", "high"], "live": true,
        "endpoints": [{ "lane": "groq", "upstream_model": "openai/gpt-oss-20b" }] } }
  ]
}`)}
<p>${c('GET /v1/models/{id}')} returns one model (either prefix, or none), and ${c('GET /v1/models/{id}/endpoints')} returns ${c('{"id", "object": "list", "data": [endpoints]}')}. An unknown id is a ${c('404')}. ${c('limits')} is the smallest limit among the model's live providers. A client that sends ${c('anthropic-version')} gets the Anthropic list shape instead. The metadata block appears under ${c('kif')} too. ${c('GET /api/config')} has the whole list, live or not, with providers and the task map, and needs no key; the <a href="/models">models page</a> shows it.</p>
${h2('ids', 'Choosing a model')}
${table(['You send', 'What happens'], [
  [`${c('"model": "' + M + 'auto"')} (or no model)`, 'The router picks the first tier.'],
  [c(`"model": "${M}<id>"`), 'That model answers first, with no routing. A failure still climbs from there.'],
  [c(`"model": "${M}task:code"`), 'The task map picks the model for that task.'],
  [`a Claude name listed under baselines in models.json, such as ${c('"claude-sonnet-5-5"')}`, `Routed as auto, and that model becomes the savings baseline. The answer says which model really answered: ${c(H + 'warning')} and ${c('model_substituted')} in the metadata block.`],
  ['any other name', `A ${c('404 model_not_found')}, before any model is called. Set ${c('KIF_UNKNOWN_MODEL=auto')} on the gateway if a client cannot change the name it sends: those names are then routed as auto, with the same warning.`],
  [c(`${H}model: ${M}<id>`), 'Header override, ahead of everything else.'],
  [c(`${H}task: code`), 'Sets the task: code, json, agent_step or text.'],
  [c(`${H}session: my-chat-1`), 'Groups the calls of one conversation in the ledger (stored as a hash, per gateway key). Without it, Claude Code\'s own session header is used, else the first user message.'],
  [c(`${H}min-tier: 2`), 'The lowest tier that may answer: 0, 1 or 2. See <a href="#min-tier">A minimum tier</a>.'],
  [c(`${H}baseline: <model>`), 'The baseline the saving is measured against, if it is one of the baselines in models.json.'],
])}
<p>A pinned model with no configured provider starts at the cheapest live model of at least its tier, and ${c('fallback')} says so. A request with an image goes only to a provider lane marked ${c('"vision": true')} in models.json (Groq's lane of qwen3.8-27b, or gemma3:4b in a local Ollama); if none is live, it is a ${c('400')}. A pinned model that cannot read images is replaced by the cheapest one that can, with ${c('fallback.reason: needs_vision')}; under ${c(H + 'gate: strict')} it is a ${c('400')} instead.</p>
${h2('paid', 'Paid models')}
<p>With ${c('OPENAI_API_KEY')}, ${c('ANTHROPIC_API_KEY')}, ${c('XAI_API_KEY')} or a paid ${c('GEMINI_API_KEY')} the gateway also reaches the models of those companies, and only when a request names one: Auto never picks them and never falls back to them. These connections have been tried only against a stand-in, not against the real providers.</p>
<ul>
  <li>A field the provider refuses, such as ${c('temperature')} on OpenAI's and Anthropic's, is left out, and ${c(H + 'warning')} says so.</li>
  <li>Newer Claude models refuse a ${c('tool_choice')} that forces a call; it is sent as an instruction instead. ${c('gpt-6.3-astra')} takes no tools here: OpenAI offers them for it only on another endpoint.</li>
  <li>A request to ${c('/v1/messages')} for a Claude model goes on as written, with its cache marks and signed thinking.</li>
  <li>Prompt tokens read from the provider's cache, and prompts over a model's long-prompt limit, are counted at their own prices.</li>
  <li>On a free key Google may use what it is sent to improve its products. A key that stores nothing is refused there with a ${c('403')} until ${c('KIF_GEMINI_PAID=1')} says the key is a paid one.</li>
</ul>
${h2('router', 'How auto picks a tier')}
<p>The first model is chosen in this order: the ${c(H + 'model')} header, a pinned ${c(M + '<id>')}, the task map, then the router. The task map is ${c('task-policy.json')}:</p>
${pre(`
{
  "default": "auto",
  "tasks": { "code": "qwen3.8-27b", "json": "gpt-oss-20b", "agent_step": "gpt-oss-120b", "text": "auto" },
  "on_failure": "next_tier",
  "max_rungs": 3
}`)}
<p>When no header sets it, the task is inferred: ${c('json')} when ${c('response_format')} asks for JSON, ${c('agent_step')} when tools are sent, ${c('code')} when the last message is about code, and ${c('text')} otherwise. A task mapped to ${c('auto')} goes to the router, which scores the request from 0 to 1 on its length, tools, conversation depth, words that mark a hard or an easy task, and its type:</p>
<ul>
  <li>below 0.35: the cheapest tier;</li>
  <li>above 0.65: tier 2;</li>
  <li>in between: the tier-0 model is asked for one word, EASY, MEDIUM or HARD (tier 0, 1 or 2). If that call fails, tier 1.</li>
</ul>
<p>Questions with maths, legal, medical or money words never start at tier 0, because a small model is often confidently wrong there. When a budget leaves no room to ask for the one word, the request starts at tier 1, not at the cheapest.</p>
<p>${c('reasoning_effort: "high"')} (or xhigh, max) raises the result to tier 1 or above.</p>
${h2('exact-cache', 'Keys with an exact cache')}
<p>A key made with ${c('--cache exact')} (or ${c('"cache": "exact"')} on ${c('POST /api/keys')}) reuses answers without a ${c(H + 'data-version')}: when a call is the same as an earlier one of its team in every field, has no tools, and its temperature is 0 or not set, it gets the stored answer for up to 7 days. The answer says ${c('cache.hit: true')} and ${c(H + 'cache: hit')} and costs 0.</p>
${h2('no-store', 'Keys that store nothing')}
<p>The ledger holds no text, but cached answers (7 days), answers under an ${c('Idempotency-Key')} (24 hours) and chats and files saved from the chat page do. A key made with ${c('--no-store')} (or ${c('"no_store": true')} on ${c('POST /api/keys')}) stores none of them: nothing is cached, an ${c('Idempotency-Key')} is a ${c('400')}, and saving a chat or a file is a ${c('403')}. Expired rows are deleted at start and every hour.</p>
${h2('min-tier', 'A minimum tier')}
<p>Three places can set the lowest tier a request may be answered from: ${c('KIF_MIN_TIER')} on the gateway, ${c('--min-tier')} (or ${c('min_tier')} on ${c('POST /api/keys')}) when a key is made, and the header ${c(H + 'min-tier')} on one request, each 0, 1 or 2. The highest of the three counts, for every task, and a fallback never goes below it. If no model of that tier can be reached, the answer is a ${c('503 min_tier_unavailable')}, not a lower model. A request that names its model gets that model, whatever the minimum.</p>
${h2('ladder', 'The ladder')}
<p>A failed quality check, or a ${c('429')}, ${c('5xx')}, ${c('404')} or timeout from the provider, moves to the next tier, up to 3 rungs. The keyless tier, when it is on, is tried last, after every keyed or local rung. A request too long for one model climbs too. A model that was told to call a tool and did not is asked once more, then the ladder climbs. Another ${c('4xx')} from the provider stops the climb and is returned as a ${c('400')} that names the field the provider refused, never its text.</p>
${h2('rule', 'Seeing the rule that picked the model')}
${h2('measured', 'How Auto ranks models')}
<p>When ${c('router-weights.json')} is there, Auto does not go by tier alone. For each kind of work (code, json, maths, advice, text) it takes the models that were right on at least 85% of at least 20 graded tasks, and starts with the one whose right answers cost least; if that one fails or its provider is down, the next is the one that was right most often. This also goes before the task map when the task was only inferred; set ${c('"prefer_measured": false')} in ${c('task-policy.json')} to keep the map. A kind without scores goes by the score above. ${c('KIF_ROUTER=tiers')} turns all of it off.</p>
<p>${c('node scripts/train-router.mjs')} writes the file from the graded answers in ${c('eval/results')}. With ${c('--db <ledger>')} it adds the marks people gave; one key counts for at most three marks per kind of work and model, so one person cannot steer it. Nothing retrains by itself.</p>
<p>Every answer says why: ${c('rule')} in the metadata block and the ${c(H + 'rule')} header, for example ${c('policy:code->qwen3.8-27b (task=code, header)')} or ${c('policy:default->auto (task=text, inferred); score 0.3 < 0.35')}, followed by any fallback or escalation. ${c('routing_mode')} is ${c('auto')} or ${c('pinned')}, and ${c('served_by.model')} is the model that answered. The same reason is kept in the ledger row.</p>` },

  { slug: 'chat-completions', group: 'Chat API', title: 'Chat completions',
    desc: `POST /v1/chat/completions on ${NAME}: the body fields it reads, request headers, the answer with usage.cost and metadata, the quality gate and error codes.`,
    lede: 'The OpenAI chat completions shape, in and out. A field the gateway cannot honour is refused by name before any model is called.',
    body: `
${h2('request', 'Request')}
${pre(`
curl ${BASE}/v1/chat/completions \\
  -H "Authorization: Bearer ${K}..." \\
  -H "content-type: application/json" \\
  -H "${H}tags: team=web,feature=search" \\
  -H "${H}data-version: 2026-12-01" \\
  -d '{"model":"${M}auto","messages":[{"role":"user","content":"Classify: refund request"}]}'`)}
${table(['Body field', 'What the gateway does with it'], [
  [c('messages'), `Required, a non-empty array; otherwise ${c('400')}.`],
  [c('model'), `Picks the route. See <a href="/docs/models">Models and the auto router</a>.`],
  [c('reasoning_effort'), `One of ${c('minimal low medium high xhigh max')}, mapped to low, medium or high for the providers. Anything else is a ${c('400')}.`],
  [`${c('max_tokens')}, ${c('max_completion_tokens')}`, `Sent to the model, lowered to the most that model can give when you ask for more: ${c(H + 'max-tokens-lowered')} then says from what to what. With a person or organisation budget and neither set, max_tokens becomes 4096, so the most a call can cost is known before it runs.`],
  [c('response_format'), 'JSON formats make the task json: the answer must parse, and a json_schema\'s required top-level keys and their types are checked.'],
  [`${c('tools')}, ${c('tool_choice')}`, `Function tools, at most 128, sent to the model. See <a href="/docs/tools">Function tools and the tool trail</a>.`],
  [c('stream'), `See <a href="/docs/streaming">Streaming and the raw stream</a>.`],
  [`${c('image_url')} parts`, 'Sent only to a model that reads images.'],
  [c('stop'), `Matched by the gateway, not the provider: the answer ends before the first match, and ${c('choices[0].stop_reason')} names the sequence that matched. On ${c('/v1/messages')} that is ${c('stop_reason: "stop_sequence"')} with ${c('stop_sequence')}. A stream drops the connection to the provider at the match. An answer that is not streamed is fetched whole, so the tokens after the stop are still paid for.`],
  [`${c('temperature')}, ${c('top_p')}, ${c('seed')}, ${c('user')}, ${c('frequency_penalty')}, ${c('presence_penalty')}, ${c('parallel_tool_calls')}`, 'Sent to the model as they are.'],
  [`${c('metadata')}, ${c('store')}, ${c('prompt_cache_key')}, ${c('safety_identifier')}`, 'Accepted and not sent on: nothing is stored.'],
  ['anything else', `A ${c('400 unsupported_parameter')} with the field in ${c('param')}: for example ${c('n')} above 1, ${c('logprobs')} or ${c('functions')}. On ${c('/v1/messages')} an unknown field is not refused; it is listed in ${c(H + 'warning')}.`],
])}
<p>The request body is JSON (${c('415 unsupported_media_type')} for a form) of at most 32 MB on the model endpoints and 10 MB elsewhere (${c('413 payload_too_large')}); ${c('KIF_MAX_BODY_MB')} lowers both.</p>
${h2('headers', 'Request headers')}
${table(['Header', 'Effect'], [
  [c(H + 'tags'), `Comma-separated ${c('key=value')} pairs. The ledger and the dashboard group cost by them; ${c('pr')}, ${c('ticket')}, ${c('feature')} and ${c('task')} also come back in ${c('cost_by_tag')}.`],
  [c(H + 'data-version'), `A git SHA, dataset version or ${c('static')}. Needed for the cache.`],
  [`${c(H + 'model')}, ${c(H + 'task')}, ${c(H + 'baseline')}`, 'Routing and the savings baseline.'],
  [c(H + 'summary'), `A saved chat's id. When its conversation is over about 6,000 tokens (${c('KIF_SUMMARY_OVER')}), the older messages go to the model as one summary and the newest stay word for word. A summary with a number, code or name that the chat does not have is refused, and the whole chat is sent. It can still leave something out: in our test 12 of 14 facts from the start of a long chat were found again, against 14 of 14 with the whole chat. The chat page sends this; other calls do not. The reply says so in ${c('summary')}.`],
  [c(H + 'compress: 1'), 'Drops older passages unrelated to the question (never rewrites them). Skipped with tools or without a data version.'],
  [c(H + 'gate'), `${c('strict')}: an answer no rung could pass is a ${c('422 gate_failed')}. ${c('off')}: the raw token stream.`],
  [c(H + 'sources'), `Documents to answer from. See <a href="/docs/files">Attached files</a>.`],
  [c(H + 'steps: 1'), `What the chat page sends, on ${c('/v1/chat/completions')}. The reply is an event stream that opens at once: a ${c('step')} event for each thing the gateway starts to do, then a ${c('head')} event with the status and headers of the usual reply, then that reply's body. A refused key is still a plain ${c('401')}.`],
  [c(H + 'cwd'), 'A repository folder to read branch, PR, ticket and repo tags from.'],
  [`${c('Idempotency-Key')}, ${c('x-correlation-id')}`, `See <a href="/docs/keys">Keys and authentication</a>.`],
])}
${h2('response', 'Response')}
${pre(`
{
  "id": "...", "object": "chat.completion", "created": 1765000000,
  "model": "gpt-oss-20b",
  "choices": [{ "index": 0, "message": { "role": "assistant", "content": "..." }, "finish_reason": "stop" }],
  "usage": { "prompt_tokens": 100, "completion_tokens": 50, "cost": 0.000035 },
  "${SLUG}": {
    "gateway": "${NAME}", "requested_model": "${M}auto", "correlation_id": "...",
    "routing_mode": "auto", "baseline_model_id": "claude-sonnet-5-5",
    "cache": { "hit": false },
    "served_by": { "model": "gpt-oss-20b", "lane": "groq", "region": "..." },
    "fallback": { "used": false },
    "rule": "policy:default->auto (task=text, inferred); score 0.3 < 0.35",
    "gate": { "passed": true, "correct_checked": false, "escalations": 0 },
    "cost_usd": 0.000035, "baseline_usd": 0.00105, "saved_usd": 0,
    "cost_by_tag": { "feature=search": { ... } }
  }
}`)}
<p>The numbers above show the shape only (example). The block is sent again under ${c('kif')}. It can also hold ${c('reasoning_effort')}, ${c('failures')} (each rung that failed, with why), ${c('compression')} (the measured effect when it ran), ${c('sources')} and ${c('withdrawn')} (see <a href="/docs/files">Attached files</a>), and ${c('warning')} (see <a href="/docs/streaming">Streaming</a>).</p>
${h2('gate', 'The quality gate')}
<p>There are two levels. ${c('gate.passed')} says the form of the answer is right: complete, not a refusal; JSON that fits its whole json_schema, nested parts too; code blocks that compile where a checker is available; tool calls that name a declared tool with the parameters it needs; no wrong sum in the text; and, when you asked to extract, no number or code that is not in the source. A failed check climbs the ladder. If no rung passes, the last answer is returned with ${c('gate.passed: false')} and the reason, unless ${c(H + 'gate: strict')} asked for a ${c('422')}.</p>
<p>${c('gate.correct_checked')} says the answer itself was checked. Two things can say so: the question was one sum and it was worked out again, or your own tests passed. Every other answer is checked for form only, so a confident wrong answer can pass. A saving is counted only on answers checked correct.</p>
<p>To send tests with a code request on ${c('/v1/chat/completions')}, add ${c('"tests": ["add(1, 2) === 3"]')}: 1 to 20 JavaScript expressions that must be true. The code of the answer is run with them in a sandbox on the gateway's machine, so this is off until ${c('KIF_RUN_TESTS=1')} is set. An answer that fails them goes to the next model.</p>
${h2('cache', 'Cache')}
<p>An answer is cached only when the request sends no tools and sends ${c(H + 'data-version')}. The question must be in the same words, within the same team and data version. Matching by meaning is off, because it gave wrong answers in our test: ${c('KIF_SEM_MIN')} turns it on, and then only questions with the same numbers in them can match. A hit costs 0 and says ${c('cache.hit: true')} and ${c(H + 'cache: hit')}.</p>
${h2('errors', 'Errors')}
<p>Every error has the shape ${c('{"error": {"message", "type", "code"}}')}; an upstream failure adds ${c('failures')}, and ${c(H + 'cost-usd')} says what the failed attempts cost.</p>
${table(['Status', 'Code', 'Meaning'], [
  ['400', c('invalid_request'), 'A bad body, header or model, or a client error the provider returned.'],
  ['400', c('unsupported_parameter'), `A body field the gateway cannot honour; ${c('param')} names it.`],
  ['400', c('hosted_tool_unsupported'), 'The request must call a tool that runs on a vendor\'s servers, such as web search on /v1/messages. When the call is optional the tool is left out and named in the warning.'],
  ['400', c('web_fetch_unsupported'), 'A hosted web fetch tool: send the page text yourself or use a client tool.'],
  ['400', c('too_many_tools'), 'More than 128 tools.'],
  ['400', c('context_too_long'), `The request does not fit any model that could answer it. Counted before anything is sent; ${c('needed_tokens')} and ${c('limit_tokens')} give both numbers. On a free Groq key the limit is 8,000 tokens a minute; on a paid plan set ${c('KIF_GROQ_TPM')} to yours.`],
  ['401', `${c('authentication_error')}, ${c('key_expired')}`, 'The key.'],
  ['402', c('rate_limited'), 'The keyless tier is over its limit.'],
  ['404', c('model_not_found'), 'No model here has that name. GET /v1/models lists the ids.'],
  ['409', c('temporary_records'), 'A monthly limit was set on a serverless host that wipes the database file between starts: it would forget what was spent.'],
  ['413', c('payload_too_large'), 'The body is over the size limit; the message says which.'],
  ['415', c('unsupported_media_type'), 'The body is not JSON.'],
  ['422', c('gate_failed'), `No rung produced valid JSON, or no rung passed under ${c('strict')}.`],
  ['422', c('tool_not_called'), 'No model made the tool call the request asked for.'],
  ['429', `${c('rate_limited')}, ${c('too_many_concurrent')}, ${c('quota_exceeded')}`, 'The provider or the key rate limit, or a cap or budget. Comes with retry-after.'],
  ['502', `${c('upstream_unavailable')}, ${c('model_not_found')}`, 'Every provider failed, or a model id in models.json is wrong for that provider.'],
  ['503', c('no_provider'), 'No provider is configured or running.'],
  ['504', c('first_output_timeout'), `No model gave any output in time: 300 s (${c('KIF_FIRST_OUTPUT_TIMEOUT_MS')} lowers it). For an answer fetched whole (no ${c('"stream": true')}, JSON, or ${c('strict')}) this is the limit for the whole answer.`],
  ['in the stream', c('stall_timeout'), `Streams only: the model started and then went quiet for 60 s (${c('KIF_STALL_TIMEOUT_MS')}, at most 300 s). It arrives as an error event, because the reply has already begun.`],
])}` },

  { slug: 'streaming', group: 'Chat API', title: 'Streaming and the raw stream',
    desc: `How ${NAME} streams: text is live once its opening is checked, tool calls and JSON are held, and ${H}gate: off gives the raw stream. Failures, refusals.`,
    lede: `With the gate on, the opening of a text is checked first, then the text is live. With ${H}gate: off, the model's own deltas pass straight through, unchecked.`,
    body: `
${h2('rule', 'What is held and what is live')}
<p>With ${c('"stream": true')} and the gate on, the opening of the text is held: the first ${OPENING_CHARS} characters or ${OPENING_MS / 1000} seconds, whichever comes first. It is checked for a refusal, repetition and the wrong script. If it is good, the text is released and passes through as it arrives. If it is bad, the answer stays held and the next model is tried. A model change is possible until the first released byte, and never after it.</p>
${table(['Answer', 'Sent', 'A bad opening', 'A bad ending'], RULE.map(r => [r.answer, r.sent, r.opening, r.ending]))}
<p>The whole answer is checked after its last byte. When that fails and the text is already out, the last event says so: ${c('gate')} in the metadata block has ${c('"passed": false')}, the reason and ${c('"late": true')}, and the ledger row has ${c('form_ok = 0')} and ${c('saved_usd = 0')}. If you must not show an answer that fails, send ${c(H + 'gate: strict')} and wait for it.</p>
<p>If no other model can answer, or the person's budget cannot cover one, you get the bad answer all the same, held whole, with the verdict in the last event.</p>
${h2('live', 'Live text')}
<p>The header is ${c(H + 'stream: live')}. The first chunk holds the opening, later ones each piece as it comes, and the last one ${c('usage')} and the metadata block, then ${c('data: [DONE]')}. Headers go out with the first byte, so the final cost, saving and verdict are in the last chunk, not in the headers. If a model was ended at a stop sequence, or broke off, the provider sends no token count for it: its cost is an estimate, and the block has ${c('cost_estimated')}.</p>
${h2('buffered', 'Held answers')}
<p>An answer that was held whole, one from the cache, and one replayed under an ${c('Idempotency-Key')} come with ${c(H + 'stream: buffered')}: one chunk with the whole answer (and any tool calls), then a finish chunk with ${c('usage')} and the metadata block, whose ${c('stream')} field says it was buffered, then ${c('data: [DONE]')}.</p>
${pre(`
data: {"id":"...","object":"chat.completion.chunk","created":1765000000,"model":"...","choices":[{"index":0,"delta":{"role":"assistant","content":"..."},"finish_reason":null}]}

data: {"id":"...","object":"chat.completion.chunk",...,"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{...},"${SLUG}":{...,"stream":"buffered: ..."}}

data: [DONE]`)}
${h2('alive', 'Keep-alive')}
<p>While nothing is being sent, the gateway writes ${c(': keep-alive')} every 15 seconds (${c('KIF_KEEPALIVE_MS')}), so a proxy does not drop the connection; on ${c('/v1/messages')} it is a ${c('ping')} event. The first one has to send the headers. After it, a failure is an error event in the stream instead of a status code, and headers such as the model and the lane are missing: read them from the metadata block.</p>
${h2('raw', 'The raw token stream')}
<p>Send ${c(H + 'gate: off')} with ${c('"stream": true')} on ${c('/v1/chat/completions')} or ${c('/v1/responses')}. The response has ${c(H + 'stream: raw')} and ${c(H + 'gate: off')}, and the headers go out with the first delta. Each chunk from the provider is passed on as it arrives, with ${c('model')} set to the model id. The last chunk carries the totals:</p>
${pre(`
data: {"id":"...","object":"chat.completion.chunk","created":1765000000,"model":"gpt-oss-20b","choices":[],
       "usage":{"prompt_tokens":100,"completion_tokens":50,"total_tokens":150,"cost":0.000035},"${SLUG}":{...}}

data: [DONE]`)}
<p>On ${c('/v1/responses')} the same deltas arrive as Responses events; see <a href="/docs/responses#streaming">The Responses endpoint</a>.</p>
${h2('cost', 'What the raw stream gives up')}
<ul>
  <li>No quality gate, so no escalation on a bad answer.</li>
  <li>No cache read or write.</li>
  <li>No saving claimed: the ledger row has ${c('form_ok = 0')}, ${c('saved_usd = 0')}, gates ${c('{"gate":"off"}')}, and a route reason that ends in "gate off: raw token stream, no gate, no escalation, no cache".</li>
</ul>
<p>Budgets still hold: the model's worst case is reserved before the call. If the provider sends no usage, the row is charged that worst case, so a person's cap stays a hard limit.</p>
${h2('failures', 'Failures')}
<p>With the gate on, a model that fails before the first byte is replaced by the next one. If all fail, or on a raw stream, a failure before the first byte is an ordinary JSON error (${c('429')}, ${c('504')}, ${c('400')} or ${c('502')}). After the first byte it can only be reported in the stream: a last ${c('data:')} line with ${c('{"error": {..., "code": "upstream_unavailable"}}')} and the metadata block, and no ${c('[DONE]')}, which some clients would read as a complete answer. On ${c('/v1/responses')} it is ${c('response.failed')} followed by an ${c('error')} event, and on ${c('/v1/messages')} an ${c('error')} event. The official SDKs throw on these. What the broken answer used is charged: an estimate, or the model's worst case when a person's budget applies.</p>
${h2('refusals', 'Refusals')}
${table(['Request', 'Answer'], [
  [`${c(H + 'gate: off')} on ${c('/v1/messages')}`, c('400') + ': that door always runs the gate.'],
  [`${c(H + 'gate: off')} without ${c('"stream": true')}`, c('400')],
  [`${c(H + 'gate: off')} with ${c('Idempotency-Key')}`, c('400') + ': a raw stream cannot be replayed.'],
])}
${h2('auto', 'Auto with the gate off')}
<p>Allowed, and marked. With ${c(M + 'auto')} the router still picks the model, but nothing checks the answer and nothing can escalate. Every such response carries ${c(H + 'warning')} and a ${c('warning')} field in the last chunk's metadata, saying which model the router picked and that no gate checked it. The ledger row keeps ${c('form_ok = 0')} and the route reason. Pin a model, or leave the gate on, if the answer must be checked.</p>
<p>The <a href="/chat">chat page</a> streams only with a pinned model; it asks for an Auto answer whole.</p>` },

  { slug: 'tools', group: 'Chat API', title: 'Function tools and the tool trail',
    desc: `Function tools on ${NAME}: the request shape, how the gate checks tool calls, sending tool results back, streamed calls, and the tool trail in the ledger.`,
    lede: 'Function tools go to the model as you send them. The gate checks every call the model makes, and the ledger keeps a trail of tools offered, called and answered.',
    body: `
${h2('request', 'Offering tools')}
${pre(`
{
  "model": "${M}auto",
  "messages": [{ "role": "user", "content": "What is the weather in Lisbon?" }],
  "tools": [{
    "type": "function",
    "function": {
      "name": "get_weather",
      "description": "Current weather for a city",
      "parameters": { "type": "object", "properties": { "city": { "type": "string" } }, "required": ["city"] }
    }
  }],
  "tool_choice": "auto"
}`)}
<p>A request with tools is the ${c('agent_step')} task (by default ${c('gpt-oss-120b')} first, from the task map). It is never cached and never compressed.</p>
${h2('gate', 'How tool calls are checked')}
<p>An answer with ${c('tool_calls')} passes only if every call names a tool that was declared, its ${c('arguments')} parse as JSON, and every ${c('required')} parameter is present. Otherwise the gate fails with a reason such as ${c('tool "get_weather" missing param "city"')} and the request climbs to the next tier. The name the model sent is never copied into the reason.</p>
${h2('roundtrip', 'Sending results back')}
<p>Run the tool, then send the assistant turn with its ${c('tool_calls')} and one ${c('tool')} message per call:</p>
${pre(`
"messages": [
  { "role": "user", "content": "What is the weather in Lisbon?" },
  { "role": "assistant", "content": null, "tool_calls": [
    { "id": "call_1", "type": "function", "function": { "name": "get_weather", "arguments": "{\\"city\\":\\"Lisbon\\"}" } } ] },
  { "role": "tool", "tool_call_id": "call_1", "content": "{\\"temp_c\\":18}" }
]`)}
${h2('streaming', 'Streamed tool calls')}
<p>With the gate on, tool calls are held until they are complete and checked, then sent whole, each with its ${c('index')}. If text went out before them, a bad call can only be reported in the last event, so read ${c('gate')} there before you run it. On the raw stream the provider's ${c('tool_calls')} deltas pass through as they arrive, and the calls are still recorded in the tool trail. On ${c('/v1/responses')} they arrive as ${c('response.function_call_arguments.delta')} events.</p>
${h2('trail', 'The tool trail in the ledger')}
<p>Each ledger row of a request that offered tools, or that sent tool results, has a ${c('tool_trail')} column:</p>
${pre(`
{
  "offered": ["get_weather"],
  "called":  [{ "id": "call_1", "name": "get_weather" }],
  "results": [{ "id": "call_1", "name": "get_weather" }]
}`)}
<ul>
  <li>${c('offered')}: the names of the tools in the request.</li>
  <li>${c('called')}: the calls the model asked for in this answer.</li>
  <li>${c('results')}: the tool results sent in this request, only the trailing ${c('tool')} messages (earlier ones were recorded on the turn they arrived), each named from the assistant call it answers.</li>
</ul>
<p>Requests with neither tools nor tool results have no trail. The trail holds names and ids only, never arguments or results; the ledger keeps no prompt or answer text. The column ${c('endpoint')} says which door the request came through (${c('openai')}, ${c('responses')}, ${c('anthropic')} or ${c('mcp')}). To read the last few:</p>
${pre(`
sqlite3 kifayat.db "select ts, endpoint, served_model, tool_trail from requests where tool_trail is not null order by id desc limit 5"`)}
${h2('limits', 'Limits')}
<p>Only function tools run here. On the Responses endpoint a hosted tool (web search, file search, code interpreter, computer use) next to function tools is left out and named in ${c('dropped_tools')} and the warning header; alone, it is a ${c('400')} that names the problem.</p>
${h2('tool-search', 'Many tools: tool search')}
<p>Send ${c(H + 'tool-search: 1')} (or set ${c('KIF_TOOL_SEARCH=1')}) and a list of more than 12 tools, or of more than about 2,000 tokens (${c('KIF_TOOLS_BUDGET')}), is not sent whole. The model gets the tools it has used, the best matches for the last message, and ${c('search_tools')}, which names the rest. The gateway answers that call itself, at most twice a request, and your client never sees it. ${c('tool_search')} in the metadata says how many were sent and what was searched. Answers are held until complete while it is on, and a raw stream ignores it.</p>` },

  { slug: 'responses', group: 'Chat API', title: 'The Responses endpoint',
    desc: `POST /v1/responses on ${NAME}: the fields it maps onto chat completions, what it refuses, the response object, buffered and raw streams, and use from Codex.`,
    lede: 'The OpenAI Responses API, translated onto the same pipeline: routing, gate, cache, budgets and ledger. It is stateless, so it stores nothing between requests.',
    body: `
${h2('request', 'Request')}
<p>${c('POST /v1/responses')}, or ${c('POST /responses')} for clients whose base URL has no ${c('/v1')}. Errors use the OpenAI shape.</p>
${pre(`
curl ${BASE}/v1/responses \\
  -H "Authorization: Bearer ${K}..." \\
  -H "content-type: application/json" \\
  -d '{"model":"${M}auto","instructions":"Be brief.","input":"Summarise: ..."}'`)}
${table(['Responses field', 'Becomes'], [
  [c('instructions'), 'A system message.'],
  [c('input'), `A string (one user message) or a list of items: ${c('message')} (role ${c('developer')} becomes system; content as a string or parts ${c('input_text')}, ${c('output_text')}, ${c('input_image')} with ${c('image_url')} and ${c('detail')}), ${c('function_call')}, ${c('function_call_output')}. ${c('reasoning')} items are accepted and dropped.`],
  [c('tools'), `Function tools: ${c('name')}, ${c('description')}, ${c('parameters')}, ${c('strict')}. A ${c('namespace')} tool goes out as plain functions named ${c('namespace__name')}; a call to one comes back with ${c('name')} and ${c('namespace')} apart.`],
  [c('tool_choice'), `A string, or ${c('{"type": "function", "name": ...}')}.`],
  [`${c('parallel_tool_calls')}, ${c('temperature')}, ${c('top_p')}`, 'Passed on as they are.'],
  [c('max_output_tokens'), c('max_tokens')],
  [c('text.format'), `${c('json_schema')} or ${c('json_object')} becomes ${c('response_format')}, so the JSON gate applies.`],
  [c('reasoning.effort'), c('reasoning_effort')],
  [c('metadata'), 'Echoed back.'],
])}
${h2('refused', 'What it refuses')}
<p>Each with a ${c('400')} that names the field: ${c('previous_response_id')} (nothing is stored: send the whole conversation in ${c('input')}); hosted tools with no function tool beside them; ${c('tool_choice')} of type ${c('allowed_tools')} or any hosted type; any other input item or content type; ${c('input_image')} without ${c('image_url')} (a ${c('file_id')} needs stored files). ${c('store')} always comes back ${c('false')}, and when you did not send ${c('"store": false')} the response says why in ${c('kif_notice')} (also sent as ${c(SLUG + '_notice')}).</p>
${h2('response', 'Response')}
${pre(`
{
  "id": "resp_...", "object": "response", "created_at": 1765000000, "status": "completed",
  "model": "${M}auto",
  "output": [
    { "type": "message", "id": "msg_...", "status": "completed", "role": "assistant",
      "content": [{ "type": "output_text", "text": "...", "annotations": [] }] },
    { "type": "function_call", "id": "fc_...", "call_id": "call_1", "name": "get_weather",
      "arguments": "{\\"city\\":\\"Lisbon\\"}", "status": "completed" }
  ],
  "usage": { "input_tokens": 100, "input_tokens_details": { "cached_tokens": 0 },
             "output_tokens": 50, "output_tokens_details": { "reasoning_tokens": 0 },
             "total_tokens": 150, "cost": 0.000035 },
  "store": false,
  "${SLUG}": { ... }
}`)}
<p>A cut-off answer has ${c('"status": "incomplete"')} and ${c('incomplete_details.reason')} (${c('max_output_tokens')} or ${c('content_filter')}). On a gateway cache hit all input tokens count as cached. The other request fields (${c('instructions')}, ${c('tools')}, ${c('tool_choice')}, ${c('temperature')} and so on) are echoed as sent.</p>
${h2('streaming', 'Streaming')}
<p>With ${c('"stream": true')} the events are ${c('response.created')}, ${c('response.in_progress')}, then per output item ${c('response.output_item.added')}, ${c('response.content_part.added')}, ${c('response.output_text.delta')} (or ${c('response.function_call_arguments.delta')}), the matching ${c('.done')} events, ${c('response.output_item.done')}, and last ${c('response.completed')} (or ${c('response.incomplete')}) with the full response, ${c('usage.cost')} and the metadata block. Each event has a ${c('sequence_number')}.</p>
<ul>
  <li>Gate on (default): text is live after its opening, tool calls and JSON are held until complete (<a href="/docs/streaming#rule">the rule</a>). ${c('response.completed')} carries the usage and the verdict on the whole answer. The header is ${c(H + 'stream: live')}, or ${c('buffered')} when the answer was held whole.</li>
  <li>${c(H + 'gate: off')}: raw. The deltas are written as the model sends them, and ${c(H + 'stream: raw')}. A failure mid-stream ends with ${c('response.failed')}. Everything on <a href="/docs/streaming">Streaming and the raw stream</a> applies.</li>
</ul>
${h2('codex', 'Codex')}
<p>Codex works through this endpoint: the block for its settings file is on <a href="/setup#h-codex">the setup page</a>. Measured on 2026-12-24 with Codex 0.180.0 and free Groq and Cloudflare keys: a small planted bug fixed three times out of three, in 16 to 35 seconds.</p>` },

  { slug: 'agent-tools', group: 'Chat API', title: 'Tools over MCP',
    desc: `Give an agent the ${NAME} tools over MCP: ask a model, make and read documents, keep files, memories and skills, and see its own usage and its settings.`,
    body: `
<p>The gateway is also an MCP server, at ${c('POST /mcp')}, with a gateway key. For Claude Code:</p>
${pre(`
claude mcp add --transport http ${SLUG} ${BASE}/mcp --header "Authorization: Bearer ${K}..."`)}
<p>Each key is offered only the tools its rights allow. A tool that calls a model runs under that key's caps and budgets and is a row in the ledger, and so is a web search; the others cost nothing.</p>
${h2('kept', 'Files, memories and skills')}
${table(['Tools', 'What they do'], [
  [c('files_list') + ' ' + c('file_read') + ' ' + c('file_write'), 'Text files kept on the gateway: up to 256 KB each and 200 of them. Writing over one needs ' + c('replace: true') + '. ' + c('file_read') + ' takes ' + c('find') + ' (only the lines with these words) and ' + c('from') + ' (the character to start at); a chat gets 14,000 characters of a file at a time.'],
  [c('memory_list') + ' ' + c('memory_add'), 'Short facts to remember, up to 2 KB each and 200 of them. The same fact twice is kept once.'],
  [c('skills_list') + ' ' + c('skill_get') + ' ' + c('skill_put'), 'Written instructions for a kind of task, up to 64 KB each and 100 of them. The list shows the names and when to use each one.'],
  [c('kept_delete'), 'Deletes one file, memory or skill, for good.'],
])}
<p>They belong to the person the key belongs to, so all of that person's keys see the same ones and nobody else's key does. A key that belongs to no person keeps its own. A key that stores nothing (no-store) cannot keep any. They are in the export of a person's data and go when it is deleted. They are stored as plain text in the gateway's ledger file: do not keep a password in them.</p>
${h2('chat', 'Letting a request use them')}
<p>Send ${c(H + 'tools')} with a chat, Responses or Messages request and the gateway runs these tools itself while the model answers, so any client can use them. The value is a list of ${c('files')}, ${c('memory')}, ${c('skills')}, ${c('connections')}, ${c('settings')}, ${c('web')} (<a href="#web">web search</a>), ${c('mcp')} (every server you connected) and ${c('mcp:<name>')} (one). Without the header the gateway adds no tools.</p>
${pre(`
${H}tools: memory,files,mcp:tracker`)}
<p>Each time the model uses tools it is asked again, up to 6 times. Every round is a request of its own in the ledger, under the same caps; the cost in the answer is all of them together, and ${c('tools_run')} in the metadata lists what ran. A result over 20,000 characters is cut. Nothing here can delete. A tool of your own with the same name is used instead of ours. It cannot be combined with ${c(H + 'gate: off')}, and a streamed answer arrives whole.</p>
${h2('web', 'Web search')}
<p>${c('web_search')} gives up to 10 results, 5 by default: title, address, date and a passage of each. ${c('since')} limits it to the last day, week, month or year. Over MCP an agent calls it itself; on a chat, Responses or Messages request, ${c(H + 'tools: web')} lets the model search while it answers. It never searches without one of the two.</p>
<p>The words searched for go to the search provider. The gateway does not keep them. Each search is a row of its own in the ledger, with ${c('web_search')} as the requested model and ${c('search/tavily')} as what answered. The passages are text from other people's pages, so check an answer that rests on them.</p>
<p>It is off, and not offered, until whoever runs the gateway sets ${c('KIF_SEARCH_KEY')}. ${c('KIF_SEARCH')} names the provider, ${c('tavily')} (the default) or ${c('brave')}, ${c('KIF_SEARCH_URL')} replaces its address, and ${c('KIF_SEARCH_USD')} is the price of one search, 0 on a free plan. With ${c('KIF_OFFLINE=1')} it stays off.</p>
${h2('servers', 'Your own MCP servers')}
<p>Connect one on the <a href="/chat">chat page</a> under Settings, What it may look at, or with a request:</p>
${pre(`
PUT ${BASE}/api/mcp-servers/tracker
Authorization: Bearer ${K}...

{ "url": "https://example.com/mcp", "token": "...", "tools": ["search", "get_issue"] }`)}
<p>Leave ${c('tools')} out and only the tools the server marks as reading are on. That mark is the server's own word: connect servers you trust, because what a tool returns goes to the model. ${c('GET /api/mcp-servers')} lists yours and ${c('DELETE /api/mcp-servers/{name}')} removes one. Up to 10 servers, 50 tools each. The token is stored encrypted, which needs ${c('KIF_SECRET_KEY')} on the gateway, and is never shown again.</p>
<p>The address must be https and public; ${c('KIF_MCP_LOCAL=1')} on the gateway also allows http and private addresses. A server that asks for an OAuth sign-in cannot be connected, only one that takes a fixed token or none.</p>
${h2('about', 'Connections and settings')}
<p>${c('connections_list')} names the shared sources this person may read, with their type, how many documents they hold and when they last synced. ${c('settings_get')} gives the settings of the key and of the gateway that are in force, and ${c('settings_explain')} says what one does, its default and how to change it. A setting that holds a key, a password, an address or a path is never shown.</p>
${h2('more', 'The other tools')}
<p>${c('ask')} sends a question through the router. ${c('make_pdf')}, ${c('make_slides')} and ${c('read_pdf')} are on <a href="/docs/documents">PDFs and slides</a>. ${c('whoami')}, ${c('call_usage')}, ${c('why_model')} and ${c('usage_summary')} show the key's own limits and calls, see <a href="/docs/usage">Usage and traces</a>.</p>` },
  { slug: 'documents', group: 'Chat API', title: 'PDFs and slides',
    desc: `Make PDFs and slide decks with charts from Markdown through ${NAME}, over MCP or with one header, and fetch them from a link that needs your gateway key.`,
    lede: 'An agent can hand back a finished document instead of a wall of text. The gateway makes the file itself: no other service sees it, and no model is called for it.',
    body: `
${h2('mcp', 'From an agent')}
<p>At ${c('POST /mcp')} the tools ${c('make_pdf')} and ${c('make_slides')} take ${c('text')} (Markdown, up to 200,000 characters) and an optional ${c('title')}. They need the right ${c('chat')}, cost nothing and are not a row in the ledger.</p>
${pre(`
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "make_pdf",
  "arguments": { "title": "October report", "text": "## Spend\\n\\nIt fell by **38%**." } } }`)}
<p>Headings, lists, tables, quotes, code, bold text and rules are laid out on A4 pages. A link keeps its address in brackets, and images are left out. Over stdio (${c('npm run mcp')}) there is no gateway to hold a link, so the file is saved in the folder the process was started in, never over a file that is there.</p>
${h2('header', 'From any request')}
<p>Send ${c(H + 'document: pdf')} (or ${c('pptx')} for slides) with a chat, Responses or Messages request and the answer is also made into that file. The answer itself comes back unchanged. The link is in ${c('document')} in the metadata block and in the header ${c(H + 'document-url')}; on a live stream the headers have already gone, so it is only in the last event.</p>
${pre(`"document": { "name": "October-report.pdf", "bytes": 4191, "expires_at": "2026-12-27T15:45:00.000Z",
  "url": "${BASE}/v1/documents/doc_<32 hex>", "pages": 2 }`)}
<p>The title is the answer's first heading. Nothing is added to your prompt, so ask for a chart block yourself when you want a chart. If no document can be made (a tool call has no text, for instance), the answer still arrives and the warning says why. A replay under an Idempotency-Key carries the first link, which may have expired.</p>
${h2('charts', 'Charts')}
<p>A code block named ${c('chart')} becomes a bar, line or pie chart:</p>
${pre(`
\`\`\`chart
{ "type": "bar", "title": "Spend by month (US dollars)", "labels": ["Oct", "Nov", "Dec"],
  "series": [ { "name": "List price", "values": [150, 149, 160] }, { "name": "Paid", "values": [80, 71, 62] } ] }
\`\`\``)}
<p>Up to 60 labels and 6 series, and a pie takes one series of up to 8 values. Bars always start at 0. From the two tools, a chart that cannot be drawn is an error that says why; in an answer it stays as its text.</p>
${h2('slides', 'Slides')}
<p>A ${c('.pptx')} file opens in PowerPoint, Keynote and Google Slides. Each first or second level heading starts a slide, and so does a line of ${c('---')}. A first level heading with nothing but one short paragraph before the next slide becomes the title slide. What does not fit goes on to a slide marked "(continued)". Text and tables can be edited; a chart is drawn as shapes, so its numbers cannot. Slides use the fonts of the machine that opens them, so any script works.</p>
${h2('links', 'The link')}
<p>${c('GET /v1/documents/{id}')} returns the file. The link works for 15 minutes, then the file is deleted. It opens only with the key that made the document, or with another key of the same person, sent like on any other call. Anyone else gets the same ${c('404')} as for a link that never existed, so a link that leaks opens nothing.</p>
<p>One key can have 100 documents waiting. A key that stores nothing (${c('no_store')}) cannot make them. <a href="/docs/keys#data">Export and erase</a> covers them too.</p>
${h2('read', 'Reading a PDF')}
<p>The MCP tool ${c('read_pdf')} takes ${c('data')} (the PDF, base64, up to 5 MB) and an optional ${c('pages')} such as ${c('1-3,7')}, and returns the text page by page. No model is called and nothing is stored, unless you set ${c('scans')} to ${c('true')}: then up to 10 scanned pages go to a model that reads images, as normal requests with a cost. When the tools run as a local process, ${c('path')} names a file on that machine instead. To ask questions about a PDF in the chat, <a href="/docs/files">attach it</a>.</p>
${h2('letters', 'Which letters a PDF can show')}
<p>The PDF uses the fonts every reader has, so nothing is embedded and files stay small. Those fonts hold the letters of Western Europe. Other scripts, such as Hindi, Greek or Chinese, and emoji become ${c('?')}, and the reply says how many and which. The rupee sign is written as ${c('Rs')}.</p>` },

  { slug: 'files', group: 'Chat page', title: 'Attached files',
    desc: `Attach text files to a ${NAME} chat: the upload route, formats and limits, versions, using files in a request, what the answer reports, and team scoping.`,
    lede: 'A file attached to a chat becomes a document source of its own. Requests that name it get its text, and the answer says which version it used.',
    body: `
${h2('upload', 'Upload')}
${pre(`
POST /api/chat/files
Authorization: Bearer ${K}...
content-type: application/json

{ "chat": "chat-1a2b3c", "name": "refund-policy.md", "data": "<the file, base64>" }`)}
${pre(`
{ "source": "upload/<12 hex>/chat-1a2b3c/refund-policy.md", "name": "refund-policy.md",
  "bytes": 2048, "chars": 2031, "parts": 2, "document": 41, "version": "...", "replaced": false, "unchanged": false }`)}
<p>${c('source')} is the name to send in ${c(H + 'sources')}. The ${c('<12 hex>')} part is a hash of your team.</p>
${h2('limits', 'Formats and limits')}
<ul>
  <li>Text files (${c('.txt .md .markdown .csv .tsv .json .html .htm .xml .yaml .yml .log')}) and PDFs (${c('.pdf')}). Anything else is ${c('400 unsupported_file')}; Word, spreadsheet and image files need a parser the gateway does not have yet.</li>
  <li>A text file or a PDF up to 5 MB (5,242,880 bytes); a PDF up to 200 pages. Larger is ${c('413 payload_too_large')}.</li>
  <li>A PDF is read on this gateway, page by page, and each page keeps its number. The letters come in the order the file draws them, so a page in columns or a table can read out of order. A PDF with a password or restrictions is ${c('400 unsupported_file')}.</li>
  <li>A scanned page is a picture, with no text in the file. The first 10 of them are sent to a model that reads images, as normal requests under your key with a cost and a ledger row; ${c('scans')} in the answer says how many were read and what it cost. A model can misread a name or a number, and the text it wrote is marked. Fax pictures (CCITT, JBIG2) and JPEG 2000 cannot be read.</li>
  <li>The bytes of a text file must be UTF-8 text with no NUL bytes and some text in them. HTML loses its tags, scripts and styles.</li>
  <li>${c('chat')} and ${c('name')}: 1 to 100 letters, digits, spaces or ${c('. _ - ( )')}.</li>
</ul>
${h2('versions', 'Versions')}
<p>Each file goes through the same ingestion as every other source. Uploading the same name in the same chat again makes a new version (${c('replaced: true')}); the old version loses its text and can never be retrieved again. The same bytes again change nothing (${c('unchanged: true')}). Other files in the chat stay.</p>
<p>${c('DELETE /api/chat/files/{source}')}, with the source name URL-encoded, deletes a file's text for good. Any key of the team that attached it can do that.</p>
${h2('use', 'Using files in a request')}
<p>Name the sources in ${c(H + 'sources')}, comma separated:</p>
${pre(`
${H}sources: upload/<12 hex>/chat-1a2b3c/refund-policy.md,upload/<12 hex>/chat-1a2b3c/prices.csv`)}
<p>Attached files are sent in full (current version) while they are short: you picked them, so a low match score never drops one. A file is kept in parts of up to 2,000 characters, and when the files named in a request have more than 8 parts together, the 8 closest to the question, by its own words and by meaning, are sent, in the order they stand in the files. A question about a whole long file, such as a summary, then sees only those parts. Any other source you name is searched by meaning, and ${c('*')} searches every ingested source except uploads. An upload source works only for the team that made it; another team naming it gets nothing.</p>
<p>Every other source is read only by the people its config allows: ${c('"access": {"teams": [...], "people": [{"team", "person"}]}')}. A listed team admits every key of that team; a listed person only that person's keys. A source with no access list is closed to everyone until one is set. A source name with no recorded owner (never synced, or of a type this gateway has no adapter for) is never retrieved either.</p>
${h2('report', 'What the answer reports')}
<p>${c(H + 'sources-used')} is a JSON list of ${c('{doc, source, id, title, version}')}, and ${c('sources')} in the metadata block has the same entries plus a match ${c('score')} (${c('null')} for an attached file). The ledger row keeps them too.</p>
${h2('withdrawn', 'Answers based on a replaced version')}
<p>Send each earlier reply back with its document ids as ${c(SLUG + '_sources')} (or ${c('kif_sources')}) on that assistant message. If one of those documents has since been replaced, the reply's text is swapped for a short note before anything goes upstream, and ${c('withdrawn')} in the metadata block (and ${c(H + 'withdrawn')}) lists the turn and the replaced versions. The field itself is never sent to the model. The chat page does this for you.</p>
<p>On the <a href="/chat">chat page</a>, files are attached with the + button and stay with the saved chat.</p>` },

  { slug: 'voice', group: 'Chat page', title: 'Dictation and voice chat',
    desc: `Dictation and voice chat on the ${NAME} chat page: what the button and the tick box do, which browsers have them, and where the sound of your voice goes.`,
    lede: 'The chat page can listen and read aloud with what the browser has built in. No model on the gateway is used for it, and it costs nothing.',
    body: `
${h2('use', 'What it does')}
<ul>
  <li>Dictate puts what you say in the message box. You read it, change it and send it yourself.</li>
  <li>Voice chat sends what you said when you stop talking, reads the answer aloud and listens again. Silence, an error or unticking the box ends it.</li>
</ul>
<p>A browser with no speech recognition does not show the two. Answers are read only by a voice that works on your computer; without one they stay on the screen.</p>
${h2('sound', 'Where the sound goes')}
<p>The gateway never gets the sound, only the text you send. The browser does the listening, and most browsers send the sound to a service of their maker. If the browser says it can recognise your language on the computer itself, the page asks it to do that.</p>` },

  { slug: 'guests', group: 'Chat page', title: 'Guests',
    desc: `Let people try the ${NAME} chat without a key of their own: how to turn guests on, what one guest and all guests can spend, and what they cannot do or keep.`,
    lede: 'With guests on, the chat page has a button that gives a visitor a key of their own for a day.',
    body: `
${h2('on', 'Turning it on')}
<p>It is off until ${c('KIF_GUEST_USD')} is set: the most all guests together may cost in a calendar month, in dollars. Anyone who can open the chat page can then use the gateway up to that amount, so set it with that in mind.</p>
${h2('limits', 'What a guest gets')}
<ul>
  <li>A key that works for 24 hours and stops at $0.05, from ${c('POST /api/guest')}. The browser forgets it when the tab is closed.</li>
  <li>Chat with every model the gateway has. No web search, no files, no saved chats, no setup and no documents.</li>
  <li>Nothing a guest writes is kept. Each request is a row in the ledger under the team ${c('~guests')}, with its cost and without its text.</li>
  <li>At most 10 new guests a minute; one more is a ${c('429')}.</li>
</ul>
<p>Guests need a database that is kept: on a host with temporary records nobody could tell what was spent, so it stays off there.</p>` },

  { slug: 'python', group: 'Chat page', title: 'Running Python',
    desc: `Run the Python code of an answer on the ${NAME} chat page: it runs in your own browser, not on the gateway. How to install it, and what a program can do.`,
    lede: 'A Python block in an answer gets a button that runs it. The program runs in your browser, in a closed box, not on the gateway.',
    body: `
${h2('install', 'Installing it')}
<p>Whoever runs the gateway fetches Python for the browser once, about 14 MB, and restarts the gateway. Without it the page shows no button.</p>
${pre(`
node scripts/get-python.mjs`)}
<p>It is Pyodide, under the MPL-2.0 licence, one version checked against its published checksum. The files go to ${c('python-runtime')} next to the gateway, or to ${c('KIF_PYTHON_DIR')}.</p>
${h2('limits', 'What a program can do')}
<ul>
  <li>It has the Python standard library and no other package.</li>
  <li>It starts fresh each time, is stopped after 30 seconds, and may print 20,000 characters.</li>
  <li>It cannot reach the web, this gateway, the page or your files.</li>
</ul>
<p>What it prints stays on your screen: it is not sent to the model and not saved with the chat.</p>` },

  { slug: 'compare', group: 'Chat page', title: 'Comparing two models, and pictures',
    desc: `Compare two models on the ${NAME} chat page without knowing which one is which, see the scoreboard, and have a picture made from a few words you type in.`,
    lede: 'Two extras of the chat page: a comparison in which the names of the models stay hidden until you pick, and pictures.',
    body: `
${h2('blind', 'Compare two models')}
<p>Press <b>+</b> under the message box, tick <b>Compare two models</b> and send a message. Two models answer the same chat, each as a request with its own cost. If you had chosen a model it is one of the two; otherwise both are drawn at random, and so is which one is A. Pick the better answer and the names show. The chat goes on with your pick. No tools are used in a comparison.</p>
<p>A pick counts as a good mark for the answer you chose. The other answer gets no bad mark, because it may have been fine too. Nothing about Auto changes by itself: marks count only when someone runs ${c('scripts/train-router.mjs --db')}.</p>
<p><b>Which models you preferred</b> under Settings, or ${c('GET /v1/scoreboard')}, gives for each model how often it was picked and compared in your organisation. With few comparisons the share says little. Over the API, send ${c('{"request_id": "<the better one>", "good": true, "over": "<the other one>"}')} to ${c('POST /v1/feedback')}.</p>
${h2('pictures', 'Pictures')}
<p>Write what the picture should show and press <b>+</b>, then <b>Make a picture of my message</b>. The button is there when the gateway has ${c('CLOUDFLARE_API_TOKEN')} and ${c('CLOUDFLARE_AI_BASE_URL')}. The model is FLUX.1 schnell, a small and fast one: expect mistakes in any text inside a picture.</p>
<p>${c('POST /v1/images/generations')} takes the shape of OpenAI's call: ${c('prompt')} (up to 2,048 characters), ${c('n')} 1 and ${c('response_format')} ${c('b64_json')}. One picture is about 58 of Cloudflare's 10,000 free neurons a day. The ledger counts it at the list price, $0.000634, and every monthly limit applies.</p>
<p>Up to 50 pictures are kept for you alone under Settings, Pictures, with the words you wrote. A key that stores nothing gets its picture, and it is not kept. Your words go to Cloudflare.</p>` },

  { slug: 'fine-tuning', group: 'Models and routing', title: 'Fine-tuning for one organisation',
    desc: `How to find work worth tuning a model for, collect examples people agreed to give, tune on your own machine, and serve the result to one organisation only.`,
    lede: `${NAME} finds the work, collects the examples, keeps a tuned model to one organisation and measures it. The tuning itself is done by another tool.`,
    body: `
<p>The tuning and serving commands below were read in the documentation of MLX and Ollama on 27 December 2026. No model has been tuned with them for this project yet, so expect to adjust them.</p>
${h2('find', '1. Find out where it could pay')}
${pre(`node scripts/tune-find.mjs --db <ledger> --tune-usd 4`)}
<p>For each organisation and kind of work it compares what the calls cost at list price with what they would cost at the price of a small model, and says whether that pays for one tuning run within six months. Send ${c('x-kif-task')} with your requests to see your own kinds of work. It calls no model, and it says nothing about quality.</p>
${h2('examples', '2. Collect examples')}
<p>On the chat page, <b>Keep for training</b> stands under the first answer of a chat that used no file, source, tool or project. Pressing it and saying yes is the only way a question and its answer become an example. The person sees their examples under Settings and can delete them there.</p>
${pre(`node scripts/tune-export.mjs --db <ledger> --team acme`)}
<p>This writes ${c('train.jsonl')}, ${c('valid.jsonl')} and ${c('test.jsonl')} for that organisation. Answers from closed models are left out, because their terms can forbid training on them, and so are answers under licences nobody reviewed here. Read the files first: they hold what people wrote. An example deleted later is still in files and models made before.</p>
${h2('tune', '3. Tune on a Mac with Apple silicon')}
${pre(`pip install "mlx-lm[train]"
mlx_lm.lora --model <base model> --train --data <folder> --iters 600 --batch-size 1 --num-layers 4 --grad-checkpoint
mlx_lm.lora --model <base model> --adapter-path adapters --data <folder> --test
mlx_lm.fuse --model <base model>`)}
<p>With 16 GB of memory, stay at about 4 billion parameters or less; it will be slow and tight. MLX lists Mistral, Llama, Phi2, Mixtral, Qwen2, Gemma, OLMo, MiniCPM and InternLM2 for this. Check the licence of the base model before you serve what you made from it.</p>
${h2('serve', '4. Serve it to one organisation')}
<p>Write a file called ${c('Modelfile')} with the line ${c('FROM /path/to/fused_model')}, run ${c('ollama create acme-support')}, and add the model to ${c('models.json')}:</p>
${pre(`{ "id": "acme-support", "teams": ["acme"], "tier": 0, "licence": "<of the base model>", "price": { "in": 0, "out": 0 },
  "upstream": { "ollama": "acme-support:latest" },
  "lanes": { "ollama": { "context": 32768, "max_output": 8192 } } }`)}
<p>${c('teams')} names the organisations that have it. For everyone else it does not exist: it is in no list, and asking for it by name gives the same 404 as a name nobody serves. Auto never picks it, so ask for ${c(M + 'acme-support')}. Restart the gateway after a change to the file. Erasing an organisation does not delete its tuned model: remove it from ${c('models.json')} and from Ollama yourself.</p>
${h2('measure', '5. Measure it against the model it came from')}
<p>Write tasks a program can check, one JSON object per line, in a folder of your own. Do not use questions from the training files. The base model needs an entry in ${c('models.json')} too.</p>
${pre(`{"id":"refund-1","group":"support","prompt":"... End with: Answer: <yes or no>","check":{"kind":"text","any":["yes"]}}

node scripts/eval.mjs --set <folder> --models <base id>,acme-support`)}
<p>It prints how often each was right with a 95% range, then the difference and whether it is better, worse or not shown. With 25 tasks only a large difference can show. The answers stay in that folder.</p>` },

  { slug: 'setup', group: 'Chat page', title: 'Settings for your chats',
    desc: `What you can set up for your chats on ${NAME}: instructions, memories, skills, projects, assistants, workflows and prompts, and who else can read them.`,
    lede: 'The chat page can keep things for you and use them in every chat. They belong to the person your key belongs to: nobody else can list, read or change them.',
    body: `
${h2('kinds', 'What you can keep')}
${table(['Kind', 'What it is'], [
  [c('instructions'), 'One text of up to 8 KB that goes with every message you write on the chat page. Its name is ' + c('standing') + '.'],
  [c('memory'), 'Short facts about you, up to 200. With "Use these in my chats" ticked, the newest ones go with each message, up to 4,000 characters.'],
  [c('skill'), 'Instructions for a kind of task. Tick one to use it in the chat you are in.'],
  [c('project'), 'Chats, files and instructions that belong together. While one is open the list shows only its chats, and a file you attach goes to the project. Deleting a project deletes its files; its chats stay.'],
  [c('assistant'), 'Instructions together with a model and a choice of tools. Use one and it stays on, also in a new chat, until you stop it.'],
  [c('workflow'), 'Up to 10 messages that are sent one after the other in the chat you are in. ' + c('[input]') + ' in a step stands for the text in the message box. A step that fails ends the run.'],
  [c('prompt'), 'A text to put in the message box with one click.'],
  [c('example'), 'A question and answer you gave for tuning a model with "Keep for training", up to 500. Whoever runs the gateway can read and export these.'],
])}
<p>The text of a project, an assistant and a workflow is JSON: ${c('{"id", "instructions", "files"}')}, ${c('{"instructions", "model", "tools"}')} and ${c('{"steps": []}')}. The gateway keeps it as it is; the chat page reads it. A project belongs to you, but its files and chats are open to every key of your team that knows their names, like all files and chats.</p>
${h2('memory', 'Memories from your chats')}
<p>It is off until you tick "Remember facts about me from what I write". A small model then reads each message you send, on its own, and looks for lasting facts about you. That is one more request, with its own cost. It never reads the answer, a file or a web page. The page says what it remembered, and every memory has a Delete button. It is told to leave out passwords, health, religion and politics, but a model can get that wrong: look at the list now and then.</p>
${h2('routes', 'Routes')}
${pre(`
GET    /api/kept/skill              your skills, newest change first
GET    /api/kept/skill/<name>       one of them
PUT    /api/kept/skill/<name>       { "text": "...", "description": "...", "replace": true }
DELETE /api/kept/skill/<name>       gone for good`)}
<p>The same routes work for every kind above, and for ${c('file')}. A memory is given its own name, so send it to ${c('PUT /api/kept/memory/new')}. Without ${c('replace')}, a name that is taken is a ${c('409')}. A key that stores nothing (no-store) cannot keep any. All of it is in the export of your data and goes when that is deleted.</p>` },

  { slug: 'chats', group: 'Chat page', title: 'Saved chat history',
    desc: `Saved chats on ${NAME}: list, open and save routes under /api/chats, the id format, what is stored, how a chat cost comes from the ledger, and team scoping.`,
    lede: 'Chats are saved per team in the ledger file. A chat\'s cost is not stored with it: it is read from the ledger rows tagged with the chat\'s id.',
    body: `
${h2('routes', 'Routes')}
<p>All four need a gateway key, and see only the key's own team.</p>
${table(['Route', 'Returns'], [
  [c('GET /api/chats'), `${c('{"data": [{id, title, created, updated, requests, cost_usd}]}')}, newest first, 200 at a time. ${c('more')} is true when the page is full: send ${c('?before=<id of the last one>')} for the next. ${c('?project=<id>')} lists one project's.`],
  [c('GET /api/chats/{id}'), c('{id, title, created, updated, messages, files, requests, cost_usd}')],
  [c('PUT /api/chats/{id}'), `Creates the chat on its first save, then updates it. Returns ${c('{id, title, created, updated, requests, cost_usd}')}.`],
])}
${h2('import', 'Importing from ChatGPT or Claude')}
<p>On the chat page, under Your chats, choose the ${c('conversations.json')} of a ChatGPT or Claude data export (unzipped). The browser reads it and sends ${c('POST /api/chats/import')} with ${c('{"chats": [{from, id, title, created, updated, messages}]}')}, up to 200 chats and 10 MB at a time. The answer counts them: ${c('{added, known, too_long}')}. A chat keeps its dates and gets an id made from its old one, so importing the same file again adds nothing and never writes over a chat you went on with here. Pictures, files and tool steps are left out. These two export formats are not documented by their makers and can change.</p>
${h2('save', 'Saving')}
${pre(`
PUT /api/chats/chat-1a2b3c
Authorization: Bearer ${K}...
content-type: application/json

{ "messages": [{ "role": "user", "content": "..." }, { "role": "assistant", "content": "..." }],
  "files": ["upload/<12 hex>/chat-1a2b3c/refund-policy.md"],
  "title": "Refund policy questions" }`)}
<ul>
  <li>The id is ${c('chat-')} followed by up to 40 letters, digits, ${c('_')} or ${c('-')}. The client makes it when a chat starts, so a new chat is always a new row.</li>
  <li>${c('messages')} must be an array (up to 2,000,000 bytes as JSON; more is a ${c('413')}); ${c('files')} an array of source names.</li>
  <li>${c('title')} is optional. Without it the chat keeps its title, or takes the first user message (cut at 60 characters), or "New chat".</li>
  <li>Times are milliseconds since 1970.</li>
</ul>
${h2('cost', 'Cost of a chat')}
<p>Tag each request of the chat with ${c(H + 'tags: feature=<chat id>')}. ${c('requests')} and ${c('cost_usd')} are then read from the ledger rows with that tag, the same figure the chat page shows while you chat.</p>
${h2('scope', 'Teams')}
<p>A chat belongs to the team of the key that first saved it. Another team's chat id is a ${c('404')} for reading and for saving, never an overwrite.</p>
<p>On the <a href="/chat">chat page</a>, the Your chats list opens a saved chat with its messages, files and total.</p>` },

  { slug: 'organisations', group: 'Teams and budgets', title: 'Organisations and budgets',
    desc: `Organisations on ${NAME}: a monthly cap over the whole team, per-person budgets, the admin routes, how holds keep every cap a hard limit, and the refusals.`,
    lede: 'An organisation is a team with a monthly cap on everything its keys spend. Each member can have a budget of their own. Both are checked before every billed call.',
    body: `
${h2('model', 'How it fits together')}
<ul>
  <li>An organisation is a team: the keys and people of that team are its members.</li>
  <li>A member is a person in the team, with an optional monthly budget across all of their keys.</li>
  <li>The organisation cap counts every call of the team: its members' and those of a team key with no person (${c('team_keys_spent_usd')}).</li>
  <li>Spend is the ledger's own priced rows for the calendar month, in UTC.</li>
</ul>
${h2('routes', 'Admin routes')}
<p>Every route needs ${c('x-admin-key')}. The <a href="/orgs">organisations page</a> does the same through a form.</p>
${table(['Route', 'Body', 'Returns'], [
  [c('POST /api/orgs'), c('{"name", "monthly_cap_usd"}'), 'Creates the organisation, or sets the cap of an existing one. Then the organisation, as below.'],
  [c('GET /api/orgs'), '', c('{"data": [{name, monthly_cap_usd, spent_usd, members}]}') + ', where members is a count.'],
  [c('GET /api/orgs/{name}'), '', c('{name, monthly_cap_usd, spent_usd, members: [{person, monthly_cap_usd, requests, spent_usd}]}')],
  [c('POST /api/orgs/{name}/members'), c('{"person", "monthly_cap_usd"}'), `Adds the member or changes their budget. ${c('{organisation, person, monthly_cap_usd, requests, spent_usd, key}')}`],
  [c('POST /api/orgs/{name}/invites'), c('{"person", "monthly_cap_usd"}'), `Makes an invite link. ${c('{id, organisation, person, monthly_cap_usd, expires, path}')}`],
])}
<p>An invite link works once, for 7 days. The person who opens it and presses the button becomes the member and gets their own key, which you never see. Put your gateway's address before ${c('path')} and send the link yourself: nothing is e-mailed. ${c('DELETE /api/orgs/{name}/invites/{id}')} withdraws one. A used, expired or withdrawn link answers ${c('410')}.</p>
<p>${c('DELETE /api/orgs/{name}/members/{person}')} removes a member and revokes all their keys at once. What they spent still counts in the organisation's total (${c('removed_spent_usd')}). Adding the same name again makes a new person with no history.</p>
<p>Names are 1 to 100 letters, digits, spaces or ${c('. _ -')}. ${c('monthly_cap_usd')} is a number of dollars, 0 or more, or ${c('null')} for no cap. A member who has no key yet gets one in ${c('key')}, shown this once (only its hash is stored); otherwise ${c('key')} is ${c('null')}. An unknown organisation is a ${c('404')}.</p>
${pre(`
curl -X POST ${BASE}/api/orgs -H "x-admin-key: $KIF_ADMIN_KEY" \\
  -H "content-type: application/json" -d '{"name":"acme","monthly_cap_usd":200}'
curl -X POST ${BASE}/api/orgs/acme/members -H "x-admin-key: $KIF_ADMIN_KEY" \\
  -H "content-type: application/json" -d '{"person":"alice","monthly_cap_usd":25}'`)}
<p>From the command line, ${c('node scripts/keys.js budget <team> <person> <usd | none>')} sets a person's budget, and ${c('node scripts/keys.js create <team> --person <name>')} gives them another key.</p>
${h2('provider-keys', 'An organisation\'s own provider keys')}
<p>With ${c('KIF_SECRET_KEY')} set on the gateway (any long random string; keep it, and not next to the ledger file), an organisation can have its own key for Groq, NVIDIA and the other providers that need only a key. Its calls to that provider go out on that key, and nobody else's do:</p>
${pre(`
curl -X PUT ${BASE}/api/orgs/acme/provider-keys/groq -H "x-admin-key: $KIF_ADMIN_KEY" \\
  -H "content-type: application/json" -d '{"key":"..."}'`)}
<p>The key is stored encrypted (AES-256-GCM) and never shown again: ${c('GET /api/orgs/{name}')} lists only which providers have one, in ${c('provider_keys')}. ${c('DELETE')} on the same address removes it. If ${c('KIF_SECRET_KEY')} is changed or missing, stored keys do not open, and that provider is off for the organisation; the gateway's own key is not used instead. Caps and prices work as before. For a provider the organisation stored no key for, the gateway's own key is used.</p>
${h2('holds', 'How the caps hold')}
<p>Before each billed call (the answer, each escalation, the router's classifier and the sampled judge), the gateway reserves that call's worst case at that model's price: the bytes sent plus the most tokens it may write. The reservation checks the key's cap, the person's budget and the organisation cap together, under one write lock, counting the ledger and every reservation still running, so parallel requests cannot overspend, also over several gateway processes on one ledger file. Reservations are released once the ledger row is written. One left by a process that died stops counting after 76 minutes (less with a lower ${c('KIF_FIRST_OUTPUT_TIMEOUT_MS')}); what the provider charged for that call is then not in the ledger. A request with a cap or budget and no ${c('max_tokens')} gets ${c('max_tokens: 4096')}, so the worst case is known.</p>
${h2('refusals', 'Refusals')}
<p>All are ${c('429 quota_exceeded')}. ${c('retry-after')} is the seconds left until the first of next month, UTC, or 5 when the call would fit once the calls still running have ended:</p>
<ul>
  <li>${c('monthly budget of $25 reached for alice')} (the person's budget is spent);</li>
  <li>${c('monthly budget of $200 reached for the organisation acme')} (the team has spent the cap);</li>
  <li>${c('monthly cap of $5 for this key: the call to qwen3.8-27b could cost up to $..., and $... is left after requests still running')} (a key's own cap);</li>
  <li>${c('monthly budget of $25 for alice: the call to qwen3.8-27b could cost up to $..., and $... is left after requests still running')} (this call's worst case does not fit). If an escalation does not fit, it is not made, and the route reason says so.</li>
</ul>
<p>The budgets apply on every spending door: chat completions, Responses, Messages and the MCP ${c('ask')} tool.</p>` },

  { slug: 'billing', group: 'Teams and budgets', title: 'Plans, credit and statements',
    desc: `Plans with an allowance on ${NAME}, spending past it, prepaid credit, automatic top-up with a stand-in payment service, and numbered monthly statements.`,
    lede: 'An organisation can be put on a plan, given credit, and sent a statement for each month. The amounts come from the ledger. No payment provider is built in: nothing here takes or moves money.',
    body: `
${h2('order', 'What pays for a call')}
<p>First the plan\'s allowance for the month, then prepaid credit, then spending past the plan up to a limit you set. When all three are used up, a call gets a ${c('429 quota_exceeded')} before any model is called. The room left is checked together with every cap, under the same lock, and running calls count. An organisation with neither a plan nor credit is not billed: only its caps hold.</p>
<p>From 80% of the allowance every answer says so in ${c(H + 'warning')}, and again once all of it is used.</p>
${h2('routes', 'Routes')}
<p>Changes need ${c('x-admin-key')}. A key with the right ${c('usage:team')} can read its own organisation\'s billing and statements. The <a href="/orgs">organisations page</a> does the same through forms.</p>
${table(['Route', 'Body', 'What it does'], [
  [c('POST /api/plans'), c('{"name", "monthly_fee_usd", "included_usd", "max_over_usd"}'), `Makes or changes a plan. ${c('max_over_usd')} bounds what an organisation on it may spend past the allowance; ${c('null')} is no bound. ${c('GET')} lists the plans.`],
  [c('GET /api/orgs/{name}/billing'), '', 'The plan, what is used and left, the credit and its last 50 rows, the top-up rule and the sent statements.'],
  [c('POST /api/orgs/{name}/billing'), c('{"plan", "over_limit_usd", "top_up", "commission_pct", "buyer"}'), 'Changes only what is sent.'],
  [c('POST /api/orgs/{name}/credit'), c('{"usd", "note"}'), 'Adds credit by hand. An amount below 0 corrects a mistake, down to an empty balance.'],
  [c('GET /api/orgs/{name}/statements/2026-11'), '', `The statement of a month as JSON, or as a PDF with ${c('.pdf')} at the end. Until it is sent it is a draft.`],
  [c('POST /api/orgs/{name}/statements'), c('{"month": "2026-11"}'), 'Gives the statement of a month that is over the next number and fixes it.'],
])}
<p>A first or dearer plan holds at once, for the whole month, with its full fee and allowance. A cheaper one, or ${c('null')}, begins next month. A plan\'s new figures reach an organisation when it is put on the plan again.</p>
${h2('credit', 'Credit and top-up')}
<p>Credit is a list of rows that are never changed or deleted; the balance is their sum. Do not write a person\'s name in a note: these rows stay when an organisation is erased.</p>
<p>${c('"top_up": {"below_usd": 5, "add_usd": 20, "month_max_usd": 60}')} adds $20 when credit falls below $5, at most $60 a month, one payment at a time. After 3 refused payments it stops until the rule is saved again. A payment whose end is not known is asked again under the same id, never as a second one. This needs ${c('KIF_PAYMENTS=stand-in')}, which moves no money; ${c('stand-in-refuses')} refuses every payment.</p>
${h2('statements', 'Statements')}
<p>A statement lists use per person and model, adding up to the ledger, then the fee, use past the allowance, and the commission if one is set: a percentage of proven savings only, those of answers a real check found right. ${c('KIF_SELLER_NAME')}, ${c('KIF_SELLER_ADDRESS')}, ${c('KIF_SELLER_TAX_NUMBER')} and ${c('KIF_TAX_RATE')} fill the seller\'s side, ${c('buyer')} (${c('name')}, ${c('address')}, ${c('tax_number')}, ${c('reverse_charge')}) the other. Whether you may charge tax, and how, is a question for a tax adviser. A sent statement cannot be changed or deleted, also not by erasing the organisation, and its numbers have no gaps. Nothing is e-mailed.</p>` },

  { slug: 'usage', group: 'Teams and budgets', title: 'Usage and traces',
    desc: `Read the ${NAME} ledger back over HTTP: every call your key may see, page by page, filtered by time, model, session or tag, for yourself, a team or everyone.`,
    lede: 'Everything the ledger recorded, for the people whose calls are in it. It holds models, tokens, prices and rule names, never a prompt or an answer.',
    body: `
${h2('scope', 'Whose calls a key sees')}
${table(['scope', 'Rows', 'Right'], [
  [`${c('own')} (default)`, 'The calls of the key\'s person, over all their keys. For a key that belongs to nobody, the calls of that key.', c('usage:own')],
  [c('team'), 'Every call of the key\'s organisation.', c('usage:team')],
  [`${c('all')} (default with the admin key)`, `Every organisation, or one with ${c('team=<name>')}.`, c('admin')],
])}
<p>A key that asks for more than its right gets a ${c('403')} that names the right. Every route on this page takes ${c('scope')} and these filters: ${c('since')} and ${c('until')} (${c('24h')}, ${c('7d')} or a date), ${c('model')}, ${c('session')}, and ${c('tag=pr=431')}.</p>
${h2('calls', 'Every call')}
<p>${c('GET /v1/usage/calls')} lists them newest first, 50 at a time (${c('limit')}, up to 200). ${c('next')} is the ${c('before')} of the following page, and ${c('null')} at the end.</p>
${pre(`
curl "${BASE}/v1/usage/calls?since=7d&limit=100" -H "Authorization: Bearer $KEY"`)}
${h2('totals', 'Totals and breakdowns')}
<p>${c('GET /v1/usage')} adds up calls, tokens and cost, and repeats the same figures by model, day (UTC), endpoint and tag. ${c('cost_usd')} is the list price of the tokens used. ${c('not_checked_usd')} is the part of it spent on answers that no check called correct, and ${c('saved_usd')} counts only the answers that were checked correct.</p>
${h2('sessions', 'Cost per session')}
<p>${c('GET /v1/usage/sessions')} has one line for each conversation or agent task, the latest first: its calls, tokens, cost, models, and first and last call. A session is what the client names as one, or else the calls that open with the same messages.</p>
${h2('one', 'Why one call went where it did')}
<p>Every answer carries ${c('x-request-id')}. ${c('GET /v1/usage/calls/{request id}')} finds that call later and gives the rule that chose the model in plain words (${c('explained')}), every model tried and whether it passed its check (${c('tried')}), and what each try cost (${c('model_calls')}). To get help with a call, send its request id: whoever runs the gateway finds it with the admin key, and nobody needs the text of the question. An id outside the key's scope is a ${c('404')}, the same as one that does not exist.</p>
${h2('trace', 'One session, step by step')}
<p>${c('GET /v1/usage/sessions/{session}')} lists a session's calls in order: when each started, its model, tokens and cost, the cost so far, and for every tool the model asked for, the step that brought its result back. ${c('review')} says what stands out: failed calls and what they cost, model calls that had to be repeated, input that keeps growing, one call that is most of the cost, a tool called ten times or more, a tool result that never came back, and answers nobody checked. These are fixed rules over the recorded figures. No model is asked, so a review costs nothing. ${c('GET /v1/usage/reviews')} does it for the most expensive sessions of a window.</p>
${h2('tags', 'Cost per workflow, pull request, feature or job')}
<p>${c('GET /v1/usage/tags/{tag}')} adds up the calls for each value of one tag, with the cost per session, and says how many calls had no such tag. Any tag works. Send them with ${c(H + 'tags: workflow=nightly-report')}.</p>
<ul>
  <li>${c('pr')}: a call made before the pull request was opened has a branch but no number. It is counted with the pull request that later came from that branch of that repository, when there was exactly one. Branches such as ${c('main')} are left out of that.</li>
  <li>${c('job')}: one piece of work with an end. Name it with ${c('job=<name>')}, then say how it ended: ${c('POST /v1/usage/jobs')} with ${c('{"job": "<name>", "status": "done"}')} or ${c('"failed"')}. ${c('cost_per_finished_job_usd')} is what all jobs cost, the failed and open ones too, divided by the finished ones. The gateway does not guess whether a job is finished.</li>
  <li>${c('task')}: the type of work, such as ${c('code')} or ${c('json')}, not one piece of work.</li>
</ul>
${h2('people', 'Per person and per organisation')}
<p>With ${c('scope=team')}, ${c('/v1/usage')} also has ${c('by_person')}; a key that belongs to nobody has its own line. With ${c('scope=all')} it has ${c('by_team')} too.</p>
${h2('live', 'A live view')}
<p>${c('GET /v1/usage/live')} is a stream of server-sent events: each call of your scope, once, within about a second of its end. Send ${c('last-event-id')} with the last id you saw to go on from there. A stream ends after an hour (${c('seconds')} makes it shorter), and when the key is revoked. A key can have 5 open at once.</p>
${h2('report', 'The monthly report')}
<p>${c('GET /v1/usage/report?month=2026-12')} is one month (UTC) by person, model, day, tag, pull request, workflow and job, with the month before it and the most expensive sessions. ${c('format=csv')} gives a file for a spreadsheet.</p>
${h2('page', 'The page')}
<p><a href="/usage">Usage</a> shows all of this in the browser with any key that has ${c('usage:own')}. It keeps the key in the browser tab's session storage only.</p>
${h2('mcp', 'The same over MCP')}
<p>At ${c('POST /mcp')}, ${c('whoami')} says which key this is and what it has left, and ${c('call_usage')}, ${c('why_model')} and ${c('usage_summary')} give the lists above, under the same rights. They need ${c('usage:own')}, not the admin key.</p>` },
  { slug: 'headers', group: 'Reference', title: 'Response headers',
    desc: `Every header the ${NAME} gateway sets on responses: model, lane, rule, cache, cost, saving, fallback, tags, sources, warning, stream mode and request ids.`,
    lede: `The metadata block, flattened into headers. Each one is sent under its ${H}* name and again under its x-kif-* name, with the same value.`,
    body: `
${h2('answer', 'On an answer')}
${table(['Header', 'Value'], [
  [c(H + 'model'), 'The model that answered.'],
  [`${c(H + 'lane')}, ${c(H + 'region')}`, `The provider it came through (${c('cache')} on a cache hit), and the region the provider reported, when it did.`],
  [c(H + 'routing-mode'), `${c('auto')} or ${c('pinned')}.`],
  [c(H + 'rule'), 'Why this model: the routing rule, then any fallback or escalation.'],
  [c(H + 'reasoning-effort'), 'low, medium or high, when the request set reasoning_effort.'],
  [`${c(H + 'cache')}, ${c(H + 'cache-kind')}`, `${c('hit')} or ${c('miss')}, and the kind of match on a hit.`],
  [c(H + 'cost-usd'), 'What this request cost at list price, every attempt included, to 8 decimals. Also on errors that cost something.'],
  [c(H + 'saved-usd'), 'The saving against the baseline, to 8 decimals. 0 unless a real check called the answer correct: see the quality gate.'],
  [c(H + 'baseline-model'), 'The model the saving is measured against.'],
  [c(H + 'fallback'), `${c('none')}, or ${c('<from model>:<reason>')} when the first choice failed.`],
  [c(H + 'cost-by-tag'), `JSON: spend and savings so far for this request's ${c('pr')}, ${c('ticket')}, ${c('feature')} and ${c('task')} tags.`],
  [c(H + 'sources-used'), `JSON list of ${c('{doc, source, id, title, version}')} when documents were sent.`],
  [c(H + 'tools-run'), `The tools the gateway ran for this answer, when ${c(H + 'tools')} asked for some. See <a href="/docs/agent-tools#chat">Tools over MCP</a>.`],
  [c(H + 'document-url'), `The file made from this answer, when ${c(H + 'document')} asked for one. See <a href="/docs/documents#header">PDFs and slides</a>.`],
  [c(H + 'withdrawn'), 'JSON list of earlier replies withdrawn because their documents were replaced.'],
  [c(H + 'warning'), 'Auto routing with the gate off: no gate checked this answer.'],
])}
${h2('stream', 'On a stream')}
${table(['Header', 'Value'], [
  [c(H + 'stream'), `${c('live')} (checked, sent as it arrives), ${c('buffered')} (held whole) or ${c('raw')} (gate off).`],
  [c(H + 'gate'), `${c('off')} on a raw stream.`],
  [c(H + 'cap-left-usd'), 'What the key, or its person if that is less, has left this month. Only when one of them has a cap.'],
])}
${h2('every', 'On every response')}
${table(['Header', 'Value'], [
  [`${c('x-correlation-id')}, ${c('x-request-id')}, ${c('request-id')}`, 'One id for the request: yours if you sent a valid x-correlation-id.'],
  [c('retry-after'), 'Seconds to wait, on a 429 from a rate limit, a cap or a budget, or passed on from the provider.'],
  [c('idempotent-replayed'), `${c('true')} when the answer is a replay under an Idempotency-Key.`],
])}
${h2('format', 'Format')}
<p>Header values are ASCII: any other character becomes ${c('?')}, and a value is cut at 4,000 characters. The body's metadata block has the full values.</p>` },
];

const BY = new Map(PAGES.map(p => [p.slug, p]));
const href = slug => slug ? `/docs/${slug}` : '/docs';

// Search: each page split at its <h2> headings; every word of the query must appear in a section or its page title.
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(n))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const SECTIONS = PAGES.flatMap(p => p.body.split(/(?=<h2 id=")/).map(part => {
  const m = /^<h2 id="([\w-]+)">([\s\S]*?)<\/h2>/.exec(part);
  return { page: p, anchor: m?.[1] ?? null, heading: m ? text(m[2]) : p.title, body: text(m ? part.slice(m[0].length) : p.lede + ' ' + part) };
}));
const count = (hay, w) => { let n = 0; for (let i = hay.indexOf(w); i >= 0; i = hay.indexOf(w, i + w.length)) n++; return n; };

export function searchDocs(q) {
  const words = [...new Set(String(q ?? '').toLowerCase().slice(0, 200).split(/\s+/).filter(Boolean))];
  if (!words.length) return [];
  return SECTIONS.map(s => {
    const title = s.page.title.toLowerCase(), head = s.heading.toLowerCase(), body = s.body.toLowerCase();
    if (!words.every(w => title.includes(w) || head.includes(w) || body.includes(w))) return null;
    const score = words.reduce((n, w) => n + count(body, w) + 5 * count(head, w) + 10 * count(title, w), 0);
    const found = words.map(w => body.indexOf(w)).filter(i => i >= 0), at = found.length ? Math.min(...found) : 0;
    const from = Math.max(0, at - 60);
    const snippet = (from ? '…' : '') + s.body.slice(from, from + 200) + (from + 200 < s.body.length ? '…' : '');
    return { title: s.page.title, section: s.heading, url: href(s.page.slug) + (s.anchor ? '#' + s.anchor : ''), snippet, score };
  }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 20);
}
const mark = (s, words) => s.split(new RegExp(`(${words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi'))
  .map((part, i) => i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join('');

function nav(current) {
  return GROUPS.map(g => `<p class="docs-group">${g}</p><ul>${PAGES.filter(p => p.group === g).map(p =>
    `<li><a href="${href(p.slug)}"${p.slug === current ? ' aria-current="page"' : ''}>${p.title}</a></li>`).join('')}</ul>`).join('');
}

// One docs page (or the search results, or a page that is not there), inside the site's header and footer.
export function renderDocs(slug, q = '') {
  let p = BY.get(slug), status = 200, body, pager = '';
  if (slug === 'search') {
    const words = String(q).toLowerCase().slice(0, 200).split(/\s+/).filter(Boolean), hits = searchDocs(q);
    p = { title: 'Search', h1: `Search the ${NAME} docs`, desc: `Search results across the ${NAME} documentation.`,
      lede: !words.length ? 'Type a word or two, such as a header name, a route or an error code.'
        : `${hits.length} ${hits.length === 1 ? 'section matches' : 'sections match'} “${String(q).slice(0, 200)}”.` };
    body = hits.length ? `<ol class="docs-results">${hits.map(h => `<li><a href="${h.url}">${esc(h.title)}${h.section !== h.title ? `: ${esc(h.section)}` : ''}</a><p>${mark(h.snippet, words)}</p></li>`).join('')}</ol>`
      : words.length ? '<p>No section has every one of those words. Try fewer words, or a route or header name.</p>' : '';
  } else if (!p) {
    status = 404;
    p = { title: 'Not found', h1: `No such page in the ${NAME} docs`, desc: `This page is not part of the ${NAME} documentation.`, lede: 'Pick a page from the list, or search.' };
    body = '';
  } else {
    body = p.body;
    const i = PAGES.indexOf(p), prev = PAGES[i - 1], next = PAGES[i + 1];
    pager = `<nav class="docs-pager" aria-label="Previous and next page">${prev ? `<a href="${href(prev.slug)}">Previous: ${prev.title}</a>` : '<span></span>'}${next ? `<a href="${href(next.slug)}">Next: ${next.title}</a>` : ''}</nav>`;
  }
  const html = renderPage('docs.html').replace('{{DOCS_TITLE}}', () => esc(`${p.title === 'Overview' ? 'Documentation' : p.title} | ${NAME} docs`))
    .replace('{{DOCS_DESC}}', () => esc(p.desc)).replace('{{DOCS_Q}}', () => esc(String(q).slice(0, 200)))
    .replace('{{DOCS_NAV}}', () => nav(slug)).replace('{{DOCS_H1}}', () => esc(p.h1 ?? p.title)).replace('{{DOCS_LEDE}}', () => esc(p.lede))
    .replace('{{DOCS_BODY}}', () => body + pager);
  return { status, html };
}
