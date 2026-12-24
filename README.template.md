# {{NAME}} — {{TAGLINE}}

One OpenAI- and Anthropic-compatible endpoint that routes each request to the cheapest free open-weight model that passes a quality check, escalates on failure, caches repeat answers when freshness is provable, and records cost vs a baseline per PR/ticket/feature.

## Requirements and setup

Node 24+. The gateway itself needs nothing else; `npm install` is only for the document connectors (Google Docs, Google Sheets, S3). The gateway picks a provider in a fixed order:

1. **A configured key**: `GROQ_API_KEY` or `OPENROUTER_API_KEY`, free tiers, no card. Put it in `.env` (git-ignored); `npm start` loads it.
2. **A local model**: Ollama, used when it is actually running and has the model pulled (`ollama pull gpt-oss:20b`). Set `OLLAMA_URL` if it is not on `http://localhost:11434`.
3. **The keyless tier**, last: `text.pollinations.ai`, model `openai-fast`.

The keyless tier is a free third-party endpoint. It can be down or rate limited (one reply per 45 s per IP, HTTP 402 when over, and it was failing every request on 2026-12-15). Use it for a zero-setup look, not to run anything that matters: **a local model (Ollama) or a free key is the reliable path.**

## Local-only mode

`KIF_OFFLINE=1 npm start` runs the gateway so that nothing is stored and nothing leaves the machine.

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

## Use from Claude Code

```sh
export ANTHROPIC_BASE_URL=http://127.0.0.1:8787
export ANTHROPIC_AUTH_TOKEN={{SLUG}}_...
export ANTHROPIC_CUSTOM_HEADERS="x-{{SLUG}}-tags: pr=431,ticket=KIF-12"   # optional
```

Warnings:

- Free tiers have low rate limits and tokens-per-minute limits. Claude Code's prompts are large, so this setup is a demo on free tiers, not a production setup.
- If you use Claude Code on a Pro or Max subscription, you pay a flat fee. A gateway saves you nothing there.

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

It shows one line such as `{{SLUG}}: 33 req · paid $0.013545 · the same answers at claude-sonnet-5-5 list price $0.086706 · failed or unchecked 12 of 33, 85.8% of spend · quality not compared · cache 6.1% · escalation 32.3%`, or `{{SLUG}}: no requests yet`. What it runs: one read-only query of the ledger file in that folder (about 45 ms on a small ledger); it does not need the gateway to be running and makes no network call. How often: Claude Code runs it at session start and after each new message (debounced to 300 ms), and `refreshInterval` re-runs it every 15 seconds while idle so requests from other tools show up too. Claude Code passes session JSON on stdin; this script ignores it. The totals cover every key and team in that ledger.

## Use from Codex

