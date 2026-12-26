# Free-route audit, 2026-12-25

Branch `phase-5-evidence`. Start HEAD `9417b11`. End HEAD: the last commit to this file (code `afecdf7`, report `8373565` and one wording fix after it).

Tests before: 405, of which 403 passed and 2 failed. The count of 358 belongs to the phase 6 branch. The two failures were SDK connection errors in `test/anthropic.test.js` and `test/chat-stream.test.js`; see "Not proven".

Tests after: 409, of which 406 passed, 0 failed and 3 were skipped (the live tests, which need `KIF_LIVE=1`; run separately, 3 of 3 passed). The 4 extra tests are mine.

Counts: FREE ROUTE BUILT 1 / BLOCKED 41 / NOT COVERED 0. That is 42 rows: the 36 items, with 159 split in two, and the 5 closing entries.

**Phase 5 was not running when this audit began.** Its last log line is from 13:01 and no process of it was alive at 13:08. I did not stop it, and under hard rule 2 I did not restart it. 11 long chats, 33 short tasks, 25 documents and 1 Auto task are still open.

Where the request was ambiguous I took the stricter reading:
- The phase 5 lanes (Groq, Cloudflare, NVIDIA) stay reserved although the runs had stopped, so nothing here spent their quota.
- Item 159 counts as built only for Docs and Sheets. S3 stays blocked, although a real Amazon bucket was read.
- A free route that never answered counts as blocked.
- For each candidate the deciding rule is named, not all five.

The plan file was found, in this project's own earlier scratchpad, and its closing section was read in full.

## Summary table

| Item | Title | Verdict | Blocker or route, one line | Paid cost |
| --- | --- | --- | --- | --- |
| 52 | Auto chooses among only 3 small models | BLOCKED | Opus 5.6 needs bought Anthropic credits | $4/$20 per 1M (Opus 5.6) |
| 67 | No OpenAI frontier models | BLOCKED | OpenAI free tier does not include any of the three models | from $0.10/$0.50 to $8/$40 per 1M |
| 68 | No Anthropic frontier models | BLOCKED | Anthropic API needs bought credits | from $0.10/$0.50 to $4/$20 per 1M |
| 69 | No Google frontier models | BLOCKED | Gemini Carbon and Neon are not on the free tier | Carbon $4/$20, Neon $3/$15 per 1M |
| 75 | Far fewer open-weight models than the competitor names | BLOCKED | A free GLM 5.3 route exists on paper but refused all 14 calls | GLM 5.3 $1.40/$4.40, DeepSeek V4.1 Flash $0.30/$1.20 per 1M (Mistral) |
| 107 | No EU-only routing; Groq answered from "bom" | BLOCKED | No free EU model lane, and this machine is in India | $0.15/$0.60 per 1M plus 10% |
| 183 | Claude Code fails with 400 | BLOCKED | Works on a free lane, but only about 5 small tasks a day | $0.33/$0.71 per 1M (Groq Developer) |
| 184 | Codex is refused: tools of type "namespace" | BLOCKED | No longer refused, but the free limits allow about 5 small tasks a day | $0.33/$0.71 per 1M (Groq Developer) |
| 55 | Quality proven equal to a top model | BLOCKED | The comparison needs Opus 5.6 | about $4.41 once |
| 62 | Beat-the-router credits | BLOCKED | Giving credit away is spending money | your choice |
| 70 | Grok 4.7 | BLOCKED | xAI needs prepaid credits | $2/$6 per 1M |
| 72 | GPT-6.3 Astra | BLOCKED | No free tier for this model | $8/$40 short, $16/$60 long per 1M |
| 73 | Claude Fable 5.1 | BLOCKED | Anthropic API needs bought credits | $10/$50 per 1M |
| 77 | Image generation | BLOCKED | The named image models are paid only | xAI from $0.02 an image; OpenAI $8/$30 per 1M image tokens |
| 84 | Company-knowledge savings claim | BLOCKED | The comparison needs Opus 5.6 | about $1.37 once |
| 85 | Tailored-models savings claim | BLOCKED | Training and hosting a tuned model need payment, and the claim needs a top model | $4.00 minimum a training job, plus hosting |
| 86 | High-volume-backends savings claim | BLOCKED | The comparison needs Opus 5.6 | about $0.38 once |
| 111 | Web search stays in the EU | BLOCKED | Best lead: Staan. Needs a free key from Khushpal, and the gateway itself is in India | EUR 2 per 1,000 searches past the free amount (Staan) |
| 119 | Compliance programme | BLOCKED | An outside auditor has to be paid | unverified |
| 162 | EU voice transcription | BLOCKED | OVHcloud key needs a payment method; the keyless limit is one call a year | $0 listed at OVHcloud, but a payment method is needed |
| 205 | Plans with an allowance | BLOCKED | Stripe is closed to you; Razorpay or Dodo need your identity checks | 2% to 4% of each payment, no monthly fee |
| 206 | Overage past the allowance | BLOCKED | Same missing merchant account | Metronome $0.04 per 1,000 events plus 0.8% |
| 207 | Prepaid credit | BLOCKED | Same missing merchant account | 2% to 4% of each payment |
| 208 | Automatic top-up | BLOCKED | Needs a saved mandate at a payment provider | 2% to 4% of each payment |
| 209 | Monthly statements and VAT invoices | BLOCKED | Needs a merchant account, tax details and a tax adviser | 0.4% per paid invoice (Stripe); adviser unverified |
| 214 | Managed service | BLOCKED | No free always-on host passes, and rule 4 forbids deploying | from EUR 5.49 a month without VAT |
| 218 | Company-only fine-tuned models | BLOCKED | Training and private hosting need payment | $4.00 minimum a job, plus hosting |
| 79 | "30+% cheaper" claim | BLOCKED | The comparison needs Sonnet 5.5 and Opus 5.6 | about $6.62 once |
| 80 | "35% cheaper, same quality" claim | BLOCKED | The comparison needs Opus 5.6, and about 785 tasks do not exist yet | about $29.40 once |
| 81 | Support savings claim | BLOCKED | The comparison needs Opus 5.6 | about $0.33 once |
| 82 | Document savings claim | BLOCKED | The comparison needs Opus 5.6 | about $1.36 to $3 once |
| 83 | Engineering-agent savings claim | BLOCKED | The comparison needs a Claude model; the plan priced it too low | about $14 once on Opus 5.6, about $7 on Sonnet 5.5 |
| 115 | Chat storage depends on the host | BLOCKED | Storage in the EU alone is possible for free, but the chats still run through India | from EUR 5.49 a month without VAT |
| 159a | Google Docs and Sheets tested only against stand-ins | FREE ROUTE BUILT | The real connectors read a real Doc and a real Sheet | $0 |
| 159b | Amazon S3 tested only against a stand-in | BLOCKED | Real Amazon S3 is read, but a private bucket needs an AWS account | unverified for a private bucket |
| 215 | Private cloud is one process and one database file | BLOCKED | Needs a real server, yours or a customer's | from EUR 5.49 a month without VAT |
| P5 | The free Groq account cannot carry real use | BLOCKED | Groq Developer needs a card | $0.33/$0.71 (120b), $0.17/$0.36 (20b), $0.80/$4.00 (qwen) per 1M |
| C1 | Groq Developer plan, pay per use | BLOCKED | See items 183, 184 and P5: card required | $5 lasts about 120 to 250 small fixes |
| C2 | $10 of OpenRouter credit, once | BLOCKED | See item P5: a purchase | $10.80 once |
| C3 | One honest quality comparison, once | BLOCKED | See items 55, 79 to 84 and 86: needs Opus 5.6 | $20 to about $45 once |
| C4 | A small server | BLOCKED | See items 214, 215 and 115 | from EUR 5.49 a month without VAT |
| C5 | EU inference at Mistral, pay per use | BLOCKED | See item 107: needs prepaid credits | $0.165/$0.66 per 1M |

