# Testing

## How to run

```bash
npm run test:all
```

`npm run test:all` runs `npm test` (unit, end-to-end and hardening tests, every file in `test/`) and then `npm run test:fresh` (the fresh-install check, both ways).

- **No network needed:** all of `npm test` (fake upstreams on 127.0.0.1) and the offline fresh install. They must pass on any machine that has the embedding model (`node scripts/get-embed-model.mjs`, a download). Without it one test in `sources.test.js` fails: the word-hashing fallback also picks a passage that does not belong.
- **Needs the internet:** the live fresh install (keyless tier) and the benchmark (`npm run bench`). Their results are recorded, not required: a third party being down never fails `test:all`.

Last run: 2026-12-25 on macOS, Node 24.11, on the phase-6 branch. 358 of 358 tests passed with the embedding model downloaded, 357 of 358 without it; offline fresh install PASS; live fresh install PASS (external, see 1b).

## Hardening pass

| # | Test | What it proves | Result |
|---|---|---|---|
| 1a | `scripts/test-fresh.mjs offline` | Fresh copy (no .env, DB or keys): `npm start`, `keys.js create`, one kif/auto question against a local Ollama-like stub → 200, non-empty answer, exactly 1 ledger row. No network. | PASS (3 of 3 runs) |
| 1b | `scripts/test-fresh.mjs live` | Same fresh install through the keyless third-party tier. **Depends on an external service**: recorded, never fails the run. | PASS on 2026-12-25 (200, 1 ledger row). It failed on 2026-12-15 with HTTP 400 from the provider: it can be down again any day. |
| 2 | `providers.test.js (5)` | Order is configured key → running local Ollama (model pulled) → keyless; pinned with all three, Ollama only, keyless only; keyless is the last ladder rung. | PASS |
| 3 | `restart.test.js` | SIGKILL during a 3 s upstream call on a real file DB; restart: integrity_check ok, no half-written row, totals query works, new request 200, the killed request's Idempotency-Key is free again. | PASS |
| 4 | `errors.test.js (14)` | No key / bad key → 401 authentication_error; expired → 401 key_expired; over monthly cap → 429 quota_exceeded + Retry-After; bad JSON → 400; >10 MB → 413 payload_too_large; upstream 500 → 502 with fallbacks in route_reason; timeout → 504 upstream_timeout; upstream model_not_found → 502 model_not_found; stale data version → miss. | PASS |
| 5 | `concurrency.test.js (2)` | 25 identical concurrent requests → 1 upstream call, 25×200 same answer, 1 priced row + 24 $0 cache hits; 25 different → 25 calls, 25 whole rows, each response its own answer. | PASS |
| 6 | `isolation.test.js (2)` | Cache key includes the team: B never gets A's stored answer, exact or semantic, in sem_cache and the older cache table. | PASS |
| 7 | `hygiene.test.js` | Sentinel in prompt and answer, customer name and gateway key: none appear in the captured server log, in any column of any ledger row, or in 6 error bodies. Team stored as a hash. | PASS |
| 8 | `offline.test.js (3)` | KIF_OFFLINE=1: external providers refused (keys included), clear 503 when no local provider, 0 upstream calls, no cache or idempotency rows, /api/config `offline: true`. | PASS |
| 9 | `brand.test.js (3)` | Name only in src/brand.js; README.md rendered from README.template.md; MCP, terminal view, pages and metadata read the constant; a planted copy fails the test. | PASS |
| 10 | `usage.test.js` | Who sees which ledger rows: a key never gets another person's, another team's or the whole ledger's, in any view; paging past 50 calls; cost per session, tag, pull request and finished job; the trace, the review, the live view and the monthly report add up. | PASS |

## On your own server

What running it on a server of your own rests on today. Nothing here says where a server or a model provider is: that is the choice of whoever runs it.

