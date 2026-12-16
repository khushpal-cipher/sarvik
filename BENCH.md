# Benchmark: one working day

Written by `npm run bench`. Each mode keeps its own section; a new run of a mode replaces it.

<!-- bench:keyless -->
## Mode: keyless (2026-12-15)

- Provider: none answered
- Models live: openai-fast; served: none
- Baseline: claude-sonnet-5-5 at $2 / $10 per 1M tokens in / out
- Context per request: 7175 to 14229 characters (about 1794 to 3557 tokens), kept under the keyless tier's 16,000-character limit
- Cache hit = hits / requests. Escalation = escalated / answered by a model. Savings = (baseline cost - actual) / baseline cost. Per ticket and per PR = actual cost of the tagged requests / distinct tickets or PRs.

| Task type | Requests | Failed | Cache hit | Escalation | Tokens in | Tokens out | Actual cost | At claude-sonnet-5-5 list price | Savings | Per ticket | Per PR |
|---|---|---|---|---|---|---|---|---|---|---|---|
| support.triage | 4 | 4 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | - |
| support.answer | 7 | 7 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | - |
| dev.review | 3 | 3 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | $0.0000 |
| dev.explain | 4 | 4 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | $0.0000 |
| docs.summarise | 3 | 3 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | - |
| docs.rewrite | 3 | 3 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | - |
| **overall** | 24 | 24 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | $0.0000 |

Failed requests (counted in the table, not dropped):

- #1 support.triage: HTTP 400 invalid_request: upstream: pollinations returned 400
- #2 support.answer: HTTP 400 invalid_request: upstream: pollinations returned 400
- #3 dev.review: HTTP 400 invalid_request: upstream: pollinations returned 400
- #4 dev.explain: HTTP 400 invalid_request: upstream: pollinations returned 400
- #5 docs.summarise: HTTP 400 invalid_request: upstream: pollinations returned 400
- #6 support.answer: HTTP 400 invalid_request: upstream: pollinations returned 400
- #7 support.triage: HTTP 400 invalid_request: upstream: pollinations returned 400
- #8 docs.rewrite: HTTP 400 invalid_request: upstream: pollinations returned 400
- #9 dev.explain: HTTP 400 invalid_request: upstream: pollinations returned 400
- #10 support.answer: HTTP 400 invalid_request: upstream: pollinations returned 400
- #11 dev.review: HTTP 400 invalid_request: upstream: pollinations returned 400
- #12 docs.summarise: HTTP 400 invalid_request: upstream: pollinations returned 400
- #13 support.triage: HTTP 400 invalid_request: upstream: pollinations returned 400
- #14 support.answer: HTTP 400 invalid_request: upstream: pollinations returned 400
- #15 dev.explain: HTTP 400 invalid_request: upstream: pollinations returned 400
- #16 docs.rewrite: HTTP 400 invalid_request: upstream: pollinations returned 400
- #17 support.answer: HTTP 400 invalid_request: upstream: pollinations returned 400
- #18 dev.review: HTTP 400 invalid_request: upstream: pollinations returned 400
- #19 support.triage: HTTP 400 invalid_request: upstream: pollinations returned 400
- #20 support.answer: HTTP 400 invalid_request: upstream: pollinations returned 400
- #21 docs.summarise: HTTP 400 invalid_request: upstream: pollinations returned 400
- #22 dev.explain: HTTP 400 invalid_request: upstream: pollinations returned 400
- #23 docs.rewrite: HTTP 400 invalid_request: upstream: pollinations returned 400
- #24 support.answer: HTTP 400 invalid_request: upstream: pollinations returned 400