Codex reads custom providers from `~/.codex/config.toml` only (a project's `.codex/config.toml` ignores them). The gateway serves the Responses API, which is the only `wire_api` Codex supports:

```toml
model = "{{SLUG}}/auto"
model_provider = "{{SLUG}}"

[model_providers.{{SLUG}}]
name = "{{NAME}} gateway"
base_url = "http://127.0.0.1:8787/v1"
env_key = "KIF_API_KEY"
wire_api = "responses"
# optional: tag the work, read from an environment variable
env_http_headers = { "x-{{SLUG}}-tags" = "KIF_TAGS" }
```

```sh
export KIF_API_KEY={{SLUG}}_...
export KIF_TAGS="pr=431,ticket=KIF-12"   # optional
```

What is verified and what is not: the keys above match Codex's published config reference. The gateway side is tested offline with a request built to Codex's public request shape (a developer message, a `function` tool, `reasoning`, `store: false`, `stream: true`, then a replayed reasoning item, function call and output). Codex itself was not run against the gateway here. Two known gaps: the gateway runs function tools only, so any hosted or non-function tool Codex sends (web search, a freeform `custom` tool) is refused with a 400 that names it; and Responses streaming is buffered (see Streaming below).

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

With the quality gate on (the default), `"stream": true` is buffered: the gate needs the whole answer before it can pass it, so the answer arrives as one chunk, not token by token. The response says so: header `x-{{SLUG}}-stream: buffered`, and `kif.stream` (or `kif_stream` on `/v1/responses`) in the stream.

For a real token-by-token stream, turn the gate off on `/v1/chat/completions` with `x-{{SLUG}}-gate: off` and `"stream": true`. The routed model's own deltas then pass straight through as they arrive (header `x-{{SLUG}}-stream: raw`), followed by a last chunk with `usage`, `cost` and `{{SLUG}}`. The price of that: no quality gate, so no escalation on a bad answer, no cache, and no saving claimed for the request (the ledger row is marked unverified with a saving of 0). The budget still holds: the model's worst case is reserved before the call, and if the provider sends no usage the row is charged that worst case. `/v1/responses` (and `/responses`) takes the same header and streams the same deltas as Responses events (`response.output_text.delta`, `response.function_call_arguments.delta`, then `response.completed` with `usage` and `cost`). `x-{{SLUG}}-gate: off` without `"stream": true`, with an `Idempotency-Key`, or on `/v1/messages` is refused with a 400; that door always runs the gate and buffers.

**Auto with the gate off is allowed, and marked.** With `{{SLUG}}/auto` and `x-{{SLUG}}-gate: off`, the router still picks the model, but nothing checks the answer and nothing can escalate: you get the routed model's first answer, unverified. Every such response carries `x-{{SLUG}}-warning` and a `warning` field in its last chunk saying so, and the ledger row keeps `verified = 0` and the route reason. Pin a model or leave the gate on if you need the answer checked.

## Models

- `{{SLUG}}/auto`: the router picks a tier.
- `{{SLUG}}/<id>`: uses one model directly, with no routing.
- A Claude name listed under `baselines` in `models.json` (e.g. `claude-sonnet-5-5`): routed as `{{SLUG}}/auto`, that model becomes the savings baseline, and the answer says which model really answered (`x-{{SLUG}}-warning`, `{{SLUG}}.model_substituted`).
- Any other model name: `404 model_not_found`, before any model is called. `KIF_UNKNOWN_MODEL=auto` routes those names as `{{SLUG}}/auto` instead, with the same warning, for a client that cannot change the name it sends.
- `kif/auto` and `kif/<id>`, the ids from before the rename, are still accepted and mean the same; responses and the ledger show the `{{SLUG}}/` form.

Model ids from `models.json`:

- `gpt-oss-20b` (tier 0)
- `qwen3-32b` (tier 1)
- `gpt-oss-120b` (tier 2)
- `llama-3.3-70b` (tier 2, Llama Community licence)
- `openai-fast` (tier 0, keyless, Pollinations terms; used only when no keyed tier-0 model is configured)

## Caching

A response is cached only when the request declares no tools and sends `x-{{SLUG}}-data-version`. Otherwise it is always a miss, by design.

## Context compression

Older passages that don't relate to the current question are dropped, and the ones kept are byte-identical. System messages, tool results, the last message and short constraint lines ("must", "only", "JSON"…) are never touched. The cache still keys on the original messages. Turn it on per request with `x-{{SLUG}}-compress: 1`, or for every request with `KIF_COMPRESS=1`.

## Semantic cache

Cached answers are matched by meaning, using Ollama embeddings when `KIF_EMBED_URL` (default `http://127.0.0.1:11434`, model `KIF_EMBED_MODEL` or `nomic-embed-text`) answers, otherwise a built-in hashing embedder. A hit needs cosine ≥ `KIF_SEM_MIN` (0.82) and the same numbers in both questions, so "order 12" never answers "order 45". It is on whenever the request has no tools and sends `x-{{SLUG}}-data-version`; set `KIF_EMBED_URL=off` to always use the built-in embedder.

## Automatic tags

{{NAME}} reads the branch, last commit and GitHub remote of the directory you name, and tags requests with `ticket`, `pr`, `branch` and `repo`, then looks up the PR on GitHub (`GITHUB_TOKEN` optional) and the parent epic on Jira (`JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`) as `feature`. Explicit `x-{{SLUG}}-tags` always win. Turn it on with `x-{{SLUG}}-cwd: /path/to/repo` (Claude Code: `ANTHROPIC_CUSTOM_HEADERS="x-{{SLUG}}-cwd: $PWD"`).

## Terminal status

`npm run status` prints requests, what was paid, the same answers at the baseline model's list price, how much failed or was never checked, cache hit, escalation, gate failures, model mix, cost per PR/ticket/feature and the last 12 requests with the rule that picked each model. Flags: `--db`, `--since 1h`, `--tag pr=431`, `--watch 5`, `--oneline`, `--json`, `--no-color`.

## Per-task model policy

`task-policy.json` maps a task (`code`, `json`, `agent_step`, `text`) to a model before the router runs, and climbs to the next tier (max 3 rungs) on a failed gate or a 429/5xx/timeout. Every `route_reason` starts with the rule, e.g. `policy:code->qwen3-32b`, `override:header->gpt-oss-120b`, plus `fallback:rate_limited qwen3-32b->gpt-oss-120b` when it moves. Set the task with `x-{{SLUG}}-task: code` or `model: "{{SLUG}}/task:code"`, and override with `x-{{SLUG}}-model: {{SLUG}}/<id>` or `model: "{{SLUG}}/<id>"`.

## MCP server

`scripts/kif-mcp.mjs` is a zero-dependency MCP server over stdio with three tools: `ask` (an answer through the gateway plus its routing metadata: model, rule, cache, cost, saving), `status` (paid, list price, unchecked share, cache hit rate, escalation rate, request count) and `cost_by_tag` (spend and savings by pr, ticket, feature and task). Point a client at it with command `node` and args `scripts/kif-mcp.mjs` (run from this folder, or give the absolute path; set `KIF_DB` if the ledger lives elsewhere):

```json
{
  "mcpServers": {
    "{{SLUG}}": { "command": "node", "args": ["scripts/kif-mcp.mjs"] }
  }
}
```

Use `node` directly in a client config, not `npm run mcp`: npm prints its own banner on stdout, which is fine for a manual check but not on a JSON-RPC channel.

Over HTTP, the running gateway also serves the same tools at `POST /mcp` (MCP streamable HTTP, one JSON-RPC message per request, answered as JSON), on its own local address only. It needs a gateway key, and `ask` runs under that key's monthly cap, rate limit and person budget like any other request. `status` and `cost_by_tag` read the whole ledger, so over HTTP they also need the admin key in `x-admin-key`; without it only `ask` is listed. Requests from a browser origin other than localhost are refused. For Claude Code:

```sh
claude mcp add --transport http {{SLUG}} http://127.0.0.1:8787/mcp --header "Authorization: Bearer {{SLUG}}_..."
```

The server side is tested offline (initialize, the 202 for notifications, tools/list, an `ask` that lands in the ledger, the budget refusal, and the bad-key, bad-origin, batch and bad-JSON refusals). No MCP client was connected to it here.

## Dashboard

Open http://127.0.0.1:8787/dashboard and enter `KIF_ADMIN_KEY`.

## Document sources

`node scripts/ingest.js sources.json` runs a full sync of each listed source. A changed document gets a new version and the old version loses its text and its index entry, so retrieval can never return it; a document gone from the source is superseded too. Real connectors, all read-only:

```json
[ { "name": "policy-docs", "type": "gdocs", "documents": ["<document id>"], "access": { "teams": ["support"] } },
  { "name": "store-hours", "type": "gsheets", "spreadsheets": [{ "id": "<spreadsheet id>", "range": "Sheet1" }], "access": { "teams": ["support", "web"] } },
  { "name": "kb-bucket", "type": "s3", "bucket": "<bucket>", "prefix": "kb/", "region": "eu-west-1",
    "access": { "people": [{ "team": "support", "person": "alice" }] } } ]
```

- **Google Docs and Sheets** need an OAuth client from the Google Cloud console with the Docs and Sheets APIs on and the `documents.readonly` and `spreadsheets.readonly` scopes, plus a refresh token: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`. Or `GOOGLE_APPLICATION_CREDENTIALS` naming a service account key file the documents are shared with. A Doc is refetched only when its `revisionId` changes; Sheets has no revision id without the Drive API, so each row's text is compared instead (one document per row, keyed by the first column).
- **S3** needs an IAM access key with `s3:ListBucket` and `s3:GetObject` on the one bucket: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`. An object is refetched only when its ETag changes. Only text objects (`.md`, `.txt`, `.html`, `.json`, `.csv`) up to 1 MB are read.

**Who may read a source.** A source with no access list is closed to everyone until one is set: no key can retrieve its documents. Add `"access": { "teams": ["<team>"], "people": [{ "team": "<team>", "person": "<name>" }] }` to a source to limit it: a listed team lets every key of that team read it, a listed person only that person's keys. Each sync records which source type owns the source name; at request time the gateway asks that owner, for this person, before any of its documents are retrieved, and a source name with no recorded owner is never retrieved. A ledger made before this check has no owners or access lists recorded: add `access` to each source and run the sync once more. Files attached in the chat keep their own rule: only the team that uploaded them.

Each connector is tested offline against a local stand-in of its API; none has been run against the real Google or AWS service yet. A source with `"fixture"` reads that file instead (Postgres and Mongo are fixture-only until their drivers are approved).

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
- Quality gates catch broken answers (bad JSON, bad code, empty or truncated text), not subtly wrong ones.
- No fine-tuning yet. Compression only selects passages; it never rewrites them.