| Statement | Evidence |
|---|---|
| It installs from the files alone, with no key and no account | Run 2026-12-26: `node scripts/test-fresh.mjs offline`, PASS |
| One database file can be copied while requests are written, and a gateway starts on the copy | Run 2026-12-25: `deploy.test.js` |
| Two gateway processes on one file keep one rate limit, one budget, one count of running calls and one owner of each Idempotency-Key; a crashed one frees what it held | Run 2026-12-26: `restart.test.js`, `concurrency.test.js`, on one machine |
| Everything stored about a person or an organisation can be exported, and erased so that it is nowhere in the database file | Run 2026-12-26: `erase.test.js`. Backups and what a model provider kept are not reached |
| The files the container image gets are enough to start, make a key, answer and back up | Run 2026-12-25: `deploy.test.js`, without Docker |
| The container image builds and answers | Run 2026-12-26: `node:24-slim` (linux/arm64, Node 24.24.0), image 467 MB. It runs as an ordinary user, answers, writes one ledger row, backs up, stops in 0.1 s, and a new container on the same volume keeps the key and the ledger. The model was a stand-in |
| Two containers on one volume keep one count of running calls and one owner of each Idempotency-Key | Run 2026-12-26: 16 calls at once with a limit of 4, 4 passed. A killed container's places came back after 56 s, not at once: containers cannot see each other's process |
| Offline mode answers from a real local model with no internet | Run 2026-12-26: Ollama 0.40.26 with Qwen3.5 4B (Q4_K_M, text only) on a MacBook Air M4 with 16 GB. Gateway and model ran where every address but this machine was refused; the machine itself was online. Chat 4 of 4, Auto 4 of 4, tool call 4 of 4, answer from the tool's result 4 of 4, JSON 2 of 4 (both misses thought until the 3,000-token limit) |
| The container answers from that model with no way to the internet | Run 2026-12-26: a container on an internal network with one relay to the model: one chat, one ledger row, lane `ollama` |
| Real Claude Code on that model fixes the planted bug from the README | Run 2026-12-26: 3 of 3, in 60 to 139 s, with three tools and `OLLAMA_CONTEXT_LENGTH=32768`. One wrong character in a two-file folder: it says nothing about larger work |
| Ollama reads the whole prompt | **Not by default**: at its default of 4,096 tokens here it cut a 7,096-token prompt without an error, and the answer was wrong. With `OLLAMA_CONTEXT_LENGTH=32768` it was right. The gateway does not notice the cut |
| Several machines sharing one ledger | Not supported: the ledger is one SQLite file on one machine |

Local-only mode (`KIF_OFFLINE=1`) refuses every outside model provider. It is not a promise that nothing leaves the machine: `OLLAMA_URL` may point to another machine, and document sources you connect are still read. Saved chats are stored with their text in the ledger file.

Not covered:

- Offline mode on any other model or machine, and with the network cable really out: see the table above for the one that was run.
- Offline blocking of the GitHub and Jira tag lookups: the code returns before any fetch, but no test watches the network for it.
- Single-flight across several gateway processes: in-process only (marked `shortcut:` in src/pipeline.js).

## Every test, from the run of 2026-12-15