Nothing was measured: all 24 requests failed (listed above). Measured: every completion, token count, cache hit and escalation, from 24 live calls through the gateway to the keyless provider. Simulated: the company day (generated tickets, diffs and guides), the price of openai-fast (the keyless tier is free; it is priced at the tier-0 reference $0.10 / $0.50 per 1M) and the counterfactual (the same tokens at the baseline's list price).
<!-- /bench:keyless -->

<!-- bench:replay -->
## Mode: replay (2026-12-15)

- Provider: replay of bench/fixtures.json (recorded in keyless mode on 2026-12-15) through a local fake upstream
- Models live: gpt-oss-20b, openai-fast, qwen3-32b, gpt-oss-120b, llama-3.3-70b; served: none
- Baseline: claude-sonnet-5-5 at $2 / $10 per 1M tokens in / out
- Context per request: 7175 to 14229 characters (about 1794 to 3557 tokens), kept under the keyless tier's 16,000-character limit
- Cache hit = hits / requests. Escalation = escalated / answered by a model. Savings = (baseline cost - actual) / baseline cost. Per ticket and per PR = actual cost of the tagged requests / distinct tickets or PRs.

| Task type | Requests | Failed | Cache hit | Escalation | Tokens in | Tokens out | Actual cost | At claude-sonnet-5-5 list price | Savings | Per ticket | Per PR |
|---|---|---|---|---|---|---|---|---|---|---|---|
| support.triage | 4 | 4 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | - |
| support.answer | 7 | 7 | 0.0% | 0.0% | 0 | 0 | $0.0001 | $0.0000 | 0.0% | $0.0000 | - |
| dev.review | 3 | 3 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | $0.0000 |
| dev.explain | 4 | 4 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | $0.0000 |
| docs.summarise | 3 | 3 | 0.0% | 0.0% | 0 | 0 | $0.0002 | $0.0000 | 0.0% | $0.0002 | - |
| docs.rewrite | 3 | 3 | 0.0% | 0.0% | 0 | 0 | $0.0000 | $0.0000 | 0.0% | $0.0000 | - |
| **overall** | 24 | 24 | 0.0% | 0.0% | 0 | 0 | $0.0003 | $0.0000 | 0.0% | $0.0000 | $0.0000 |

Failed requests (counted in the table, not dropped):

- #1 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #2 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #3 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #4 dev.explain: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #5 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #6 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #7 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #8 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #9 dev.explain: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #10 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #11 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #12 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #13 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #14 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #15 dev.explain: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #16 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #17 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #18 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #19 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #20 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #21 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #22 dev.explain: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #23 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503
- #24 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fake returned 503

Nothing was measured: all 24 requests failed (listed above). Measured: nothing new: completions and token counts are replayed from bench/fixtures.json, and the router's one-word classifier answers are synthetic (prompt characters / 4). Simulated: the company day, routing across every model through a fake upstream, and the counterfactual (the same tokens at the baseline's list price). Use it to check the arithmetic, not as a saving.
<!-- /bench:replay -->

<!-- bench:fast -->
## Mode: fast (2026-12-15)

- Provider: groq
- Models live: gpt-oss-20b, openai-fast, qwen3-32b, gpt-oss-120b; served: gpt-oss-20b, qwen3-32b, gpt-oss-120b
- Baseline: claude-sonnet-5-5 at $2 / $10 per 1M tokens in / out (anthropic.com/pricing, checked 2026-12-15)
- Answered: 242. Failed: 58.
- Repriced on 2026-12-15 at the verified Groq list prices now in models.json (gpt-oss-20b $0.17 / $0.36, qwen/qwen3.8-27b $0.80 / $4.00, gpt-oss-120b $0.33 / $0.71 per 1M). The first version of this table used older, lower prices and showed 91.9% savings; that figure is withdrawn.
- Context per request: 8362 to 24394 characters (about 2091 to 6099 tokens)
- Cache hit = hits / requests. Escalation = escalated / answered by a model. Savings = (baseline cost - actual) / baseline cost. Per ticket and per PR = actual cost of the tagged requests / distinct tickets or PRs.

| Task type | Requests | Failed | Cache hit | Escalation | Tokens in | Tokens out | Actual cost | At claude-sonnet-5-5 list price | Savings | Per ticket | Per PR |
|---|---|---|---|---|---|---|---|---|---|---|---|
| support.triage | 50 | 13 | 0.0% | 48.6% | 148972 | 8944 | $0.0775 | $0.3874 | 80.0% | $0.0016 | - |
| support.answer | 87 | 4 | 70.1% | 4.5% | 7692 | 1196 | $0.0093 | $0.1200 | 92.3% | $0.0001 | - |
| dev.review | 38 | 12 | 0.0% | 100.0% | 140649 | 18600 | $0.1349 | $0.4002 | 66.3% | $0.0675 | $0.0675 |
| dev.explain | 50 | 3 | 48.0% | 56.5% | 18493 | 8771 | $0.0204 | $0.2333 | 91.3% | $0.0204 | $0.0204 |
| docs.summarise | 38 | 10 | 0.0% | 7.1% | 96990 | 6808 | $0.0723 | $0.2484 | 70.9% | $0.0723 | - |
| docs.rewrite | 37 | 16 | 0.0% | 0.0% | 73186 | 8493 | $0.0302 | $0.2313 | 87.0% | $0.0302 | - |
| **overall** | 300 | 58 | 28.3% | 38.2% | 485982 | 52812 | $0.3446 | $1.6206 | 78.7% | $0.0025 | $0.0777 |

Failed requests (counted in the table, not dropped):