## Items

### 52. Auto chooses among only 3 small models
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing and https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a: usage is "billed through prepaid usage credits. Buy credits before you use the API". No free tier on either page.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a: they come with a paid subscription, which your rules exclude.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing and https://vercel.com/ai-gateway/models?tier=free (2026-12-25). FAIL a: the $5 a month free credit needs a valid payment method on file. Claude Opus 5.6 is also marked "Free Credit: No".
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b: the free plan "ends after six months or when your credits are fully used", then the account closes. It also needs a new account (hard rule 7).
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a: listed only at $4/$20 per 1M tokens, with no `:free` version, so it needs bought credit.

Built: nothing

Blocked by: Anthropic: Claude Opus 5.6 can only be called with bought credits. No checked provider gives it free.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: Claude Opus 5.6 as the top rung. Price rechecked today: Opus 5.6 $4 in / $20 out per 1M tokens, unchanged. It buys a strong model for requests the small ones fail.

Partial substitute: none. Adding another free open model would not be the named model, and the routing order is frozen by your earlier instruction.

### 67. No OpenAI frontier models
Verdict: BLOCKED

Candidates checked:
- OpenAI free tier. https://developers.openai.com/api/docs/models/gpt-6-luna, .../gpt-6.2-sol and .../gpt-6.3-astra (2026-12-25). FAIL a: the rate-limit table for gpt-6-luna says "Free: Not supported"; the tables for the other two start at the paid Build tier.
- OpenAI free daily tokens for sharing data. https://help.openai.com/en/articles/10306912-sharing-feedback-evaluation-and-fine-tuning-data-and-api-inputs-and-outputs-with-openai (2026-12-25). FAIL a and e: needs a paid tier and a positive balance, and the prompts are used for training.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- OpenRouter, openai/gpt-6.2-sol, gpt-6.3-astra, gpt-6-luna. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a: listed only at $2/$10, $8/$40 and $0.10/$0.50 per 1M tokens, with no `:free` version, so it needs bought credit.

Built: nothing

Blocked by: OpenAI: a paid usage tier is required for all three models.

Proof run: nothing run: no key and no free access.

Paid route: All three prices rechecked on OpenAI's pricing page today and unchanged. Paying buys the models and proof that an adapter works.

Partial substitute: none

### 68. No Anthropic frontier models
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: prepaid credits are required for every model, Haiku 5.5 included.

Proof run: nothing run: no key and no free access.

Paid route: Opus 5.6 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50 up to 100,000-token prompts: all rechecked today and unchanged. Paying buys the Claude models and the quality baseline for 55, 79 to 84 and 86.

Partial substitute: none

### 69. No Google frontier models
Verdict: BLOCKED

Candidates checked:
- Google AI Studio free tier. https://aistudio.google.com/docs/pricing (2026-12-25). FAIL a: Carbon and Neon are marked "not available" on the free tier. Prompts on the free tier are also used to improve Google's products (rule e).
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Google: both models need a billing account.

Proof run: nothing run: the configured Gemini key is not entitled to these two models under Google's own table.

Paid route: Prices rechecked today and unchanged. Paying buys the two strongest models and terms that allow EEA users.

Partial substitute: none new. The smaller free Gemini model already in the registry is not one of these.

### 75. Far fewer open-weight models than the competitor names
Verdict: BLOCKED

Candidates checked:
- OpenRouter, z-ai/glm-5.3:free. https://openrouter.ai/z-ai/glm-5.3:free and https://openrouter.ai/docs/api_reference/limits (2026-12-25). Passes a to d on paper (20 requests a minute, 50 a day) and allows own use only. FAILED when run: 14 calls, 0 answers.
- OpenRouter, prime-intellect/intellect-4:free. https://openrouter.ai/api/v1/models (2026-12-25). Not a named model (284B parameters, built on DeepSeek V4 Flash). One call, also refused with HTTP 429.
- Cloudflare Workers AI free allowance. https://developers.cloudflare.com/workers-ai/platform/pricing/ (2026-12-25). Passes a to d: 10,000 neurons a day, then calls "fail with an error". Kimi, GLM and DeepSeek V4 need the paid plan.
- OVHcloud keyless (lists DeepSeek V4.1 Flash). https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-getting-started (2026-12-25). FAIL a: a key needs a payment method. The keyless limit seen today is one call a year.
- Scaleway. https://www.scaleway.com/en/docs/generative-apis/faq/ (2026-12-25). FAIL c: after 1,000,000 tokens or 60 minutes of audio "you will be charged".
- Mistral. https://docs.mistral.ai/admin/billing-usage/usage-limits (2026-12-25). FAIL a: "Free mode includes ... no API usage"; keys on it answer HTTP 402 until prepaid credits are bought.
- NVIDIA developer endpoints. https://docs.api.nvidia.com/nim/docs/product (2026-12-25). FAIL e for real use: "free access to NIM API endpoints for prototyping".

Built: nothing

Blocked by: OpenRouter's free GLM 5.3 is served by one host, Decart, from a shared pool that was overloaded throughout. DeepSeek V4.1 Flash has no free version there.

Proof run: Through the gateway, then directly, one call every 3 minutes:

  ```
  POST /v1/chat/completions {"model":"<gateway>/glm-5.3"}  ->  HTTP 429  openrouter returned 429
  z-ai/glm-5.3:free 429 {"provider_name":"Decart","provider_error_code":"overloaded","limit_source":"upstream_provider_shared_pool"}
  refused 14, answered 0
  ```

  The gateway's registry entry worked as far as the refusal. I took it out again, because a route that has never answered should not ship. Run later: `node --env-file=.env -e 'fetch("https://openrouter.ai/api/v1/chat/completions",{method:"POST",headers:{authorization:"Bearer "+process.env.OPENROUTER_API_KEY,"content-type":"application/json"},body:JSON.stringify({model:"z-ai/glm-5.3:free",messages:[{role:"user",content:"17 times 23?"}]})}).then(async r=>console.log(r.status,await r.text()))'`

Paid route: Both Mistral prices rechecked today and unchanged. OpenRouter is cheaper today: GLM 5.3 $0.45/$2.00, DeepSeek V4.1 Flash $0.13/$0.59.

Partial substitute: none built

### 107. No EU-only routing; Groq answered from "bom"
Verdict: BLOCKED