| File | Test (what it proves) | Result |
|---|---|---|
| anthropic.test.js | toOpenAI: system array, tool round trip keeps ids, tool_result before text, image, tools | PASS |
| anthropic.test.js | toAnthropic: text + tool_calls -> tool_use with parsed input; bad args -> {}; never empty | PASS |
| anthropic.test.js | POST /v1/messages end to end: tools in, tool_use out, tags ledgered | PASS |
| anthropic.test.js | stream:true emits the exact Anthropic event sequence; deltas add up | PASS |
| anthropic.test.js | 401 comes back in Anthropic error shape; bad body is invalid_request_error | PASS |
| anthropic.test.js | count_tokens returns an estimate | PASS |
| bench.test.js | the workload is 24 requests of 2000 to 6000 tokens of context, with the repeats a real queue has | PASS |
| bench.test.js | replay totals are reproducible to the cent from the fixtures | PASS |
| bench.test.js | savings = counterfactual - actual and cache hit rate = hits / requests, for every type and overall | PASS |
| bench.test.js | every task type appears, and a failed request is counted, not hidden | PASS |
| brand.test.js | no second hard-coded copy of the product name | PASS |
| brand.test.js | README.md is rendered from the template with the current name | PASS |
| brand.test.js | the surfaces read the constant: MCP server, terminal view, pages, response metadata | PASS |
| cache.test.js | freshness rule: needs data version and no tools | PASS |
| cache.test.js | exact, near-duplicate hit, different version and ttl miss | PASS |
| compress.test.js | keeps system and last message, the answer passage; drops filler and duplicates | PASS |
| compress.test.js | duplicated relevant paragraph is kept once | PASS |
| compress.test.js | short constraint messages and tool results are never touched | PASS |
| concurrency.test.js | 25 simultaneous identical requests: one upstream call, 25 x 200 with one answer, 1 priced row + 24 cache hits | PASS |
| concurrency.test.js | 25 simultaneous different requests: 25 upstream calls, 25 correct rows, no interleaving | PASS |
| connectors.test.js | /api/config has the ladder, task map and live providers, and no value that looks like a key | PASS |
| connectors.test.js | unconfigured connectors return connected:false instead of throwing | PASS |
| connectors.test.js | the app page renders with no network calls beyond /api/config and /api/settings | PASS |
| cost.test.js | actual_usd is tokens times published price over every attempt, to 8 decimals | PASS |
| cost.test.js | a row with a failed attempt costs more than the same row without one | PASS |
| cost.test.js | an unverified answer saves nothing | PASS |
| e2e.test.js | rejects unknown key in OpenAI error shape | PASS |
| e2e.test.js | failed gate escalates one tier and is ledgered | PASS |
| e2e.test.js | cache needs a data version; then hits (exact and near), cost 0 | PASS |
| e2e.test.js | manual kif/<id> skips routing; stream returns SSE | PASS |
| e2e.test.js | task policy pins code to qwen3.8-27b; reason names the rule | PASS |
| e2e.test.js | x-kif-model header overrides the task map | PASS |
| e2e.test.js | a 429 falls up a tier and the reason records it | PASS |
| e2e.test.js | a 402 is a client error: returned once, never retried | PASS |
| e2e.test.js | x-kif-compress: 1 compresses and records the stats | PASS |
| e2e.test.js | an identical request with the same x-kif-data-version makes zero upstream calls | PASS |
| e2e.test.js | stats needs admin key and reports totals, tags, models | PASS |
| errors.test.js | a 429 from the upstream yields code rate_limited plus Retry-After, never the raw upstream body | PASS |
| errors.test.js | a bad gateway key yields 401 authentication_error, with a correlation id | PASS |
| errors.test.js | no usable provider yields 503 no_provider | PASS |
| errors.test.js | the gateway rate limit answers 429 rate_limited with Retry-After | PASS |
| errors.test.js | every other refusal carries a stable code | PASS |
| errors.test.js | no key at all -> 401 authentication_error | PASS |
| errors.test.js | expired key -> 401 key_expired | PASS |
| errors.test.js | over the key's monthly cap -> 429 quota_exceeded with Retry-After | PASS |
| errors.test.js | malformed JSON body -> 400 invalid_request | PASS |
| errors.test.js | body over 10 MB -> 413 payload_too_large | PASS |
| errors.test.js | upstream 500 -> 502 upstream_unavailable, and the fallback attempts are in route_reason | PASS |
| errors.test.js | upstream timeout -> 504 upstream_timeout | PASS |
| errors.test.js | upstream 404 model_not_found -> 502 model_not_found, never 400 invalid_request | PASS |
| errors.test.js | cache entry with a stale data version -> miss, never a hit | PASS |
| gates.test.js | json gate: parse and schema | PASS |
| gates.test.js | code gate: js syntax, bracket balance, python | PASS |
| gates.test.js | agent gate: declared tool, args, required params | PASS |
| gates.test.js | text gate: empty, truncated, refusal, repetition, script, item count | PASS |
| hygiene.test.js | the sentinel and the key appear nowhere in the log file, the ledger or the error bodies | PASS |
| isolation.test.js | sem_cache: A caches; identical and similar questions from B are misses and never see A's answer | PASS |
| isolation.test.js | the older cache table: a different team is a different key, exact and near lookups both miss | PASS |
| ledger.test.js | actual counts every attempt, baseline prices only the final answer | PASS |
| ledger.test.js | cache hit costs 0 and baseline factor scales tokens | PASS |
| mcp.test.js | initialize, tools/list, tools/call status and cost_by_tag, and a JSON-RPC error for an unknown method | PASS |
| mcp.test.js | bad JSON and a bad tool argument come back as JSON-RPC errors | PASS |
| metadata.test.js | a pinned request reports routing_mode pinned and the pinned model in served_by | PASS |
| metadata.test.js | an auto request reports the rule that chose it, the same string the ledger stores | PASS |
| metadata.test.js | correlation_id appears in the response and in the same ledger row | PASS |
| metadata.test.js | a miss says cache.hit false; a hit says cache.hit true and costs 0 | PASS |
| metadata.test.js | cost_by_tag is read from the ledger and matches the dashboard field | PASS |
| metadata.test.js | reasoning_effort: reported, mapped to the nearest level, sent only to models that take it | PASS |
| metadata.test.js | Idempotency-Key replays within 24 h without a second model call or charge | PASS |
| metadata.test.js | model list and per-model detail come from models.json | PASS |
| offline.test.js | offline refuses every external provider, keys included; only a local one is offered | PASS |
| offline.test.js | offline with no local provider: a clear 503, no upstream call, /api/config says offline | PASS |
| offline.test.js | offline with a local provider: answers, but writes no cache and replays nothing | PASS |
| providers.test.js | all three available: the configured key first, Ollama second, keyless last | PASS |
| providers.test.js | only Ollama running: Ollama serves, keyless stays behind it | PASS |
| providers.test.js | nothing but keyless: the keyless model is the only one live | PASS |
| providers.test.js | Ollama counts only when it is running and has the model pulled | PASS |
| providers.test.js | when every keyed or local rung fails, the keyless model is the last rung | PASS |
| restart.test.js | SIGKILL mid-request, restart: clean DB, no half row, totals work, new request succeeds | PASS |
| router.test.js | easy short prompt scores into tier 0 | PASS |
| router.test.js | hard design prompt scores into tier 2 | PASS |
| router.test.js | mid prompt lands in the ambiguous band | PASS |
| router.test.js | output type detection | PASS |
| semcache.test.js | exact hit | PASS |
| semcache.test.js | reworded question hits semantically | PASS |
| semcache.test.js | unrelated and near-but-different questions miss | PASS |
| semcache.test.js | different data version or team misses | PASS |
| semcache.test.js | entry older than 7 days misses | PASS |
| semcache.test.js | no data version means no cache | PASS |
| status.test.js | missing or empty ledger prints a hint, not a crash | PASS |
| status.test.js | seeded rows produce totals; --tag filters; --oneline is one line | PASS |
| tagging.test.js | branch feature/KIF-12-x yields ticket KIF-12; commit subject yields PR | PASS |
| tagging.test.js | outside a repo returns {} and never throws | PASS |
| tagging.test.js | reads a real temp git repo; explicit header wins | PASS |
| taskpolicy.test.js | map pins code to qwen3.8-27b, inferred from features | PASS |
| taskpolicy.test.js | task from header or kif/task:<name> model | PASS |
| taskpolicy.test.js | override wins: header over model over task map | PASS |
| taskpolicy.test.js | unknown task and text fall to the default (auto) | PASS |
| taskpolicy.test.js | ladder climbs tiers, max 3 rungs, never repeats a model | PASS |
