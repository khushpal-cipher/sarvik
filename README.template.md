# {{NAME}} — {{TAGLINE}}

One OpenAI- and Anthropic-compatible endpoint that routes each request to a cheap open-weight model, checks the form of the answer, tries a stronger model when that fails, caches repeat answers when freshness is provable, and records cost vs a baseline per PR/ticket/feature.

## Requirements and setup

Node 24+. The gateway runs without anything else; `npm install` is optional and adds the document connectors (Google Docs, Google Sheets, S3) and exact token counts for the gpt-oss models. The gateway picks a provider in a fixed order:

1. **A configured key**, free tiers, no card. Put it in `.env` (git-ignored); `npm start` loads it.
   - `GROQ_API_KEY`: all three open models. The one to start with.
   - `CLOUDFLARE_API_TOKEN` with `CLOUDFLARE_AI_BASE_URL` (`https://api.cloudflare.com/client/v4/accounts/<account id>/ai/v1`): the gpt-oss models, tried when Groq cannot answer. 10,000 free neurons a day.
   - `GEMINI_API_KEY`: `gemini-3.5-flash-lite`, only when you ask for it by name.
   - `NVIDIA_API_KEY`: four models on NVIDIA's free trial (`NVIDIA_BASE_URL` changes the address). It queues under load, so a model that says nothing for 45 seconds is given up and a Groq or Cloudflare model answers instead; an answer that is not streamed must be complete in that time.
   - `OPENROUTER_API_KEY`: seven models from its free pool, which is shared and often busy.
   - Paid, and used only when you ask for one of their models by name: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`, and `GEMINI_API_KEY` for the Gemini 4 models. **These four connections have been tried only against a stand-in on this machine, never against the real provider.** Google may use what it is sent on a free key to improve its products, so a key made with `--no-store` is refused there until you set `KIF_GEMINI_PAID=1` to say that yours is a paid one.
2. **A local model**: Ollama, used when it is actually running and has the model pulled (`ollama pull gpt-oss:20b`, or `ollama pull qwen3.5:4b` on a computer with 16 GB of memory). Set `OLLAMA_URL` if it is not on `http://localhost:11434`. **Start Ollama with `OLLAMA_CONTEXT_LENGTH=32768`.** On a 16 GB Mac it reads 4,096 tokens by default and cuts a longer prompt without saying so: on 2026-12-26 it dropped the start of a 7,096-token prompt and the model answered wrongly, with a normal 200.
3. **The keyless tier**, last: `text.pollinations.ai`, model `openai-fast`.

The keyless tier is a free third-party endpoint. It can be down or rate limited (one reply per 45 s per IP, HTTP 402 when over, and it was failing every request on 2026-12-15). Use it for a zero-setup look, not to run anything that matters: **a local model (Ollama) or a free key is the reliable path.**

## Local-only mode

`KIF_OFFLINE=1 npm start` runs the gateway without any outside model provider. Prompts go only to the address in `OLLAMA_URL`, this machine unless you change it.

- **Turns off:** the semantic cache (no cache reads or writes), Idempotency-Key replays, the keyless tier, and the GitHub and Jira tag lookups.
- **Refuses:** every external provider, even when its key is set. Only a local Ollama is used. If none is running, requests get `503 no_provider` with a message saying so.
- **Confirm it is on:** `curl -s localhost:8787/api/config` shows `"offline": true`, and `/api/settings` shows `"cache": {"enabled": false}`.

The ledger still records cost, tokens, tags and a hashed key id per request. It never holds prompt or answer text.

## Run

```sh
echo 'GROQ_API_KEY=...' >> .env         # or run Ollama; see the order above
export KIF_ADMIN_KEY=<any long random string>
node scripts/keys.js create my-team   # prints a gateway key ({{SLUG}}_...) once; only its hash is stored
npm start                             # listens on 127.0.0.1:8787; set HOST / PORT to change
npm test
```

## Command line