Candidates checked:
- Mistral. https://docs.mistral.ai/admin/billing-usage/usage-limits (2026-12-25). FAIL a; see item 75.
- Scaleway. https://www.scaleway.com/en/docs/generative-apis/faq/ (2026-12-25). FAIL c; see item 75.
- OVHcloud. https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-getting-started (2026-12-25). FAIL a: a key needs a payment method. The keyless endpoint, called twice today for transcription, refused both times: HTTP 429, `x-ratelimit-limit-year: 1`, `retry-after: 575146` seconds (6.7 days).
- Groq free plan. https://console.groq.com/docs/rate-limits (2026-12-25). Not EU: replies name the Mumbai site. Limits: gpt-oss-120b, gpt-oss-20b and qwen3.8-27b each allow 10 requests a minute, 100 a day, 8,000 tokens a minute and 200,000 tokens a day.

Built: nothing

Blocked by: Mistral's regional endpoint, which needs prepaid credits. This machine is in India, so nothing that passes through it can meet the EU requirement, whatever the provider does.

Proof run: two keyless OVHcloud calls, both refused as shown above. Nothing else run.

Paid route: Mistral Small 4 $0.15/$0.60 plus 10% for regional processing (https://docs.mistral.ai/inference/regional-inference): rechecked today and unchanged. That page also limits which features the regional promise covers. Paying buys the model lane only; the gateway itself would still have to move.

Partial substitute: none

### 183. Claude Code fails with 400
Verdict: BLOCKED

Candidates checked:
- Groq free plan. https://console.groq.com/docs/rate-limits (2026-12-25). Passes a to d, but too small: gpt-oss-120b, gpt-oss-20b and qwen3.8-27b each allow 10 requests a minute, 100 a day, 8,000 tokens a minute and 200,000 tokens a day.
- OpenRouter free models. https://openrouter.ai/docs/api_reference/limits (2026-12-25). Passes a to d, but too small: 20 requests a minute and 50 a day, until $10 of credit has been bought. Terms allow own use, not reselling.
- Cloudflare Workers AI free allowance. https://developers.cloudflare.com/workers-ai/platform/pricing/ (2026-12-25). Passes a to d; see item 75.
- NVIDIA developer endpoints. https://docs.api.nvidia.com/nim/docs/product (2026-12-25). FAIL e; see item 75.

Built: nothing

Blocked by: free limits. The run below used 9 requests and 121,430 input tokens. On Groq every one of those requests (12,617 to 14,130 tokens) is above the 8,000 tokens-a-minute limit, so it is refused outright, and the whole task is 62% of the daily 200,000 tokens. On OpenRouter 50 requests a day is about 5 such tasks.

Proof run: real Claude Code 2.1.353, default tools, new home folder, through the gateway, on OpenRouter's free nemotron-3.5-lightning:

  ```
  claude -p "Running 'node test.mjs' fails. Fix the bug in add.mjs, then run the test." --allowedTools "Bash(node test.mjs)" Edit Read
  exit 0, 39 s, test: PASS, add.mjs: a + b
  ledger: 9 requests, 121,430 tokens in, 1,584 out, smallest request 12,617, largest 14,130
  ```

Paid route: Groq Developer: $0.33/$0.71 and 250,000 tokens a minute, rechecked today and unchanged; card required. The same task there would cost about $0.041.

Partial substitute: what already works: default Claude Code on a free lane, for a handful of small tasks a day on a small model. It does not give everyday use, and one passing one-line fix says little about real work.

### 184. Codex is refused: tools of type "namespace"
Verdict: BLOCKED

Candidates checked:
- Groq free plan. https://console.groq.com/docs/rate-limits (2026-12-25). Passes a to d, but too small; see item 183.
- OpenRouter free models. https://openrouter.ai/docs/api_reference/limits (2026-12-25). Passes a to d, but too small; see item 183.
- Cloudflare Workers AI free allowance. https://developers.cloudflare.com/workers-ai/platform/pricing/ (2026-12-25). Passes a to d; see item 75.
- NVIDIA developer endpoints. https://docs.api.nvidia.com/nim/docs/product (2026-12-25). FAIL e; see item 75.

Built: nothing

Blocked by: free limits. The passing run used 10 requests and 107,729 input tokens. Every request (9,746 to 11,591 tokens) is above Groq's free 8,000 a minute. OpenRouter's 50 a day is 5 such tasks.

Proof run: real Codex 0.180.0, default tools, new home folder, through the gateway, same free lane, two runs:

  ```
  codex exec --skip-git-repo-check --sandbox workspace-write "Running 'node test.mjs' fails. Fix the bug in add.mjs, then run the test."
  run 1: stopped by my 80 s limit, test still failing. One reply took 56 s, and the model called a tool that does not exist (apply_patch)
         7 requests, 73,477 in, 1,018 out
  run 2: exit 0, 26 s, test: PASS, 10 requests, 107,729 in, 1,280 out
  ```

Paid route: Same Groq prices, unchanged today; card required. The passing task would cost about $0.036.

Partial substitute: what already works: the "namespace" refusal is gone. One pass in two runs is not reliable.

### 55. Quality proven equal to a top model
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: Claude Opus 5.6 can only be called with bought credits. No checked provider gives it free.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: 150 tasks, about $3 to $6. Price rechecked today: Opus 5.6 $4 in / $20 out per 1M tokens, unchanged. Recomputed from the token counts our own tasks used: about $4.41, if Opus writes as much as our small model did. The plan's base formula alone gives $2.70 before reasoning.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered. Even when paid for, 150 tasks leave about 3.5 points of error either way on a 95% score, so they can show a large gap but not equality.

### 62. Beat-the-router credits
Verdict: BLOCKED

Candidates checked:
- No provider search applies: the item is a gift of paid credit. Vouchers from someone else's promotion fail rule b.

Built: nothing

Blocked by: hard rule 1. A credit is worth something only if it pays for paid model use, and there is none yet (see 207).

Proof run: nothing run.

Paid route: Whatever you choose to give. It buys the promotion only.

Partial substitute: none built. A blind side-by-side with a scoreboard is the plan's free half; it is not in the repo and gives no reward.

### 70. Grok 4.7
Verdict: BLOCKED

Candidates checked:
- xAI API. https://docs.grok.com/console/billing and https://docs.grok.com/developers/pricing (2026-12-25). FAIL a: credits are bought in advance; no free tier on either page.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- OpenRouter, x-ai/grok-4.7. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a: listed only at $2/$6 per 1M tokens, with no `:free` version, so it needs bought credit.

Built: nothing

Blocked by: xAI: prepaid credits.

Proof run: nothing run: no key and no free access.

Paid route: $2/$6 rechecked today and unchanged. It buys Grok 4.7 through the gateway.

Partial substitute: none

### 72. GPT-6.3 Astra
Verdict: BLOCKED

Candidates checked:
- OpenAI free tier. https://developers.openai.com/api/docs/models/gpt-6.3-astra (2026-12-25). FAIL a: the rate-limit table starts at the paid Build tier; there is no free row.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- OpenRouter, openai/gpt-6.3-astra. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a: listed only at $8/$40 per 1M tokens, with no `:free` version, so it needs bought credit.

Built: nothing

Blocked by: OpenAI: a paid usage tier.

Proof run: nothing run: no key and no free access.

Paid route: Both price bands rechecked today and unchanged. It buys this one model.

Partial substitute: none

### 73. Claude Fable 5.1
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-fable-5.1. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a: listed only at $10/$50 per 1M tokens, with no `:free` version, so it needs bought credit.

Built: nothing

Blocked by: Anthropic: prepaid credits.

Proof run: nothing run: no key and no free access.

Paid route: $10/$50 rechecked today and unchanged. The newer Fable 5.2 is cheaper at $8/$40, so buying 5.1 now makes little sense.

Partial substitute: none

### 77. Image generation
Verdict: BLOCKED

Candidates checked:
- xAI images. https://docs.grok.com/developers/pricing (2026-12-25). FAIL a: prepaid credits.
- OpenAI gpt-image-2.6. https://developers.openai.com/api/docs/pricing (2026-12-25). FAIL a: no free tier for images.
- Google image model. https://aistudio.google.com/docs/pricing (2026-12-25). FAIL a: images are "not supported" on the free tier.
- Cloudflare Workers AI free allowance. https://developers.cloudflare.com/workers-ai/platform/pricing/ (2026-12-25). Passes a to d: 10,000 neurons a day, then calls "fail with an error". Offers flux-1-schnell and FLUX.2 klein. Not one of the named models, and no training on prompts (https://developers.cloudflare.com/workers-ai/platform/data-usage/).

Built: nothing

Blocked by: xAI and OpenAI: payment. The free Cloudflare models are smaller and different, so they do not give the same result.

Proof run: not run, would disturb phase 5: Cloudflare's daily allowance is reserved for its remaining runs. To try the partial route later: `set -a; . ./.env; set +a; curl -s "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/run/@cf/black-forest-labs/flux-1-schnell" -H "authorization: Bearer $CLOUDFLARE_API_TOKEN" -d '{"prompt":"a red bicycle against a white wall"}' | head -c 200`

Paid route: xAI from $0.02 an image and OpenAI $8.00 in / $30.00 out per 1M image tokens: rechecked today and unchanged. It buys good pictures.

Partial substitute: none built. Cloudflare could make small, simple pictures for free; it would not give the quality this item asks for.

### 84. Company-knowledge savings claim
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: Claude Opus 5.6 can only be called with bought credits. No checked provider gives it free.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: about $1. Price rechecked today: Opus 5.6 $4 in / $20 out per 1M tokens, unchanged. Our own 25 questions average 11,922 tokens in, not 8,000, so about $1.37. It buys a comparison a buyer would accept.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered.

### 85. Tailored-models savings claim
Verdict: BLOCKED

Candidates checked:
- Together. https://www.together.ai/pricing (2026-12-25). FAIL a: paid; $4.00 minimum a job.
- Google Colab free. https://research.google.com/colaboratory/faq.html (2026-12-25). FAIL d: its limits are not published.
- Kaggle notebooks. https://www.kaggle.com/docs/notebooks (2026-12-25). Training only, unverified: a free P100 or two T4 GPUs and 12-hour sessions are stated; the weekly limit and the account checks could not be confirmed. Serving is not offered.
- Cloudflare LoRA serving. https://developers.cloudflare.com/workers-ai/features/fine-tunes/loras/ (2026-12-25). FAIL b: "in open beta and free during this period", and only for a few old base models.

Built: nothing

Blocked by: Together: payment for training and hosting. The savings side also needs Opus 5.6 (see 55).

Proof run: nothing run: no trained model, no data set and no comparison model exist.

Paid route: $0.34 per 1M training tokens for Qwen3.5 9B and the $4.00 minimum: rechecked today and unchanged. Price of hosting the tuned model: still unverified.

Partial substitute: none

### 86. High-volume-backends savings claim
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: Claude Opus 5.6 can only be called with bought credits. No checked provider gives it free.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: under $1. Price rechecked today: Opus 5.6 $4 in / $20 out per 1M tokens, unchanged. Recomputed from our 40 tasks: about $0.38. It buys a fair comparison.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered.

### 111. Web search stays in the EU
Verdict: BLOCKED

Candidates checked:
- Staan (Qwant and Ecosia). https://staan.ai/pricing, https://staan.ai/faq and https://staan.ai/privacy-policy (2026-12-25). 2,000 free searches every month, prepaid after that, not used to train models, hosted by OVHcloud in France by its own account. Two open points. The pages do not say whether sign-up needs a card. The privacy policy says some queries go to "a US-based service provider" as a fallback; a third-party comparison says you can ask them to switch that off. Terms are shown only at sign-up, so rule e is unverified.
- Linkup. https://docs.linkup.so/pages/documentation/platform/pricing (2026-12-25). FAIL b: $20 of credit, topped up only for "eligible accounts". Guaranteed local processing is for enterprise contracts (https://parallel.ai/articles/best-web-search-apis-eu-data-residency.md).
- Parallel. https://parallel.ai/pricing (2026-12-25). FAIL a: "$5 free monthly with a card on file".
- Mojeek. https://www.mojeek.com/services/search/web-search-api/ (2026-12-25). FAIL a: "A bank card is required to open an account".
- Tavily. https://docs.tavily.com/documentation/api-credits (2026-12-25). Free 1,000 credits a month without a card, but no EU processing is documented.
- GreenPT. https://greenpt.com/websearch-api (2026-12-25). FAIL b: a 14-day trial, then paid credits.

Built: nothing

Blocked by: needs a free key from Khushpal (Staan), and then the EU part still fails. This machine is in India, so nothing that passes through it can meet the EU requirement, whatever the provider does.

Proof run: nothing run: no key.

Paid route: The plan had no price. Read today: Staan EUR 2 per 1,000 searches after the free 2,000. The page also says you cannot set a monthly cap, but the balance is prepaid.

Partial substitute: none built. With a key and the US fallback off, the search step alone would be done by an EU provider. The words would still pass through this machine first.

### 119. Compliance programme
Verdict: BLOCKED

Candidates checked:
- Vanta. https://www.vanta.com/pricing (2026-12-25). No price shown, demo only.
- Sprinto. https://sprinto.com/pricing/ (2026-12-25). Unverified: HTTP 403 today.
- ISO 27001. https://www.iso.org/standard/27001 (2026-12-25). Unverified: HTTP 403 today.
- CSA STAR Level 1. https://cloudsecurityalliance.org/star (2026-12-25). A self-assessment, not a certificate. It does not give what the item asks for.

Built: nothing

Blocked by: the certificate is an independent auditor's opinion on a running organisation. Software cannot issue it, and there is no hosted service or company here to audit yet.

Proof run: nothing run.

Paid route: Price unverified, in the plan and today. It buys the certificate larger customers ask for.

Partial substitute: none

### 162. EU voice transcription
Verdict: BLOCKED

Candidates checked:
- OVHcloud whisper-large-v3. https://www.ovhcloud.com/en/public-cloud/ai-endpoints/catalog/whisper-large-v3/ (2026-12-25). FAIL a: a key needs a payment method. The keyless endpoint, called twice today for transcription, refused both times: HTTP 429, `x-ratelimit-limit-year: 1`, `retry-after: 575146` seconds (6.7 days).
- Scaleway. https://www.scaleway.com/en/docs/generative-apis/faq/ (2026-12-25). FAIL c; see item 75.
- Gladia. https://www.gladia.io/pricing (2026-12-25). FAIL b: EUR 50 of starting credit, once.
- Speechmatics. https://www.speechmatics.com/pricing.md (2026-12-25). FAIL b: $100 of starting credit, once. It does offer an EU location.
- Voxist. https://www.voxist.com/en/pricing (2026-12-25). FAIL a: from EUR 0.08 per audio hour; no free amount on its page.
- Groq whisper. https://console.groq.com/docs/rate-limits (2026-12-25). Free, but not EU.

Built: nothing

Blocked by: OVHcloud: a payment method on file. This machine is in India, so nothing that passes through it can meet the EU requirement, whatever the provider does.

Proof run: `curl -F file=@clip.wav -F model=whisper-large-v3 https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/audio/transcriptions` with a clip made by this Mac's own voice: HTTP 429 twice, as quoted above.

Paid route: The $0 listing was read by the plan; today's page does not show a price in its text, so unverified. A payment method buys transcription by an EU host.

Partial substitute: none

### 205. Plans with an allowance
Verdict: BLOCKED

Candidates checked:
- Stripe India. https://docs.stripe.com/india-accept-international-payments (2026-12-25). FAIL: "available by invite only in India", and for international payments "the Stripe business can't be an individual". The route the plan priced is not open to an India-based individual.
- Razorpay. https://razorpay.com/docs/payments/business-types-kyc-documents and https://razorpay.com/pricing/ (2026-12-25). Accepts "Individual/Unregistered Businesses" with identity checks. 2% plus GST per payment (a 0% launch offer is shown), no set-up fee, UPI included. Needs an account only you can open.
- Dodo Payments (reseller of record). https://docs.dodopayments.com/miscellaneous/faq and https://dodopayments.com/pricing (2026-12-25). Accepts Indian individuals with PAN and without GSTIN. 4% + 40 US cents (4% + 15 cents is also listed). It handles sales tax. Needs an account only you can open.
- Paddle. https://www.paddle.com/pricing (2026-12-25). 5% + 50 US cents. Whether it accepts an individual in India: unverified.
- Cashfree. https://www.cashfree.com/payment-gateway-charges/ (2026-12-25). 1.95% listed. Whether it accepts an unregistered individual: unverified, its activation page returned 404.

Built: nothing

Blocked by: an identity-checked merchant account that only you can open, and hard rule 1: no money may move, so no real charge can prove it. Test mode charges nobody. There is a second blocker: the free lanes may not be resold. OpenRouter's terms (section 7) bar "reselling API access to Models or otherwise developing a competing service" (https://openrouter.ai/terms), and NVIDIA offers its free endpoints for prototyping. Paid model access has to come before charging anyone.

Proof run: nothing run. No sandbox run either: it would not change the verdict.

Paid route: Stripe India 2%, 3% and 0.7% rechecked today and unchanged, but not open to an individual. Razorpay's 2% plus GST is the realistic figure. It buys charging anyone at all.

Partial substitute: none. Direct UPI to a personal bank account changes the cost, not the verdict. The Finance Ministry statement read today says person-to-person UPI is free at any amount, merchant payments up to Rs 2,000 stay free, and a merchant fee applies above Rs 2,000 (https://newsonair.gov.in/finance-ministry-clarifies-no-charges-on-person-to-person-upi-transactions/). But a plain UPI transfer sends the gateway no signed confirmation, so someone must match each payment to an account by hand.

### 206. Overage past the allowance
Verdict: BLOCKED

Candidates checked:
- Stripe India. https://docs.stripe.com/india-accept-international-payments (2026-12-25). FAIL: invite only, not open to an individual; see item 205.
- Razorpay. https://razorpay.com/docs/payments/business-types-kyc-documents (2026-12-25). Needs an account from you; see item 205.
- Dodo Payments (reseller of record). https://docs.dodopayments.com/miscellaneous/faq (2026-12-25). Needs an account from you; see item 205.
- Paddle. https://www.paddle.com/pricing (2026-12-25). Needs an account from you; see item 205.
- Cashfree. https://www.cashfree.com/payment-gateway-charges/ (2026-12-25). Needs an account from you; see item 205.
- Metronome. https://metronome.com/pricing (2026-12-25). FAIL a: paid from the first event, and it bills through Stripe.

Built: nothing

Blocked by: an identity-checked merchant account that only you can open, and hard rule 1: no money may move, so no real charge can prove it. Test mode charges nobody.

Proof run: nothing run.

Paid route: Stripe 0.7% and Metronome $0.04 per 1,000 events plus 0.8%: rechecked today and unchanged. The ledger already counts usage, so the metering part need not be bought.

Partial substitute: none. Direct UPI does not help: overage is charged afterwards, and a transfer cannot be pulled from the payer.

### 207. Prepaid credit
Verdict: BLOCKED

Candidates checked:
- Stripe India. https://docs.stripe.com/india-accept-international-payments (2026-12-25). FAIL: invite only, not open to an individual; see item 205.
- Razorpay. https://razorpay.com/docs/payments/business-types-kyc-documents (2026-12-25). Needs an account from you; see item 205.
- Dodo Payments (reseller of record). https://docs.dodopayments.com/miscellaneous/faq (2026-12-25). Needs an account from you; see item 205.
- Paddle. https://www.paddle.com/pricing (2026-12-25). Needs an account from you; see item 205.
- Cashfree. https://www.cashfree.com/payment-gateway-charges/ (2026-12-25). Needs an account from you; see item 205.

Built: nothing

Blocked by: an identity-checked merchant account that only you can open, and hard rule 1: no money may move, so no real charge can prove it. Test mode charges nobody. There is a second blocker: the free lanes may not be resold. OpenRouter's terms (section 7) bar "reselling API access to Models or otherwise developing a competing service" (https://openrouter.ai/terms), and NVIDIA offers its free endpoints for prototyping. Paid model access has to come before charging anyone.

Proof run: nothing run.

Paid route: Fees as in 205. It buys self-service top-up.

Partial substitute: none built. Direct UPI (see 205) would be a manual top-up, not self top-up.

### 208. Automatic top-up
Verdict: BLOCKED

Candidates checked:
- Stripe India. https://docs.stripe.com/india-accept-international-payments (2026-12-25). FAIL: invite only, not open to an individual; see item 205.
- Razorpay. https://razorpay.com/docs/payments/business-types-kyc-documents (2026-12-25). Needs an account from you; see item 205.
- Dodo Payments (reseller of record). https://docs.dodopayments.com/miscellaneous/faq (2026-12-25). Needs an account from you; see item 205.
- Paddle. https://www.paddle.com/pricing (2026-12-25). Needs an account from you; see item 205.
- Cashfree. https://www.cashfree.com/payment-gateway-charges/ (2026-12-25). Needs an account from you; see item 205.

Built: nothing

Blocked by: an identity-checked merchant account that only you can open, and hard rule 1: no money may move, so no real charge can prove it. Test mode charges nobody. Automatic top-up also needs the payer's standing permission, which only a provider can hold.

Proof run: nothing run.

Paid route: Fees as in 205. It buys real automatic top-up.

Partial substitute: none. Direct UPI cannot do this at all: every transfer needs the payer to approve it.

### 209. Monthly statements and VAT invoices
Verdict: BLOCKED

Candidates checked:
- Stripe India. https://docs.stripe.com/india-accept-international-payments (2026-12-25). FAIL: invite only, not open to an individual; see item 205.
- Razorpay. https://razorpay.com/docs/payments/business-types-kyc-documents (2026-12-25). Needs an account from you; see item 205.
- Dodo Payments (reseller of record). https://docs.dodopayments.com/miscellaneous/faq (2026-12-25). Needs an account from you; see item 205.
- Paddle. https://www.paddle.com/pricing (2026-12-25). Needs an account from you; see item 205.
- Cashfree. https://www.cashfree.com/payment-gateway-charges/ (2026-12-25). Needs an account from you; see item 205.

Built: nothing

Blocked by: an identity-checked merchant account that only you can open, and hard rule 1: no money may move, so no real charge can prove it. Test mode charges nobody. A correct tax invoice also needs your registration status and a tax adviser's answer.

Proof run: nothing run.

Paid route: Stripe 0.4% per paid invoice rechecked today and unchanged; not open to you. Dodo sells as the merchant itself and handles the tax, which is the simplest route for an individual. Tax adviser: unverified.

Partial substitute: none built. A usage statement from the ledger is possible for free, but it is not an invoice.

### 214. Managed service
Verdict: BLOCKED

Candidates checked:
- Hetzner Cloud. https://www.hetzner.com/cloud/regular-performance/ (2026-12-25). FAIL a: EUR 5.49 a month without VAT; there is no free server.
- Fly.io. https://docs.fly.io/about/free-plan (2026-12-25). FAIL a and b: without a card, $1 of credit that expires after 7 days; the $5 a month needs a card.
- Render free web service. https://render.com/docs/free (2026-12-25). FAIL e for this use: "Do not use them for production applications". It also stops after 15 idle minutes and loses local SQLite files each time.
- SnapDeploy free container. https://snapdeploy.dev/pricing (2026-12-25). No card, but not the same result: 100 hours a month, sleeps after 15 minutes, 60 to 90 seconds to wake, and API calls do not wake it.
- alwaysdata free plan. https://www.alwaysdata.com/en/register/ (2026-12-25). FAIL a: the sign-up form says "you must validate a credit card". The plan is also for personal needs only.
- Koyeb. https://www.koyeb.com/pricing (2026-12-25). FAIL c: after the free credit "we start billing you on a pay-per-use basis".
- Oracle Cloud Free Tier. https://www.oracle.com/cloud/free/faq/ (2026-12-25). FAIL a: a credit or debit card is required at sign-up.
- Cloudflare quick tunnel. https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/ (2026-12-25). FAIL e: for testing. It would also open a port to the internet (hard rule 4).

Built: nothing

Blocked by: every checked host wants a card, sleeps, or forbids the use. Hard rule 4 also bars deploying today.

Proof run: nothing run: deploying is forbidden.

Paid route: Rechecked today: Hetzner EUR 5.49 a month without VAT, unchanged. Whether Hetzner wants a card or another payment method was not checked. Fly 512 MB $3.69 a month plus $0.15 per GB: also unchanged. It buys an address other people can reach.

Partial substitute: none. localhost reaches nobody else.

### 218. Company-only fine-tuned models
Verdict: BLOCKED

Candidates checked:
- Together. https://www.together.ai/pricing (2026-12-25). FAIL a: paid.
- Kaggle notebooks. https://www.kaggle.com/docs/notebooks (2026-12-25). Training only, unverified weekly limit; no private serving.
- Google Colab free. https://research.google.com/colaboratory/faq.html (2026-12-25). FAIL d: limits not published.
- Cloudflare LoRA serving. https://developers.cloudflare.com/workers-ai/features/fine-tunes/loras/ (2026-12-25). FAIL b: free only while in beta; old, small base models.

Built: nothing

Blocked by: Together: payment. No free host serves a private tuned model of 9B or 27B parameters without an end date.

Proof run: nothing run.

Paid route: Qwen3.5 9B $0.34 and Qwen3.8 27B $1.05 per 1M training tokens, $4.00 minimum: rechecked today and unchanged. Serving: unverified. It buys tuned models large enough to matter.

Partial substitute: none

### 79. "30+% cheaper" claim
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: both comparison models need bought credits.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: about $4 to $8. Prices unchanged today. Recomputed from our own token counts: about $6.62 for 150 tasks on both. It buys the right to state a percentage, whatever it turns out to be.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered.

### 80. "35% cheaper, same quality" claim
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: Claude Opus 5.6 can only be called with bought credits. No checked provider gives it free. The plan's 1,000 graded tasks also do not exist: the repo has 215 graded questions and 10 repair tasks.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: about $15 to $30. Price rechecked today: Opus 5.6 $4 in / $20 out per 1M tokens, unchanged. Recomputed at our token counts: $29.40, the top of the range. It buys a defensible answer, which may be "no". At 1,000 tasks the error is still about 1.4 points either way.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered.

### 81. Support savings claim
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: Claude Opus 5.6 can only be called with bought credits. No checked provider gives it free.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: under $1. Price rechecked today: Opus 5.6 $4 in / $20 out per 1M tokens, unchanged. Recomputed: about $0.33 for the 25 tasks.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered.

### 82. Document savings claim
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: Claude Opus 5.6 can only be called with bought credits. No checked provider gives it free.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: about $3 at 25,000 tokens a document. Price rechecked today: Opus 5.6 $4 in / $20 out per 1M tokens, unchanged. Our documents average 11,928 tokens, so the existing set costs about $1.36; at 25,000 tokens the input alone is $2.50.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered.

### 83. Engineering-agent savings claim
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Monthly API credits inside Claude Max, Ultra or Team plans. https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.
- AWS free plan (Bedrock). https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html (2026-12-25). FAIL b; see item 52.
- OpenRouter, anthropic/claude-opus-5.6. https://openrouter.ai/api/v1/models (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: every Claude model needs bought credits.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Plan: about $1 to $5. **That is too low for Opus or Sonnet.** Our 10 repair tasks average 254,958 tokens in and 18,928 out, so about $13.98 on Opus 5.6 or $6.99 on Sonnet 5.5, before any caching discount. A model that needs fewer steps would cost less.

Partial substitute: none. A run against a smaller model is not a partial answer to this claim, so none is offered.

### 115. Chat storage depends on the host
Verdict: BLOCKED

Candidates checked:
- Cloudflare D1. https://developers.cloudflare.com/d1/configuration/data-location/ and https://developers.cloudflare.com/d1/platform/pricing/ (2026-12-25). Passes a to d: 5 GB, 5 million rows read and 100,000 written a day, then queries fail; a database can be fixed to the EU when created. The existing token was refused by D1 (HTTP 401), so it needs a token from you.
- Turso. https://turso.tech/pricing and https://docs.turso.tech/api-reference/locations/list (2026-12-25). Free without a card, 5 GB, Ireland among its locations. Needs a new account.
- Neon. https://neon.com/pricing (2026-12-25). Free without a card. Needs a new account and a Postgres driver.
- Supabase. https://supabase.com/pricing (2026-12-25). Not suitable: free projects are "paused after 1 week of inactivity".
- Hetzner Cloud. https://www.hetzner.com/cloud/regular-performance/ (2026-12-25). FAIL a; see item 214.
- alwaysdata free plan. https://www.alwaysdata.com/en/register/ (2026-12-25). FAIL a; see item 214.

Built: nothing

Blocked by: an EU server. This machine is in India, so nothing that passes through it can meet the EU requirement, whatever the provider does. A remote database would hold the chats there, but every chat is still read and written here.

Proof run: the D1 permission check only: HTTP 401.

Paid route: Rechecked today: Hetzner EUR 5.49 a month without VAT, unchanged. Whether Hetzner wants a card or another payment method was not checked. Choose one of its EU locations. It buys shared chats processed and stored on one EU server.

Partial substitute: none built. The ledger uses Node's built-in SQLite, called directly throughout the code; moving it to a remote database is not a small change.

### 159a. Google Docs and Sheets tested only against stand-ins
Verdict: FREE ROUTE BUILT

Candidates checked:
- Google Docs API. https://developers.google.com/workspace/docs/api/limits (2026-12-25). PASS a to e: 3,000 reads a minute per project and 300 per user. "All use of the Google Docs API is available at no additional cost"; going over quota "doesn't incur extra charges". Terms (https://developers.google.com/terms) forbid offering the API itself to others; reading a customer's own files is normal use.
- Google Sheets API. https://developers.google.com/workspace/sheets/api/limits (2026-12-25). PASS a to e: 300 reads a minute per project and 60 per user, same wording on cost.

Built: `test/live-sources.test.js` (new), `README.template.md`, `README.md`. The connectors needed no change. Commit `afecdf7`.

Proof run: with the service account already configured, on the public sample files from Google's own quickstarts. Your document was not touched.

  ```
  $ KIF_LIVE=1 node --disable-warning=ExperimentalWarning --env-file=.env --test test/live-sources.test.js
  ✔ gdocs: the real service, read twice
  ✔ gsheets: the real service, read twice
  ✔ s3: the real service, read twice
  ℹ pass 3   ℹ fail 0        exit code 0

  $ node --env-file=.env scripts/ingest.js live-sources.json      (own database, run twice)
  google-sample-doc (gdocs): 1 added, 0 updated, 0 unchanged, 0 removed
  google-sample-sheet (gsheets): 30 added, 0 updated, 0 unchanged, 0 removed      exit 0
  google-sample-doc (gdocs): 0 added, 0 updated, 1 unchanged, 0 removed
  google-sample-sheet (gsheets): 0 added, 0 updated, 30 unchanged, 0 removed      exit 0
  ```

Partial substitute: not needed. Not shown: a Doc that changes between two syncs. The service account cannot make its own files (Google gives it 0 bytes of storage), so that takes a file you share.

### 159b. Amazon S3 tested only against a stand-in
Verdict: BLOCKED

Candidates checked:
- AWS free plan. https://aws.amazon.com/free/free-tier-faqs/ (2026-12-25). FAIL b: most new customers no longer need a card, but the plan ends after six months or when the credits run out. Needs a new account.
- Open bucket on Amazon S3 (NOAA). https://registry.opendata.aws/noaa-ghcn/ (2026-12-25). PASS for reading public data: "No AWS account required", public domain (CC0). The owner pays for requests in general (https://docs.aws.amazon.com/AmazonS3/latest/userguide/RequesterPaysBuckets.html); too many requests get HTTP 503. It has no private access to test.

Built: the partial route below. `src/connectors/s3.js`, `test/source-s3.test.js`, `test/live-sources.test.js`. Commit `afecdf7`.

Blocked by: AWS: a private bucket with an access key needs an AWS account, which only you can open and which is free for six months at most.

Proof run: same commands as 159a:

  ```
  noaa-open-bucket (s3): 3 added, 0 updated, 0 unchanged, 0 removed      exit 0
  noaa-open-bucket (s3): 0 added, 0 updated, 3 unchanged, 0 removed      exit 0
  ```

Paid route: Price for a private bucket: unverified; it would be cents for a test. It buys proof of signed access.

Partial substitute: **built.** The connector can now read an open bucket without a key (`"public": true`). It proves listing, the size limit, change detection and reading against real Amazon. It does **not** prove signed requests, permissions, lists over 1,000 objects, or a changing object.

### 215. Private cloud is one process and one database file
Verdict: BLOCKED

Candidates checked:
- Hetzner Cloud. https://www.hetzner.com/cloud/regular-performance/ (2026-12-25). FAIL a; see item 214.
- Fly.io. https://docs.fly.io/about/free-plan (2026-12-25). FAIL a and b; see item 214.
- Render free web service. https://render.com/docs/free (2026-12-25). FAIL e; see item 214.
- SnapDeploy free container. https://snapdeploy.dev/pricing (2026-12-25). Needs an account from you; see item 214.
- alwaysdata free plan. https://www.alwaysdata.com/en/register/ (2026-12-25). FAIL a; see item 214.
- Koyeb. https://www.koyeb.com/pricing (2026-12-25). FAIL c; see item 214.
- Oracle Cloud Free Tier. https://www.oracle.com/cloud/free/faq/ (2026-12-25). FAIL a; see item 214.

Built: nothing

Blocked by: a server outside this Mac. A run on localhost is not an installation at a customer.

Proof run: nothing run: no server, and deploying is forbidden.

Paid route: Rechecked today: Hetzner EUR 5.49 a month without VAT, unchanged. Whether Hetzner wants a card or another payment method was not checked. It buys a real private-cloud installation.

Partial substitute: none new. The start-up files from the earlier phase 6 work are on their own branch and have never run on a real server.

### P5. The free Groq account cannot carry real use
Verdict: BLOCKED

Candidates checked:
- Groq Developer. https://console.groq.com/docs/billing-faqs (2026-12-25). FAIL a: card, US bank account or SEPA required.
- Groq free plan. https://console.groq.com/docs/rate-limits (2026-12-25). Passes a to d, but too small; see item 183.
- OpenRouter free models. https://openrouter.ai/docs/api_reference/limits (2026-12-25). Passes a to d, but too small; see item 183.
- Cloudflare Workers AI free allowance. https://developers.cloudflare.com/workers-ai/platform/pricing/ (2026-12-25). Passes a to d; see item 75.
- NVIDIA developer endpoints. https://docs.api.nvidia.com/nim/docs/product (2026-12-25). FAIL e; see item 75.

Built: nothing

Blocked by: Groq: a card. Adding up the other free lanes still gives a few agent tasks a day (see 183 and 184), and a second Groq account is not allowed by your rules.

Proof run: the token counts in 183 and 184. No Groq call was made, because phase 5 needs that lane.

Paid route: All three prices, 250,000 tokens and 1,000 requests a minute: rechecked today and unchanged.

Partial substitute: none

### Closing section: the few purchases that would unlock the most

### C1. Groq Developer plan, pay per use
Verdict: BLOCKED

Candidates checked:
- Groq Developer. https://console.groq.com/docs/billing-faqs and https://console.groq.com/docs/spend-limits (2026-12-25). FAIL a: card required.

Built: nothing

Blocked by: Groq: a card.

Proof run: nothing run on Groq.

Paid route: Arithmetic: 44,962 x $0.33/1M + 6,480 x $0.71/1M = $0.0194, and $5 / $0.0194 = 257. The plan is right for that task. With default tools the tasks run today were larger: $0.041 for Claude Code (about 120 for $5) and $0.036 for Codex (about 137).

Partial substitute: none

Does the claimed benefit survive? **Mostly.** 250,000 tokens a minute does remove the block that stops default Claude Code and Codex. But "250 fixes for $5" is about 120 to 140 with default tools, and it would be a different model from today's run. The spending limit exists only once you are on the paid plan and Groq says it acts with a 10 to 15 minute delay, so it can be overshot. It gives no EU hosting.

### C2. $10 of OpenRouter credit, once
Verdict: BLOCKED

Candidates checked:
- OpenRouter limits. https://openrouter.ai/docs/api_reference/limits and https://openrouter.ai/docs/faq (2026-12-25). FAIL a: a purchase.

Built: nothing

Blocked by: OpenRouter: $10 of credit bought.

Proof run: the free account was read: 50 requests a day, $0 spent.

Paid route: Arithmetic: 5.5% of $10 is $0.55, below the $0.80 minimum, so $10.80. At 9 to 10 requests a small task, 1,000 a day is about 100 tasks instead of 5. OpenRouter may expire credits a year after purchase; whether the higher limit then stays: unverified.

Partial substitute: none

Does the claimed benefit survive? **Only the number does.** The limit rises to 1,000 a day, but it buys permission to ask, not an answer: the free GLM 5.3 refused 14 of 14 calls today with quota to spare. The small nemotron model did answer. The terms still bar reselling, so this helps your own use and not a service.

### C3. One honest quality comparison, once
Verdict: BLOCKED

Candidates checked:
- Anthropic API. https://platform.claude.com/docs/en/about-claude/pricing (2026-12-25). FAIL a; see item 52.
- Vercel AI Gateway. https://vercel.com/docs/ai-gateway/pricing (2026-12-25). FAIL a; see item 52.

Built: nothing

Blocked by: Anthropic: bought credits.

Proof run: nothing run: no free access to the named model exists, and your rules forbid a stand-in.

Paid route: Arithmetic, from our own token counts: every existing graded task once on Opus 5.6 is $20.14, of which the 10 agent repair tasks are $13.98. A 1,000-task run of the short groups is $29.40. Both together, without counting any task twice, come to about $45. The plan said $15 to $30.

Partial substitute: none

Does the claimed benefit survive? **Partly.** It would decide whether any saving may be claimed. $15 to $30 covers either the 1,000-task run or the existing set, not both. And about 785 of the 1,000 tasks still have to be written.

### C4. A small server
Verdict: BLOCKED

Candidates checked:
- Hetzner Cloud. https://www.hetzner.com/cloud/regular-performance/ (2026-12-25). FAIL a; see item 214.
- Fly.io. https://docs.fly.io/about/free-plan (2026-12-25). FAIL a and b; see item 214.
- Render free web service. https://render.com/docs/free (2026-12-25). FAIL e; see item 214.
- SnapDeploy free container. https://snapdeploy.dev/pricing (2026-12-25). Needs an account from you; see item 214.
- alwaysdata free plan. https://www.alwaysdata.com/en/register/ (2026-12-25). FAIL a; see item 214.
- Koyeb. https://www.koyeb.com/pricing (2026-12-25). FAIL c; see item 214.
- Oracle Cloud Free Tier. https://www.oracle.com/cloud/free/faq/ (2026-12-25). FAIL a; see item 214.

Built: nothing

Blocked by: a paid server, and hard rule 4 today.

Proof run: nothing run.

Paid route: Rechecked today: Hetzner EUR 5.49 a month without VAT, unchanged. Whether Hetzner wants a card or another payment method was not checked. Over a year that is EUR 65.88 without VAT.

Partial substitute: none

Does the claimed benefit survive? **Yes for an address and a lasting ledger, no for more.** One rented server is not an installation at a customer (215). For 115 it holds only if the whole gateway runs in an EU location, and the model calls would still leave for wherever each provider runs. Serving other people also needs model access that may be shared (see 205).

### C5. EU inference at Mistral, pay per use
Verdict: BLOCKED

Candidates checked:
- Mistral. https://docs.mistral.ai/admin/billing-usage/usage-limits (2026-12-25). FAIL a; see item 75.
- Mistral regional processing. https://docs.mistral.ai/inference/regional-inference (2026-12-25). FAIL a: billed at 1.1 times the list price.

Built: nothing

Blocked by: Mistral: prepaid credits.

Proof run: nothing run: no key.

Paid route: Arithmetic: $0.15 x 1.1 = $0.165 in and $0.60 x 1.1 = $0.66 out per 1M tokens. Prices unchanged today.

Partial substitute: none

Does the claimed benefit survive? **Partly.** It would turn a refusal into an answer from an EU endpoint. It would not make the route EU-only while the gateway runs on this machine, and Mistral's page excludes some features from the regional promise.

## Needs Khushpal

Free actions:
1. **Decide about phase 5** (55 and 106 stay open until then). Restart the long chats with `bash /private/tmp/claude-501/s/844875663725/scratchpad/ev/chats.sh <end time in epoch seconds>`, the short tasks with `.../ev/queue4.sh groq <end time>`, the documents with `.../ev/queue4.sh cf <end time>` after 05:30 on 26 December, and the rest with `.../ev/last.sh <end time>`.
2. **Keep this folder on the disk.** iCloud had moved 7,091 package files and some source files off this Mac, which is 96% full. Files then load one at a time or time out. Move the project out of Desktop, or turn off "Optimise Mac Storage". This helps every test and run.
3. **Staan search key** (111, search step only). Sign up at https://staan.ai/, stop if it asks for a card, read the terms shown there, ask support to switch off the US fallback, then put the key in `.env`.
4. **One Google Doc and one Sheet of your own** shared with the service account (159a, the change-between-syncs check).
5. **A Cloudflare token with D1 rights** (115, storage step only). It does not unblock the item.
6. **A Razorpay or Dodo account** (205 to 209). Opening one is free, but it needs your PAN and identity checks, and there is nothing that may be resold yet. Not worth doing now.

Purchases, by how many items each unblocks:
1. **Anthropic credits, $20 to about $45 once**: 55, 79 to 84 and 86 (8 items), and access for 52, 68 and 73.
2. **Groq Developer, $5 to start**: 183, 184 and P5 (3 items). The best value for everyday use.
3. **A server, from EUR 5.49 a month**: 214 and 215, and 115 if it is in an EU location (3 items).
4. **OpenAI credits**: 67 and 72, and pictures for 77.
5. **Together, $4.00 or more a job**: 85 and 218.
6. **Mistral credits**: 75, and the model step of 107.
7. **One item each**: Google billing (69), xAI (70), an OVHcloud payment method (162, transcription step only), an AWS account (159b), an auditor (119).

## Not proven

- Docs: a document that changes between two syncs. Sheets: the same. S3: signed requests, permissions, more than 1,000 objects, a changing object.
- Claude Code and Codex: one small bug each, on one small free model. Codex passed 1 of 2 runs.
- The Opus and Sonnet costs assume those models use as many tokens as our small model did. They have not been run.
- The cause of the two baseline failures, strictly speaking. Both tests load an SDK from disk while a 20 to 90 second clock runs. They failed while iCloud still held those files, the Anthropic one failed again the same way in a first run on the final code (176 seconds), and both passed in under a second once the files were back.
- Unverified prices and conditions: ISO, Sprinto and any auditor; hosting of a tuned model at Together; a private S3 bucket; OVHcloud's $0 listing; whether Staan needs a card; Kaggle's weekly limit; whether Paddle and Cashfree accept an individual; whether Hetzner needs a card.
- The Indian payment rules come from a public broadcaster's report of the ministry's statement. The payment network's own page could not be read.
- Legal readings of provider terms are mine, not a lawyer's.