- #73 support.triage: HTTP 400 invalid_request: upstream: groq returned 400
- #114 dev.review: HTTP 400 invalid_request: upstream: groq returned 413
- #143 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #152 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #156 docs.summarise: HTTP 429 rate_limited: upstream: groq returned 429
- #160 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #167 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #169 support.triage: HTTP 400 invalid_request: upstream: groq returned 400
- #176 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #184 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #186 dev.review: HTTP 429 rate_limited: upstream: groq returned 429
- #187 support.triage: HTTP 429 rate_limited: upstream: groq returned 429
- #191 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #200 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #203 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #204 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #205 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #208 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #209 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #210 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #211 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #213 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #214 dev.explain: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #215 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #216 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #217 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #219 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #221 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #223 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #224 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #225 dev.explain: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #227 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #228 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #229 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #232 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #233 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #234 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #235 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #237 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #238 dev.explain: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #239 docs.rewrite: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #240 support.answer: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #241 support.triage: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #243 dev.review: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #245 docs.summarise: HTTP 502 upstream_unavailable: all upstream providers failed: upstream: fetch failed
- #272 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #275 dev.review: HTTP 429 rate_limited: upstream: groq returned 429
- #276 docs.summarise: HTTP 429 rate_limited: upstream: groq returned 429
- #277 support.triage: HTTP 429 rate_limited: upstream: groq returned 429
- #280 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #282 dev.review: HTTP 429 rate_limited: upstream: groq returned 429
- #285 docs.summarise: HTTP 429 rate_limited: upstream: groq returned 429
- #287 docs.rewrite: HTTP 429 rate_limited: upstream: groq returned 429
- #289 support.triage: HTTP 429 rate_limited: upstream: groq returned 429
- #291 dev.review: HTTP 429 rate_limited: upstream: groq returned 429
- #295 support.triage: HTTP 429 rate_limited: upstream: groq returned 429
- #299 dev.review: HTTP 429 rate_limited: upstream: groq returned 429
- #300 docs.summarise: HTTP 429 rate_limited: upstream: groq returned 429

Measured: every completion, token count, cache hit and escalation, from 300 live calls through the gateway to Groq, priced at the Groq list prices in models.json (each with its source and date).

Where each figure comes from:

- **Live Groq calls:** every answer, every token count (in and out), every cache hit, every escalation and every failure in this table. Nothing in it is replayed. `bench/fixtures.json` was recorded from this run (157 completions) so a later `KIF_BENCH_MODE=replay` run can repeat it offline.
- **Estimated at list prices, not billed:** the dollar figures. Groq's free tier charged nothing. "Actual cost" is every attempt's measured tokens × the Groq list prices in models.json. The baseline column is each returned answer's recorded tokens at claude-sonnet-5-5 list rates ($2 in, $10 out per 1M; no cache rates, no factor): the 157 model answers (458,466 in, 49,134 out) plus, for each of the 85 cache hits, the tokens of the stored answer it returned (19,888 in, 17,260 out). Total 478,354 in, 66,394 out: 2 × 478,354 + 10 × 66,394 = 1,620,648, so $1.620648. It is not the Tokens in / out columns, which count every attempt that reached a model (escalations included: 27,516 in, 3,678 out more) and no cache hits. Failed requests add nothing to either side. For the 37 semantic hits the stored answer's prompt is a near-duplicate, not the hit's own prompt, so those tokens are an approximation of what a Sonnet call would have read.
- **How the repricing was done, without new requests:** `node bench/reprice-fast.mjs`. The run's own ledger was deleted with its temp folder, so the script rebuilds it from `bench/fast-2026-12-15.log` (model and cost of each request at the old prices) and `bench/fixtures.json` (exact tokens of all 157 model answers). Earlier attempts of escalated requests (27,516 tokens in, 3,678 out) are rebuilt per task type: the leftover tokens of each type, on the one cheaper rung whose old price reproduces the logged cost. It reproduces the first table's $0.1319, $0.0009 per ticket and $0.0267 per PR at the old prices before applying the new ones.
- **Label vs model:** the tier-1 rung `qwen3-32b` was served by Groq's `qwen/qwen3.8-27b`, priced at qwen/qwen3.8-27b's own Groq list price.
- **Every served model has a public price.** llama-3.3-70b (Groq: Contact Sales, no public price) served nothing in this run.
- **Code version:** the gateway that served this run was the build from 07:47 on 2026-12-15: after the qwen3.8-27b and model_not_found fixes, before the hardening changes (single flight, keyless as last rung, offline mode). Treat these figures as a first measurement, not a final one.

Failures, grouped (58 of 300; each is also listed above):

- 31 × 502 `upstream_unavailable`, "fetch failed": a network-level failure reaching Groq on every rung tried, retried 3 times per rung. The cause was not confirmed: the run's temporary ledger was deleted with the run.
- 24 × 429 `rate_limited`: Groq's free-tier token limit, still over after waiting out Retry-After 3 times.
- 2 × 400 from Groq on support.triage (JSON-mode requests). Groq's own error text was not kept.
- 1 × Groq 413 (request too large for the free tier), reported as 400 `invalid_request`.

Simulated: the company day (generated tickets, diffs and guides) and the counterfactual (each returned answer's recorded tokens, cache hits included, at the baseline's list rates).
<!-- /bench:fast -->