```sh
uv tool install ./cli      # or: pipx install ./cli
{{SLUG}} login             # keeps your key in the system key store; --browser signs in on a page
{{SLUG}} doctor            # says what is wrong and how to fix it
{{SLUG}} setup claude      # or codex, pi, omp, hermes, openclaw; asks first, "{{SLUG}} undo claude" puts it back
{{SLUG}} usage --by model  # or session, tag, day
```

Or paste one sentence into an agent: `Read http://127.0.0.1:8787/agent-setup and follow it.` Details, and what was checked for each agent: `/docs/command-line` on the gateway. The sections below do the same by hand.

## Use from Claude Code

This works on free keys, with Claude Code's default tools. It is a setup that has been run, start to finish, on a small planted bug:

```sh
mkdir -p try-it && cd try-it
echo 'export const add = (a, b) => a - b;' > add.mjs
printf '%s\n' "import assert from 'node:assert';" "import { add } from './add.mjs';" "assert.equal(add(2, 3), 5);" "console.log('PASS');" > test.mjs

export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_AUTH_TOKEN={{SLUG}}_...
export ANTHROPIC_MODEL={{SLUG}}/auto
export ANTHROPIC_DEFAULT_HAIKU_MODEL={{SLUG}}/gpt-oss-20b
export ANTHROPIC_CUSTOM_HEADERS="x-{{SLUG}}-tool-search: 1"
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
claude -p "Running 'node test.mjs' fails. Fix the bug in add.mjs, then run the test." \
  --allowedTools "Bash(node test.mjs)" "Edit" "Read" --permission-mode acceptEdits
node test.mjs
```

Measured on 2026-12-24 with Claude Code 2.1.353, each run in an empty folder and an empty home:

- Free Groq and free Cloudflare keys: three runs, three times `PASS`, after 21, 28 and 13 seconds.
- A free Groq key alone: one run, `PASS` after 123 seconds, most of it waiting for Groq's limit.

It prints a warning that it does not recognise the model name; that is harmless.

What to know:

- **The header matters.** Claude Code sends the text of every tool with every request, about 11,000 tokens in all, and free Groq accepts 8,000 a minute. With [tool search](#tool-search) the same request is about 6,000.
- **Free tiers are small.** Cloudflare gives 10,000 neurons a day, which is roughly 50 steps of this size on `gpt-oss-120b` (worked out from its prices, not measured). Use this to try the gateway, not for a working day.
- If you use Claude Code on a Pro or Max subscription, you pay a flat fee. A gateway saves you nothing there.

To tag the work, add a second line to `ANTHROPIC_CUSTOM_HEADERS`: `x-{{SLUG}}-tags: pr=431,ticket=KIF-12`.

### Status line in Claude Code

Add this to `~/.claude/settings.json` (every project) or a project's `.claude/settings.json`, with the path to this folder:

```json
{
  "statusLine": {
    "type": "command",
    "command": "cd /path/to/gateway && node --disable-warning=ExperimentalWarning scripts/kif-status.mjs --oneline",
    "refreshInterval": 15
  }
}
```

It shows one line such as `{{SLUG}}: 33 req · paid $0.013545 · the same answers at claude-sonnet-5-5 list price $0.086706 · failed or unchecked 12 of 33, 85.8% of spend · not checked for correctness 33 of 33, 100% · quality not compared · cache 6.1% · escalation 32.3%`, or `{{SLUG}}: no requests yet`. What it runs: one read-only query of the ledger file in that folder (about 45 ms on a small ledger); it does not need the gateway to be running and makes no network call. How often: Claude Code runs it at session start and after each new message (debounced to 300 ms), and `refreshInterval` re-runs it every 15 seconds while idle so requests from other tools show up too. Claude Code passes session JSON on stdin; this script ignores it. The totals cover every key and team in that ledger.

## Use from Codex

Put this in `~/.codex/config.toml`, and your gateway key in the variable `GATEWAY_KEY`:

```toml
model = "{{SLUG}}/auto"
model_provider = "gateway"

[model_providers.gateway]
name = "gateway"
base_url = "http://127.0.0.1:8787/v1"
env_key = "GATEWAY_KEY"
wire_api = "responses"
http_headers = { "x-{{SLUG}}-tool-search" = "1" }
```

Measured on 2026-12-24 with Codex 0.180.0, free Groq and Cloudflare keys and the same planted bug: three runs, three times `PASS`, after 16, 35 and 32 seconds. Its requests are about 7,000 tokens with tool search on, so in practice Cloudflare answers them.

Codex groups some tools in a type called `namespace`. The gateway sends them on as plain functions and gives the calls back the way Codex expects. Its web search runs at the vendor, so it is left out, and the answer says so.

## Use from pi

Put this in `~/.pi/agent/models.json`, then `pi --provider gateway --model {{SLUG}}/auto`:

```json
{ "providers": { "gateway": { "baseUrl": "http://127.0.0.1:8787/v1", "api": "openai-completions", "apiKey": "$GATEWAY_KEY",
  "models": [{ "id": "{{SLUG}}/auto" }] } } }
```

Measured on 2026-12-24 with pi 1.11.0 and the same planted bug: three runs, three times `PASS`, after 3, 9 and 13 seconds. Its requests are small (about 1,300 tokens), so it needs no tool search.

## Use from an app

OpenAI SDK (JavaScript):

```js
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:8787/v1",
  apiKey: "{{SLUG}}_...",
});

const res = await client.chat.completions.create({
  model: "{{SLUG}}/auto",
  messages: [{ role: "user", content: "Summarise: ..." }],
});
console.log(res.choices[0].message.content);
```

curl:

```sh
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer {{SLUG}}_..." \
  -H "content-type: application/json" \
  -H "x-{{SLUG}}-tags: team=web,feature=search" \
  -H "x-{{SLUG}}-data-version: 2026-12-01" \
  -d '{"model":"{{SLUG}}/auto","messages":[{"role":"user","content":"Classify: refund request"}]}'
```

Headers:

- `x-{{SLUG}}-tags`: comma-separated `key=value` pairs. The dashboard groups cost by these.
- `x-{{SLUG}}-data-version`: a git SHA, dataset version, or `static`. Needed for caching (see below).

## Streaming

With the quality gate on (the default), `"stream": true` is live on all three doors. The opening of the text is held first (200 characters or 1.5 seconds, whichever comes first) and checked. If it is good, the text passes through as it arrives. If it is bad, the answer stays held and the next model is tried. Tool calls and JSON are held until they are complete.

| Answer | Sent | A bad opening | A bad ending |
| --- | --- | --- | --- |
| Text, code included | live after its opening | next model | reported |
| Text that ends within the opening | held | next model | next model |
| Tool calls | held | next model | next model |
| JSON (response_format) | held | next model | next model |
| Anything, with gate: strict | held | next model | next model |
| Anything, with gate: off | live | not checked | not checked |

Once a byte is out, no other model can take over. The whole answer is still checked at the end: a failure is reported in the last event (`gate.passed: false`, `gate.late: true`) and recorded with `form_ok = 0` and a saving of 0. Send `x-{{SLUG}}-gate: strict` if you would rather wait than show an answer that fails. The header `x-{{SLUG}}-stream` says `live`, or `buffered` when the answer was held whole.

While a stream is quiet the gateway sends a keep-alive every 15 seconds (`KIF_KEEPALIVE_MS`). A stream that breaks ends in an error event, never in `[DONE]`.

For a stream with no checks at all, turn the gate off on `/v1/chat/completions` with `x-{{SLUG}}-gate: off` and `"stream": true`. The routed model's own deltas then pass straight through as they arrive (header `x-{{SLUG}}-stream: raw`), followed by a last chunk with `usage`, `cost` and `{{SLUG}}`. The price of that: no quality gate, so no escalation on a bad answer, no cache, and no saving claimed for the request (the ledger row is marked unverified with a saving of 0). The budget still holds: the model's worst case is reserved before the call, and if the provider sends no usage the row is charged that worst case. `/v1/responses` (and `/responses`) takes the same header and streams the same deltas as Responses events (`response.output_text.delta`, `response.function_call_arguments.delta`, then `response.completed` with `usage` and `cost`). `x-{{SLUG}}-gate: off` without `"stream": true`, with an `Idempotency-Key`, or on `/v1/messages` is refused with a 400; that door always runs the gate.

**Auto with the gate off is allowed, and marked.** With `{{SLUG}}/auto` and `x-{{SLUG}}-gate: off`, the router still picks the model, but nothing checks the answer and nothing can escalate: you get the routed model's first answer, unverified. Every such response carries `x-{{SLUG}}-warning` and a `warning` field in its last chunk saying so, and the ledger row keeps `form_ok = 0` and the route reason. Pin a model or leave the gate on if you need the answer checked.

## Models

- `{{SLUG}}/auto`: the router picks a tier.
- `{{SLUG}}/<id>`: uses one model directly, with no routing.
- A Claude name listed under `baselines` in `models.json` (e.g. `claude-sonnet-5-5`): routed as `{{SLUG}}/auto`, that model becomes the savings baseline, and the answer says which model really answered (`x-{{SLUG}}-warning`, `{{SLUG}}.model_substituted`).
- Any other model name: `404 model_not_found`, before any model is called. `KIF_UNKNOWN_MODEL=auto` routes those names as `{{SLUG}}/auto` instead, with the same warning, for a client that cannot change the name it sends.
- `kif/auto` and `kif/<id>`, the ids from before the rename, are still accepted and mean the same; responses and the ledger show the `{{SLUG}}/` form.

Model ids from `models.json`:

- `gpt-oss-20b` (tier 0)
- `qwen3.8-27b` (tier 1; its old id `qwen3-32b` still works)
- `gpt-oss-120b` (tier 2)
- `glm-4.7-flash` (tier 1, on Cloudflare; stands behind `qwen3.8-27b`)
- `gemma-4-26b-a4b-it` (tier 1, on Cloudflare, then OpenRouter; only by name)
- `nemotron-3.5-lightning` (tier 1, on OpenRouter; only by name)
- `gemini-3.5-flash-lite` (tier 1, closed model, only by name)
- `lfm-3-1.7b` (tier 0, only by name)
- `qwen4-35b-a3b` (tier 1, on NVIDIA; stands behind `glm-4.7-flash`)
- `laguna-xs-2.1` (tier 0, on NVIDIA; stands behind `gpt-oss-20b`)
- `inkling-2-small` and `nemotron-3.5-lightning-30b-a3b` (tier 1, on NVIDIA, only by name). They think before they answer, so they are given at least 200 tokens even when `max_tokens` is lower; a warning says so.
- `intellect-4`, `glm-5.3` (tier 2) and `gemma-4-31b-it` (tier 1), on OpenRouter's free pool, only by name
- `llama-3.3-70b-instruct` (tier 2), `llama-4-scout-17b-16e`, `mistral-small-3.1-24b`, `qwen2.5-coder-32b`, `gemma-sea-lion-v4-27b-it` (tier 1) and `granite-4.0-h-micro` (tier 0), on Cloudflare, only by name
- paid, only by name: `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.2-sol`, `gpt-6.3-astra`; `claude-haiku-5-5`, `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-fable-5-1`, `claude-fable-5-2`; `gemini-4-neon`, `gemini-4-carbon`; `grok-4.7`. A bare Claude name that is a savings baseline still means Auto: write `{{SLUG}}/claude-haiku-5-5` to reach the model itself.
- `openai-fast` (tier 0, keyless, Pollinations terms; used only when no keyed tier-0 model is configured)

## Caching

A response is cached only when the request declares no tools and sends `x-{{SLUG}}-data-version`. Otherwise it is always a miss, by design.

For work where the same call should get the same answer, make a key with `--cache exact` (or `"cache": "exact"` on `POST /api/keys`). Then no header is needed: a call with that key that is the same as an earlier one of its team in every field, has no tools and a temperature of 0 or none, gets the stored answer for up to 7 days. The answer says so (`cache.hit: true`, `x-{{SLUG}}-cache: hit`) and costs 0.

The ledger holds no text: a row has models, token counts, costs, tags and rule names, never a prompt or an answer. Text is kept in four other places in the same database file, and nowhere else:

- cached answers, for 7 days (the question only as a hash);
- answers under an `Idempotency-Key`, for 24 hours;
- chats and files saved from the chat page, until you erase them (see below) or delete the file;
- what a person sets up for their chats, pictures and training examples included, until they delete it or are erased;
- documents you ingest.

Expired rows are deleted at start and every hour, and overwritten in the file. A key made with `--no-store` (or `"no_store": true` on `POST /api/keys`) stores none of the first four: no cache, no replay, no saved chats or files, nothing set up on the chat page.

`GET /v1/me/export` returns everything a person has stored as one JSON file. `DELETE /v1/me/data` counts it, and erases it when you send `{"confirm": "<their exact name>"}`. An admin can do both for a member or a whole organisation under `/api/orgs/<name>`. Ledger rows keep their amounts and lose the person, key and tags. Backups and what a model provider kept are not reached. The gateway says all this to its users in plain words at `/privacy`.

## Context compression

Older passages that don't relate to the current question are dropped, and the ones kept are byte-identical. System messages, tool results, the last message and short constraint lines ("must", "only", "JSON"…) are never touched. The cache still keys on the original messages. Turn it on per request with `x-{{SLUG}}-compress: 1`, or for every request with `KIF_COMPRESS=1`.

## Tool search

Agents send every tool definition with every request. With tool search on, the model gets the tools it has already used, the best matches for the last message, and one extra tool, `search_tools`, that lists the names of the rest. When it calls that, the gateway answers by itself, adds the matching definitions and asks again, at most twice per request; each round is in the ledger. Your client never sees `search_tools`. A list of up to 12 tools and about 2,000 tokens is sent whole. Answers are held until complete while it is on.

Off by default. Turn it on per request with `x-{{SLUG}}-tool-search: 1`, or for every request with `KIF_TOOL_SEARCH=1`; `KIF_TOOLS_BUDGET` changes the 2,000.

## Semantic cache

Off by default since 2026-12-24. Without it, only a question in the same words gets the stored answer. On 200 pairs of questions (`eval/tasks/pairs.jsonl`, half the same meaning, half close but different), the built-in embedder gave the wrong stored answer for 3 of 100 at every limit from 0.80 to 0.99 and recognised none of the 100 rewordings; `potion-base-8M` was wrong for 27 of 100 at the old limit of 0.82. `node scripts/eval.mjs --pairs` prints the table. Ollama's embeddings were not measured.

Turn it on with `KIF_SEM_MIN`, a limit between 0 and 1. Then cached answers are matched by meaning, using Ollama embeddings when `KIF_EMBED_URL` (default `http://127.0.0.1:11434`, model `KIF_EMBED_MODEL` or `nomic-embed-text`) answers, otherwise a built-in hashing embedder. A hit needs a similarity of at least `KIF_SEM_MIN` and the same numbers in both questions, so "order 12" never answers "order 45". It is used whenever the request has no tools and sends `x-{{SLUG}}-data-version`; set `KIF_EMBED_URL=off` to always use the built-in embedder.

## Automatic tags

{{NAME}} reads the branch, last commit and GitHub remote of the directory you name, and tags requests with `ticket`, `pr`, `branch` and `repo`, then looks up the PR on GitHub (`GITHUB_TOKEN` optional) and the parent epic on Jira (`JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`) as `feature`. Explicit `x-{{SLUG}}-tags` always win. Turn it on with `x-{{SLUG}}-cwd: /path/to/repo` (Claude Code: `ANTHROPIC_CUSTOM_HEADERS="x-{{SLUG}}-cwd: $PWD"`).

## Terminal status

`npm run models:check` compares `models.json` with each provider's own list: ids that are gone, models that are new, prices and limits that changed. It changes nothing; it exits with 1 when something differs and 2 when a list could not be read.

`npm run status` prints requests, what was paid, the same answers at the baseline model's list price, how much failed or was never checked, cache hit, escalation, gate failures, model mix, cost per PR/ticket/feature and the last 12 requests with the rule that picked each model. Flags: `--db`, `--since 1h`, `--tag pr=431`, `--watch 5`, `--oneline`, `--json`, `--no-color`.

## Your own usage

Open http://127.0.0.1:8787/usage with any gateway key: every call you may see, cost per session, workflow, pull request or job, why a call went to its model, the steps of an agent run and what stands out in it, a live view and a monthly report. A key sees its own person's calls, one with `usage:team` its organisation's, an admin key all of them. The same is under `GET /v1/usage`; see the docs page "Usage and traces".

## Per-task model policy

`task-policy.json` maps a task (`code`, `json`, `agent_step`, `text`) to a model before the router runs, and climbs to the next tier (max 3 rungs) on a failed gate or a 429/5xx/timeout. Every `route_reason` starts with the rule, e.g. `policy:code->qwen3.8-27b`, `override:header->gpt-oss-120b`, plus `fallback:rate_limited qwen3.8-27b->gpt-oss-120b` when it moves. Set the task with `x-{{SLUG}}-task: code` or `model: "{{SLUG}}/task:code"`, and override with `x-{{SLUG}}-model: {{SLUG}}/<id>` or `model: "{{SLUG}}/<id>"`.

Auto ranks models by what was measured. `node scripts/train-router.mjs` reads the graded answers in `eval/results` and writes `router-weights.json`: per kind of work, how often each model was right and what a right answer cost. Auto starts with the cheapest right answer among the models that were right on at least 85% of at least 20 tasks. The script also trains a small model that guesses from the prompt whether the cheapest model will be wrong, prints how often it is right about answers it did not see, and leaves it out when it is no better than a plain guess. Marks from `POST /v1/feedback` (the two buttons under a chat reply) count when you pass `--db <ledger>`, at most three per key, kind and model. Without the file, or with `KIF_ROUTER=tiers`, Auto goes by its hand-set score and the tiers.

A chat over about 6,000 tokens (`KIF_SUMMARY_OVER`) goes to the model as a summary of the older messages plus the newest ones word for word, when the call names a saved chat in `x-{{SLUG}}-summary`; the chat page does. A summary with a number, code or name that is not in the chat is refused and the whole chat is sent. It can still leave something out: see the long chats in `EVAL.md`.

## MCP server

`scripts/kif-mcp.mjs` is a zero-dependency MCP server over stdio. Its tools: `ask` (an answer through the gateway plus its routing metadata: model, rule, cache, cost, saving), `make_pdf` and `make_slides` (a PDF or a .pptx deck, charts included, from Markdown), `read_pdf` (the text of a PDF, page by page), `files_list`, `file_read` and `file_write` (text files kept on the gateway), `memory_list` and `memory_add` (facts to remember), `skills_list`, `skill_get` and `skill_put` (written instructions for a kind of task), `kept_delete` (deletes one of those), `connections_list` (the sources you may use), `settings_get` and `settings_explain` (the settings that apply to you), `whoami` (which key this is and what it has left), `call_usage` (the latest calls), `why_model` (why an earlier call went to its model), `usage_summary` (totals by model, day and tag), `status` (paid, list price, unchecked share, cache hit rate, escalation rate, request count) and `cost_by_tag` (spend and savings by pr, ticket, feature and task). Point a client at it with command `node` and args `scripts/kif-mcp.mjs` (run from this folder, or give the absolute path; set `KIF_DB` if the ledger lives elsewhere):

```json
{
  "mcpServers": {
    "{{SLUG}}": { "command": "node", "args": ["scripts/kif-mcp.mjs"] }
  }
}
```

Use `node` directly in a client config, not `npm run mcp`: npm prints its own banner on stdout, which is fine for a manual check but not on a JSON-RPC channel.

Over HTTP, the running gateway also serves the same tools at `POST /mcp` (MCP streamable HTTP, one JSON-RPC message per request, answered as JSON), on its own local address only. It needs a gateway key, and `ask` runs under that key's monthly cap, rate limit and person budget like any other request. `call_usage`, `why_model` and `usage_summary` show that key's own calls. `status` and `cost_by_tag` read the whole ledger, so over HTTP they also need the admin key in `x-admin-key`; without it they are not listed. Requests from a browser origin other than localhost are refused. For Claude Code:

```sh
claude mcp add --transport http {{SLUG}} http://127.0.0.1:8787/mcp --header "Authorization: Bearer {{SLUG}}_..."
```

The server side is tested offline (initialize, the 202 for notifications, tools/list, an `ask` that lands in the ledger, the budget refusal, and the bad-key, bad-origin, batch and bad-JSON refusals). Claude Code 2.1.353 was connected over HTTP and over stdio on 2026-12-24: both showed as connected, and a real session called `ask` through each.

## Dashboard

Open http://127.0.0.1:8787/dashboard and enter `KIF_ADMIN_KEY`.

## Chat page

Open http://127.0.0.1:8787/chat with a gateway key. Besides chatting, a person can keep there, for themselves alone: standing instructions, memories, skills, projects, assistants, workflows and prompts. The page can also take dictation, read answers aloud, run Python inside the browser (after `node scripts/get-python.mjs`), compare two models blind with a scoreboard, make small pictures (needs the two Cloudflare settings) and import chats from ChatGPT and Claude. `KIF_GUEST_USD` lets people try it without a key, up to that many dollars a month in all. Dictation uses the browser's own speech service, which can send the sound to the browser's maker.

The import was tested on files made after the published shapes, not on a real export. The microphone was not tried with a real voice.

## Plans, credit and statements

On `/orgs` an organisation can get a plan with a monthly fee and an allowance, prepaid credit, a limit for spending past the plan, an automatic top-up rule and billing details. A call is paid from the allowance first, then from credit, then past the plan up to the limit; after that it is refused before anything is sent. `/api/orgs/<name>/statements/<YYYY-MM>` gives the month's statement, also as a PDF, with a commission line if you set one: a percentage of the savings on answers a real check found right.

**No payment provider is built in.** `KIF_PAYMENTS=stand-in` tries the top-up without moving money; without it there is no top-up. Statements have tax fields (`KIF_TAX_RATE`), but whether you may charge tax is a question for a tax adviser. A sent statement and the credit rows cannot be changed, and they stay when an organisation is erased.

## Fine-tuning

- `node scripts/tune-find.mjs --db <ledger>` says which repeated work costs enough to be worth a try. It looks at money only.
- `node scripts/tune-export.mjs --db <ledger> --team <organisation>` writes the examples people gave with "Keep for training" on the chat page, and nothing else.
- A model with `"teams": ["<organisation>"]` in `models.json` exists for those organisations only.
- `node scripts/eval.mjs --set <folder> --models <base>,<tuned>` compares the two on your own tasks.

The steps in between are on the docs page `/docs/fine-tuning`. **No model has been tuned with this yet**, so there is no result to show.

## Document sources

`node scripts/ingest.js sources.json` runs a full sync of each listed source. A changed document gets a new version and the old version loses its text and its index entry, so retrieval can never return it; a document gone from the source is superseded too. Real connectors, all read-only:

```json
[ { "name": "policy-docs", "type": "gdocs", "documents": ["<document id>"], "access": { "teams": ["support"] } },
  { "name": "store-hours", "type": "gsheets", "spreadsheets": [{ "id": "<spreadsheet id>", "range": "Sheet1" }], "access": { "teams": ["support", "web"] } },
  { "name": "kb-bucket", "type": "s3", "bucket": "<bucket>", "prefix": "kb/", "region": "eu-west-1",
    "access": { "people": [{ "team": "support", "person": "alice" }] } } ]
```

- **Google Docs and Sheets** need an OAuth client from the Google Cloud console with the Docs and Sheets APIs on and the `documents.readonly` and `spreadsheets.readonly` scopes, plus a refresh token: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`. Or `GOOGLE_APPLICATION_CREDENTIALS` naming a service account key file the documents are shared with. A Doc is refetched only when its `revisionId` changes; Sheets has no revision id without the Drive API, so each row's text is compared instead (one document per row, keyed by the first column).
- **S3** needs an IAM access key with `s3:ListBucket` and `s3:GetObject` on the one bucket: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`. A bucket that is open to everyone needs no key: add `"public": true` and requests go unsigned. An object is refetched only when its ETag changes. Only text objects (`.md`, `.txt`, `.html`, `.json`, `.csv`) up to 1 MB are read.

**Who may read a source.** A source with no access list is closed to everyone until one is set: no key can retrieve its documents. Add `"access": { "teams": ["<team>"], "people": [{ "team": "<team>", "person": "<name>" }] }` to a source to limit it: a listed team lets every key of that team read it, a listed person only that person's keys. Each sync records which source type owns the source name; at request time the gateway asks that owner, for this person, before any of its documents are retrieved, and a source name with no recorded owner is never retrieved. A ledger made before this check has no owners or access lists recorded: add `access` to each source and run the sync once more. Files attached in the chat keep their own rule: only the team that uploaded them.

Each connector is tested offline against a local stand-in of its API. On 2026-12-25 all three also read the real services: the public sample Doc and Sheet from Google's quickstarts, with a service account, and an open Amazon S3 bucket, unsigned (`KIF_LIVE=1 node --env-file=.env --test test/live-sources.test.js`). Not yet run against the real services: a Doc changing between syncs, and an S3 bucket that needs a key. A source with `"fixture"` reads that file instead (Postgres and Mongo are fixture-only until their drivers are approved).

## Compatibility after the rename

The API names changed with the product name, and the old ones keep working, so nothing that already talks to the gateway has to change:

| New name | Old name, still accepted | How the old one is handled |
| --- | --- | --- |
| `{{SLUG}}/<id>` model ids | `kif/<id>` | read as the new id; responses and the ledger show the new form |
| `x-{{SLUG}}-*` request headers | `x-kif-*` | both read; if a request sends both, the new one wins |
| `x-{{SLUG}}-*` response headers | `x-kif-*` | both sent, same values |
| `{{SLUG}}` and `{{SLUG}}_*` response fields | `kif`, `kif_*` | both sent, same values |
| `{{SLUG}}_` key prefix | `kif_` | new keys get the new prefix; old keys keep working, because a key is looked up by its hash, not its prefix |
| `{{SLUG}}_sources` on a message | `kif_sources` | both read; neither is sent upstream |

The `KIF_` environment variables, the `scripts/kif-*.mjs` file names and the default ledger file keep their names: they are configuration on your own machine, and renaming them would break existing setups for no gain. The old API names will only be dropped in a release that says so in advance.

## Honest limits

- No page shows a saving percentage. The figures are what was paid, the list price of the same answers on the model you name, and how much of the spend failed its check or was never checked. The quality of the answers has not been compared with that model's.
- Costs are priced from the paid-tier list prices in `models.json`. These are approximate; verify them before billing anyone.
- Free-tier cash cost is $0.
- The quality gate has two levels. `gate.passed` says the form is right: complete, not a refusal, JSON that fits its whole schema, code that compiles, no wrong sum in the text, and no number or code in an extraction that is not in the source. `gate.correct_checked` says the answer itself was checked: only a sum that was worked out again, or your own tests, can say so. A confident wrong answer in any other request passes, and is marked "not checked for correctness". No saving is counted on it.
- No model has been fine-tuned with this yet; the scripts around it are there (see Fine-tuning). Compression only selects passages; it never rewrites them.
