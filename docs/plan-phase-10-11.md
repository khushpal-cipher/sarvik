# Plan for phases 10 and 11 (recovered)

Recovered from the session record on 27 December 2026.
The original plan file was kept in a temporary folder, and a restart of the Mac cleared that folder.

## How to read this file

- The item headings and entries are the plan's own words. Lines that start with "Recovered:" or "From the plan's section", and this section, were added during the recovery.
- Two names were taken out of the quoted text, because tracked files here do not carry them: "[the product]" is this product and "[the competitor]" is the company the plan compared it with. Nothing else was changed.
- BUILD: free to build. VERIFY ONLY: a check, not a build. SPLIT: a free half, and a half that needs money.
- "a free account you would have to open" in a "Uses" line, and what the "Work" line says is made by you, is work for the owner's own hands.
- "Proof (not run yet)" and prices are as the plan had them on 24 December 2026. They were not checked again.

- 11 full text: phase 10: 62, 77, 159; phase 11: 67, 68, 69, 70, 72, 73, 75, 85
- 9 partial: phase 10: 155, 162, 164; phase 11: 205, 206, 207, 208, 209, 218
- 15 number and short label only: phase 10: 153, 154, 156, 157, 158, 160, 161, 163, 165, 166, 167, 168, 171; phase 11: 210, 217

Added after the plan, from messages on 27 December 2026: 159, 162, 164 and 165, and the paid halves of 62 and 77, need the owner's money, an install or his explicit approval. The plan itself marks 164 and 165 BUILD.

## Phase 10. Chat app (19 items, about 1,400 lines)

Only this heading of the phase section survives. The lines under it are lost, and with them the order of work inside the phase; items are listed here by number.

### Phase 10: free items (15)

#### 153. Basic web chat (VERIFY ONLY, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 154. Standing instructions (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 155. Memory from chats (BUILD, phase 10)

**Recovered: partial.** Missing: the whole entry under the heading. Only this line, from the plan's section 4 (Dependencies), survives:

- 155 needs 117 because 117 comes first: must be deletable first.

#### 156. Skills in the app (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 157. Projects (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 158. Knowledge base takes text files up to 256 KB (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 160. Assistants (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 161. Workflows (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 163. Browser dictation and voice chat (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 164. Therapy session analysis (BUILD, phase 10)

**Recovered: partial.** Missing: the whole entry under the heading. Only this line, from the plan's section 4 (Dependencies), survives:

- 164 needs P9 because P9 comes first: a working local model.

#### 165. Local companion file access (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 166. Python in the browser (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 167. Import ChatGPT or Claude chats (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 168. Saved prompts (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 171. Guest access (BUILD, phase 10)

**Recovered: number and short label only.** The entry text under this heading is lost.

### Phase 10: items with a free half and a half that needs money (4)

#### 62. Beat-the-router credits (SPLIT, phase 10)

**Recovered: full text.**

- **Work:** [the competitor]'s side unproven. Free half: "try another model" in the chat shows both answers with names hidden, the user picks, and the result counts as feedback and on a scoreboard. Paid half: giving credits. Low value; it is marketing.
- **Files:** public/chat.html; src/server.js
- **Size:** M, about 60 lines. Rests on: a second call and a two-column view.
- **Needs:** 61 (stores the choice).
- **Proof (not run yet):** In the browser: ask, compare, pick; the feedback row holds the chosen model.
- **Uses:** a real browser.
- **A pass does not prove:** Only the browsers tried.
- **Paid half (section 8):** Credits given to winners. The gap stays open until that is done.
- → Model: sonnet → Effort: medium → Why: normal feature work with some choices

From the plan's section 8 (Left out because it needs money):

- **62. Beat-the-router credits (paid half).** Costs money: Credits given to winners. Cost: Whatever you decide to give; no fixed price. Recurring. Unlocks: The promotion itself. Source: no provider page.

#### 77. Image generation (SPLIT, phase 10)

**Recovered: full text.**

- **Work:** [the competitor]'s side unproven. Free half: POST /v1/images/generations with a Cloudflare lane (flux-1-schnell, inside the 10,000 free neurons a day) and an image button in the chat; the picture becomes a file. Paid half: better models.
- **Files:** NEW src/images.js; src/server.js; public/chat.html; models.json
- **NEW files (not in the repo today):** src/images.js, test/images.test.js.
- **Size:** M, about 80 lines. Rests on: one route, one provider call, one button.
- **Needs:** 66 (brings the Cloudflare lane); 132 (stores the picture).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/images.test.js`. Must show: test/images.test.js against a fake; after signup one real picture opens.
- **Uses:** a fake provider on this machine; a free account you would have to open.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it. Nothing is proven until you open the account. Flux schnell is a small, fast model; expect weak text in pictures.
- **Paid half (section 8):** Frontier image model. The gap stays open until that is done.
- → Model: sonnet → Effort: medium → Why: normal feature work with some choices

From the plan's section 8 (Left out because it needs money):

- **77. Image generation (paid half).** Costs money: Frontier image model. Cost: xAI from $0.02 an image; OpenAI gpt-image-2.6 priced per 1M image tokens ($8.00 and $30.00 columns). Recurring, per use. Unlocks: Good pictures. Source: [xAI models](https://docs.x.ai/docs/models), [OpenAI pricing](https://developers.openai.com/api/docs/pricing), read 2026-12-24.

#### 159. Google Docs, Sheets and S3 tested only against stand-ins (SPLIT, phase 10)

**Recovered: full text.**

- **Work:** [the competitor] says 50+ integrations; [the product] has five, three of them only against stand-ins. Free half: one real Google Doc and Sheet made by you for this test with the existing service account, and S3 against MinIO on this Mac, a real S3 server. The document you told me not to touch stays untouched.
- **Files:** test/source-gdocs.test.js, source-gsheets.test.js, source-s3.test.js (add a live mode that is skipped without settings)
- **Size:** S, about 45 lines. Rests on: a live switch and setup notes.
- **Needs:** nothing.
- **Proof (not run yet):** Node scripts/ingest.js for each source, then a question whose answer is only in that file; change the file, sync, the old answer is withdrawn.
- **Uses:** a free account you would have to open.
- **A pass does not prove:** Nothing is proven until you open the account. MinIO is not Amazon; permissions and errors differ.
- **Paid half (section 8):** Real Amazon S3. The gap stays open until that is done.
- → Model: sonnet → Effort: medium → Why: normal feature work with some choices

From the plan's section 8 (Left out because it needs money):

- **159. Google Docs, Sheets and S3 tested only against stand-ins (paid half).** Costs money: Real Amazon S3. Cost: price not verified; a card is needed to open the account as far as I know (NOT CHECKED). Recurring, very small. Unlocks: Proof against Amazon itself. Source: no provider page.

#### 162. EU voice transcription (SPLIT, phase 10)

**Recovered: partial.** Missing: the last line of the entry, its recommended model, effort and reason.

- **Work:** Free half: POST /v1/audio/transcriptions with Groq's free whisper-large-v3-turbo (not EU: 10 requests a minute, 100 a day, 2 hours of audio a day) and a local whisper.cpp lane, which is EU only if the machine is. EU-only refuses Groq.
- **Files:** NEW src/audio.js; src/server.js; models.json
- **NEW files (not in the repo today):** src/audio.js, test/audio.test.js.
- **Size:** M, about 80 lines. Rests on: one multipart route and two lanes.
- **Needs:** 107 (decides which lane is allowed); 47 (must let this route take a form).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/audio.test.js`. Must show: test/audio.test.js on a fake; then a 10-second clip made with the Mac's say command is transcribed with the right words on Groq.
- **Uses:** a fake provider on this machine; the free Groq key already in .env.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it. The Groq part proves that provider on that day, not others. Says nothing about accents or noise.
- **Paid half (section 8):** Hosted EU transcription. The gap stays open until that is done.

From the plan's section 8 (Left out because it needs money):

- **162. EU voice transcription (paid half).** Costs money: Hosted EU transcription. Cost: OVHcloud lists whisper at $0 in its model list, but its key needs a payment method on file, so it fails your money rule. Recurring risk. Unlocks: Transcription in the EU without your own machine. Source: [OVHcloud AI Endpoints](https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-getting-started), read 2026-12-24.

## Phase 11. Paid-provider adapters and billing code (16 items, about 850 lines)

Only this heading of the phase section survives. The lines under it are lost, and with them the order of work inside the phase; items are listed here by number.

### Phase 11: free items (2)

#### 210. Commission on savings (BUILD, phase 11)

**Recovered: number and short label only.** The entry text under this heading is lost.

#### 217. Find where fine-tuning pays (BUILD, phase 11)

**Recovered: number and short label only.** The entry text under this heading is lost.

### Phase 11: items with a free half and a half that needs money (14)

#### 67. No OpenAI frontier models (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** OpenAI speaks the format [the product] already sends. Free half: an openai provider entry, plus the differences on reasoning models (max_completion_tokens instead of max_tokens, no temperature; to be confirmed in OpenAI's reference when built). Models: gpt-6.3-astra, gpt-6.2-sol, gpt-6.1-terra, gpt-6-luna.
- **Files:** models.json; src/upstream.js NEW per-provider body adjuster
- **Size:** S, about 45 lines. Rests on: data plus one 15-line adjuster.
- **Needs:** nothing.
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/providers.test.js`. Must show: test/providers.test.js: the body sent to a fake at OpenAI's base path has max_completion_tokens and no max_tokens.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** OpenAI API calls. The gap stays open until that is done.
- → Model: sonnet → Effort: medium → Why: normal feature work with some choices

From the plan's section 8 (Left out because it needs money):

- **67. No OpenAI frontier models (paid half).** Costs money: OpenAI API calls. Cost: gpt-6.2-sol $2 / $10, gpt-6.3-astra $8 / $40, gpt-6-luna $0.10 / $0.50 per 1M tokens in / out, short context. Recurring, per use. Unlocks: OpenAI models through [the product], and proof the adapter works. Source: [OpenAI pricing](https://developers.openai.com/api/docs/pricing), read 2026-12-24.

#### 68. No Anthropic frontier models (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** Free half: an adapter from [the product]'s internal OpenAI format to /v1/messages and back, including tools, images, streaming events and cache fields, and native pass-through when the caller already used Messages. Newer Claude models refuse some old fields; build against Anthropic's current docs.
- **Files:** NEW src/upstream-anthropic.js; src/upstream.js callModel, streamModel (choose by provider format); models.json
- **NEW files (not in the repo today):** src/upstream-anthropic.js, test/upstream-anthropic.test.js.
- **Size:** M, about 170 lines. Rests on: the reverse of anthropic.js (78 lines) plus an event reader.
- **Needs:** 11 (shares the event shapes).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/upstream-anthropic.test.js`. Must show: test/upstream-anthropic.test.js: recorded request and event shapes from the published docs round-trip, including two tool calls and an image.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** Claude API calls. The gap stays open until that is done.
- → Model: opus → Effort: high → Why: a second provider format touches tools, images, streaming and prices

From the plan's section 8 (Left out because it needs money):

- **68. No Anthropic frontier models (paid half).** Costs money: Claude API calls. Cost: Opus 5.6 $4 / $20, Sonnet 5.5 $2 / $10, Haiku 5.5 $0.10 / $0.50 (prompts to 100,000 tokens) per 1M tokens in / out. Recurring, per use. Unlocks: Claude models through [the product], and a real quality baseline for 55, 79-84, 86. Source: [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing), read 2026-12-24.

#### 69. No Google frontier models (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** Google publishes an OpenAI-compatible endpoint, so the free half is a provider entry plus checks of tools, images and usage fields. Google's own free tier includes Gemini 3.8 Flash but not Carbon, Neon or 3.1 Pro, so one small real proof is free after a signup. Google says it may use free-tier content to improve products and people may read it, and that serving users in the EEA, UK or Switzerland requires the paid service. Mark the lane trains_on_data and refuse it for private keys.
- **Files:** models.json; src/upstream.js body adjuster; src/pipeline.js lane filter
- **Size:** S, about 40 lines. Rests on: data plus a filter shared with 108.
- **Needs:** 108 (shares the lane filter).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/providers.test.js`. Must show: test/providers.test.js: a no-training key never reaches the lane. After signup: one real chat and tool call on Gemini 3.8 Flash.
- **Uses:** a fake provider on this machine; a free account you would have to open.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it. Nothing is proven until you open the account. Flash working does not prove Carbon or Neon.
- **Paid half (section 8):** Gemini frontier calls. The gap stays open until that is done.
- → Model: sonnet → Effort: medium → Why: normal feature work with some choices

From the plan's section 8 (Left out because it needs money):

- **69. No Google frontier models (paid half).** Costs money: Gemini frontier calls. Cost: Carbon $4 / $20, Neon $3 / $15 per 1M tokens in / out. Recurring, per use. Unlocks: Google's strongest models, and lawful use for EEA users. Source: [Google Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), read 2026-12-24.

#### 70. Grok 4.7 (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** xAI's own page lists grok-4.7 with 500k context. Free half: a provider entry through the adjuster from 67. xAI says logprobs are ignored on this model.
- **Files:** models.json
- **Size:** S, about 15 lines. Rests on: data only.
- **Needs:** 67 (shares the per-provider adjuster).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/providers.test.js`. Must show: test/providers.test.js: the right base path and model name are sent to the fake.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** xAI API calls. The gap stays open until that is done.
- → Model: haiku → Effort: medium → Why: mechanical, but touches several places

From the plan's section 8 (Left out because it needs money):

- **70. Grok 4.7 (paid half).** Costs money: xAI API calls. Cost: $2 / $6 per 1M tokens in / out. Recurring, per use. Unlocks: Grok 4.7 through [the product]. Source: [xAI models](https://docs.x.ai/docs/models), read 2026-12-24.

#### 72. GPT-6.3 Astra (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** One entry in models.json on the provider from 67, with its long-prompt price step.
- **Files:** models.json; src/ledger.js cost() for a second price above a token threshold
- **Size:** S, about 5 lines. Rests on: data plus a price step, shared with 68 and 73.
- **Needs:** 67 (is the provider).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/cost.test.js`. Must show: test/cost.test.js: a prompt over the threshold is priced at the long rate.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** GPT-6.3 Astra calls. The gap stays open until that is done.
- → Model: haiku → Effort: low → Why: one clear answer, small change, easy to check

From the plan's section 8 (Left out because it needs money):

- **72. GPT-6.3 Astra (paid half).** Costs money: GPT-6.3 Astra calls. Cost: $8 / $40 per 1M tokens in / out short context, $16 / $60 long. Recurring, per use. Unlocks: This model. Source: [OpenAI pricing](https://developers.openai.com/api/docs/pricing), read 2026-12-24.

#### 73. Claude Fable 5.1 (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** One entry on the provider from 68. Fable 5.2 is newer and cheaper ($8 / $40), so add both and prefer 5.2.
- **Files:** models.json
- **Size:** S, about 5 lines. Rests on: data only.
- **Needs:** 68 (is the provider).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/providers.test.js`. Must show: test/providers.test.js: fields this model refuses are not sent.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** Claude Fable 5.1 calls. The gap stays open until that is done.
- → Model: haiku → Effort: low → Why: one clear answer, small change, easy to check

From the plan's section 8 (Left out because it needs money):

- **73. Claude Fable 5.1 (paid half).** Costs money: Claude Fable 5.1 calls. Cost: $10 / $50 per 1M tokens in / out. Recurring, per use. Unlocks: This model. Source: [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing), read 2026-12-24.

#### 75. Far fewer open-weight models than [the competitor] names (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** Free half: every free model on the lanes from 66 with limits, region and price filled in. Paid half: the large ones that Cloudflare gates behind a paid plan (GLM 5.2 and 5.3, Kimi K2.6 and K2.7, DeepSeek V4).
- **Files:** models.json; public/models.html
- **Size:** S, about 50 lines. Rests on: data entry, about 8 lines per model.
- **Needs:** 66 (provides the lanes).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/providers.test.js`. Must show: test/providers.test.js: each entry has price source, date, context, output limit and region. After signup: one real call per model.
- **Uses:** a fake provider on this machine; a free account you would have to open.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it. Nothing is proven until you open the account. A model being listed says nothing about its quality.
- **Paid half (section 8):** Large open-weight models. The gap stays open until that is done.
- → Model: haiku → Effort: medium → Why: mechanical, but touches several places

From the plan's section 8 (Left out because it needs money):

- **75. Far fewer open-weight models than [the competitor] names (paid half).** Costs money: Large open-weight models. Cost: Example: GLM 5.3 $1.40 / $4.40, DeepSeek V4.1 Flash $0.30 / $1.20 per 1M tokens in / out on Mistral's platform. Recurring, per use. Unlocks: The bigger open models [the competitor] names. Source: [Mistral pricing](https://mistral.ai/pricing/api/), read 2026-12-24.

#### 85. Tailored-models savings claim (SPLIT, phase 11)

**Recovered: full text.**

- **Work:** [the competitor]'s figures are its own paper. No claim is possible before a tuned model exists (218). Free half: the eval run on the small tuned model against its untuned version.
- **Files:** NEW scripts/eval.mjs
- **NEW files (not in the repo today):** scripts/eval.mjs.
- **Size:** S, about 30 lines. Rests on: one more model in an existing run.
- **Needs:** 218 (produces the model); 55 (is the runner).
- **Proof (not run yet):** Node scripts/eval.mjs --models base,tuned prints both pass rates with ranges.
- **Uses:** this machine only.
- **A pass does not prove:** Only this Mac. A 4B model on a laptop says little about a hosted large one.
- **Paid half (section 8):** Tuning and hosting a larger model. The gap stays open until that is done.
- → Model: sonnet → Effort: medium → Why: normal feature work with some choices

From the plan's section 8 (Left out because it needs money):

- **85. Tailored-models savings claim (paid half).** Costs money: Tuning and hosting a larger model. Cost: Together: from $0.34 per 1M training tokens for Qwen3.5 9B, $4.00 minimum a job; hosting price not verified. One-off to tune, recurring to host. Unlocks: A real test of the claim. Source: [Together pricing](https://www.together.ai/pricing), read 2026-12-24.

#### 205. Plans with an allowance (SPLIT, phase 11)

**Recovered: partial.** Missing: the last line of the entry, its recommended model, effort and reason.

- **Work:** Free half: plans table (name, monthly fee, included spend, limits) and an account per organisation that counts used against included, in whole micro-dollars, on top of the ledger. Paid half: taking real money.
- **Files:** NEW src/billing.js; src/db.js; public/orgs.html
- **NEW files (not in the repo today):** src/billing.js, test/billing.test.js.
- **Size:** M, about 90 lines. Rests on: two tables, one monthly calculation.
- **Needs:** 204 (a correct workspace total).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/billing.test.js`. Must show: test/billing.test.js: month change, plan change mid-month, use of exactly the allowance.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** Taking card payments. The gap stays open until that is done.

From the plan's section 8 (Left out because it needs money):

- **205. Plans with an allowance (paid half).** Costs money: Taking card payments. Cost: Stripe (India page as served to me): 2% domestic cards, 3% foreign cards, 0.7% of subscription volume. Recurring, per payment. Unlocks: Charging anyone at all. Source: [Stripe pricing](https://stripe.com/pricing), read 2026-12-24.

#### 206. Overage past the allowance (SPLIT, phase 11)

**Recovered: partial.** Missing: the last line of the entry, its recommended model, effort and reason.

- **Work:** Free half: per organisation, stop at the allowance or go on up to a set limit, with warnings at 80% and 100%.
- **Files:** NEW src/billing.js; src/server.js admit
- **NEW files (not in the repo today):** src/billing.js, test/billing.test.js.
- **Size:** S, about 40 lines. Rests on: one rule and two warnings.
- **Needs:** 205 (knows the allowance).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/billing.test.js`. Must show: test/billing.test.js: stop mode refuses before the call; overage mode stops at its limit.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** Charging the overage. The gap stays open until that is done.

From the plan's section 8 (Left out because it needs money):

- **206. Overage past the allowance (paid half).** Costs money: Charging the overage. Cost: Stripe usage billing: 0.7% of volume as above; Metronome $0.04 per 1,000 events plus 0.8% on the page I read. Recurring. Unlocks: Collecting it. Source: [Stripe pricing](https://stripe.com/pricing), read 2026-12-24.

#### 207. Prepaid credit (SPLIT, phase 11)

**Recovered: partial.** Missing: the last line of the entry, its recommended model, effort and reason.

- **Work:** Free half: an append-only credit list; balance is its sum; a call holds before it runs, like reserve() in src/ledger.js:45-61. Admin can add credit by hand.
- **Files:** NEW src/billing.js; src/ledger.js reserve
- **NEW files (not in the repo today):** src/billing.js, test/billing.test.js.
- **Size:** S, about 50 lines. Rests on: one table and one more hold scope.
- **Needs:** 205 (owns the account); 195 (the hold must cover every key).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/billing.test.js`. Must show: test/billing.test.js: 20 parallel calls never take the balance below zero; every cent is explained by a row.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** Selling credit by card. The gap stays open until that is done.

From the plan's section 8 (Left out because it needs money):

- **207. Prepaid credit (paid half).** Costs money: Selling credit by card. Cost: Stripe: 2% domestic, 3% foreign (India page). Recurring, per payment. Unlocks: People can top up themselves. Source: [Stripe pricing](https://stripe.com/pricing), read 2026-12-24.

#### 208. Automatic top-up (SPLIT, phase 11)

**Recovered: partial.** Missing: the last line of the entry, its recommended model, effort and reason.

- **Work:** Free half: rule "below X add Y, at most Z a month", with one attempt at a time and a stand-in payment service that can fail.
- **Files:** NEW src/billing.js
- **NEW files (not in the repo today):** src/billing.js, test/billing.test.js.
- **Size:** S, about 40 lines. Rests on: one rule and one state machine.
- **Needs:** 207 (owns the balance).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/billing.test.js`. Must show: test/billing.test.js: 50 calls crossing the line at once cause one top-up; a refused card stops after 3 tries.
- **Uses:** a fake provider on this machine.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it.
- **Paid half (section 8):** Charging saved cards. The gap stays open until that is done.

From the plan's section 8 (Left out because it needs money):

- **208. Automatic top-up (paid half).** Costs money: Charging saved cards. Cost: Stripe: 2% domestic, 3% foreign (India page). Recurring, per payment. Unlocks: Real automatic top-up. Source: [Stripe pricing](https://stripe.com/pricing), read 2026-12-24.

#### 209. Monthly statements and VAT invoices (SPLIT, phase 11)

**Recovered: partial.** Missing: the last line of the entry, its recommended model, effort and reason.

- **Work:** Free half: a numbered monthly statement as PDF with lines per model and person, and invoice fields (tax number, rate, reverse charge) filled from settings. Whether you may charge VAT, and how, is a tax question first.
- **Files:** NEW src/billing.js; NEW src/tools/pdf.js
- **NEW files (not in the repo today):** src/billing.js, src/tools/pdf.js, test/billing.test.js.
- **Size:** M, about 90 lines. Rests on: one layout and one number sequence.
- **Needs:** 205 (the amounts); 123 (makes the PDF).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/billing.test.js`. Must show: test/billing.test.js: the total equals the ledger to the cent, numbers have no gaps, a sent invoice cannot change.
- **Uses:** this machine only.
- **A pass does not prove:** Only this Mac.
- **Paid half (section 8):** Sending and collecting invoices; tax advice. The gap stays open until that is done.

From the plan's section 8 (Left out because it needs money):

- **209. Monthly statements and VAT invoices (paid half).** Costs money: Sending and collecting invoices; tax advice. Cost: Stripe 0.4% per paid invoice; tax adviser: price not verified. Recurring. Unlocks: Invoices customers can pay and book. Source: [Stripe pricing](https://stripe.com/pricing), read 2026-12-24.

#### 218. Company-only fine-tuned models (SPLIT, phase 11)

**Recovered: partial.** Missing: the last line of the entry, its recommended model, effort and reason.

- **Work:** Free half: export of approved examples as JSONL, with explicit consent per source, and a guide for LoRA tuning of a model up to about 4B on this Mac with MLX (free, open source). 16 GB of memory makes this slow and tight; NOT CHECKED. Serve it through the Ollama lane, visible to one team only.
- **Files:** NEW scripts/tune-export.mjs; models.json team-only entries; src/upstream.js available()
- **NEW files (not in the repo today):** scripts/tune-export.mjs.
- **Size:** M, about 90 lines. Rests on: exporter, one filter, a guide.
- **Needs:** 217 (says what to tune); P9 (a working local lane).
- **Proof (not run yet):** `node --disable-warning=ExperimentalWarning --test test/isolation.test.js`. Must show: test/isolation.test.js: another team neither sees nor reaches the model. Then one small local tuning run whose eval is reported either way.
- **Uses:** a fake provider on this machine; this machine only.
- **A pass does not prove:** The fake part proves [the product]'s own logic, not that a real provider or agent accepts it. Only this Mac.
- **Paid half (section 8):** Hosted tuning and serving. The gap stays open until that is done.

From the plan's section 8 (Left out because it needs money):

- **218. Company-only fine-tuned models (paid half).** Costs money: Hosted tuning and serving. Cost: Together: Qwen3.5 9B $0.34, Qwen3.8 27B $1.05 per 1M training tokens, $4.00 minimum a job; serving price not verified. One-off per job, recurring to serve. Unlocks: Tuned models large enough to matter. Source: [Together pricing](https://www.together.ai/pricing), read 2026-12-24.

## Section 6. Free test setup (recovered: full text)

**Existing tests, as run today (RAN).** The 42 test files split into four parts at the same time, each with `node --disable-warning=ExperimentalWarning --test <files>`: 67, 46, 70 and 63 tests, 246 in all, 246 passed, 0 failed. One file: `node --disable-warning=ExperimentalWarning --test test/errors.test.js`. All in one go: `npm test`.

**Run [the product] locally, away from your real records.**

```bash
KIF_DB=/tmp/[the product]-test.db KIF_ADMIN_KEY=local-test-admin KIF_KEYLESS=0 PORT=8899 node --disable-warning=ExperimentalWarning --env-file=.env src/server.js
```

```bash
KIF_DB=/tmp/[the product]-test.db node --disable-warning=ExperimentalWarning scripts/keys.js create test
```

**The Claude Code run that worked today.** Use an empty folder, and a scratch home so your own settings stay untouched.

```bash
HOME=<scratch>/home CLAUDE_CONFIG_DIR=<scratch>/home ANTHROPIC_BASE_URL=http://127.0.0.1:8899 ANTHROPIC_AUTH_TOKEN=<[the product] key> ANTHROPIC_MODEL=[the product]/auto ANTHROPIC_DEFAULT_HAIKU_MODEL=[the product]/gpt-oss-20b CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 CLAUDE_CODE_MAX_OUTPUT_TOKENS=1500 claude -p "<task>" --tools "Bash,Read,Edit" --allowedTools "Bash(node test.mjs)" "Edit" "Read" --permission-mode acceptEdits
```

**Settings by name.** In use now: `GROQ_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `KIF_DB`, `KIF_ADMIN_KEY`, `KIF_KEYLESS`, `KIF_EMBED_URL`, `KIF_JUDGE_RATE`, `KIF_RPM`, `KIF_MIN_TIER`, `KIF_OFFLINE`, `OLLAMA_URL`, `KIF_UPSTREAM_TIMEOUT_MS`, `KIF_BACKOFF_MS`, `FAKE_UPSTREAM_URL`, `OPENROUTER_API_KEY` (not set in your `.env`). New in this plan: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `TAVILY_API_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `GEMINI_API_KEY`, `KIF_EU_ONLY`, `KIF_CONCURRENCY`, `KIF_MAX_BODY_MB`, `KIF_UNKNOWN_MODEL`, `KIF_LINK_SECRET`, `KIF_SECRET_KEY`.

**Free limits, from the providers' own pages, read 2026-12-24.**

| Lane | Free limits | Signup, card, end date | Your data |
|---|---|---|---|
| [Groq](https://console.groq.com/docs/rate-limits) | gpt-oss-20b, gpt-oss-120b, qwen3.8-27b: 10 requests a minute, 100 a day, 8,000 tokens a minute, 200,000 a day, each. Whisper: 10 a minute, 100 a day, 2 hours of audio a day | You have it. No end date stated | [Not kept by default, up to 30 days for abuse checks, can be switched off; stored in the US](https://console.groq.com/docs/your-data). Answered from "bom" (RAN) |
| [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) | 10,000 neurons a day (its own unit), then calls fail instead of billing. [300 requests a minute](https://developers.cloudflare.com/workers-ai/platform/limits/). Several big models need the paid plan | Signup needed; its [plans page](https://www.cloudflare.com/plans/) says "no credit card required" (read, not tried). NOT RUN | [Not used for training](https://developers.cloudflare.com/workers-ai/platform/data-usage/) |
| [OpenRouter free models](https://openrouter.ai/docs/api_reference/limits) | 20 requests a minute, 50 a day; 1,000 a day once $10 of credit has ever been bought | Signup needed; whether it asks for a card NOT CHECKED. Never add a paid model as fallback, that bills | Depends on the host behind each model; some may train on it. A separate switch exists |
| [Google AI Studio](https://ai.google.dev/gemini-api/docs/pricing) | Gemini 3.8 Flash and smaller; the numbers per model are shown only after sign-in | Signup needed | [Used to improve products, people may read it; not allowed for serving users in the EEA, UK or Switzerland](https://ai.google.dev/gemini-api/terms) |
| [OVHcloud without a key](https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-getting-started) | Page says 2 a minute per model; RAN today: 1 call, then 429 with 7.8 days to wait | No signup. A key needs a payment method, so it fails your rule | "We do not store user data" |
| [Tavily search](https://docs.tavily.com/documentation/api-credits) | 1,000 credits a month | Signup needed, no card | NOT CHECKED |
| [Turso database](https://turso.tech/pricing) | 5 GB, 500 million rows read and 10 million written a month | Signup needed, no card | Region is chosen at creation (NOT CHECKED) |

**Looked at and rejected under your rule:** GitHub Models (closed 2026-07-30), Mistral free mode (no API use), Cerebras (needs a payment method), Hugging Face (needs bought credits), SambaNova (its [limits page](https://docs.sambanova.ai/) describes a free tier without a payment method, but its plans page tells free users to add one and buy credits; contradictory, so not counted), Scaleway (hosted in Paris, 1,000,000 free tokens, then bills), Fly.io (monthly allowance needs a card). A free frontier model: none found.

**Staying under the limits.**
- Everything about [the product]'s own logic runs against the fake in `test/helpers.js`. Real calls are for the last step of an entry only.
- Set `KIF_JUDGE_RATE=0` in real runs, otherwise extra calls are used up.
- 8,000 tokens a minute is about two trimmed Claude Code turns. One small agent task used about 51,000 tokens (RAN), so plan on three a day on gpt-oss-120b.
- The eval runner reads the remaining-limit headers, waits, saves each answer and continues the next day.
- Never run the agent check and the eval on the same model on the same day.

**Local models on this Mac (RAN: hardware and file sizes; NOT CHECKED: whether one is any use).** Qwen3.5 4B is 2.74 GB, Qwen3.5 9B 5.68 GB, Gemma 4 E4B 4.98 GB; gpt-oss-20b at 11.62 GB leaves too little memory and disk. No model program is installed. A 9B model may answer chats; I expect it to fail many agent tasks. For local agent work your computer would need 32 GB of memory or more and about 40 GB of free disk; that figure is my judgement, not a measurement.

**What I ran for this plan (all today, scratch folders, repo unchanged).**

| What | Result |
|---|---|
| 246 existing tests in four parallel parts | 246 passed |
| Claude Code, default tools, [the product], fake model | File written, 2 turns; request 51,066 bytes, 12 tools |
| That same request sent to free Groq | 413, 11,150 tokens against a limit of 8,000 |
| Claude Code, three tools, own system prompt, [the product], free Groq | Planted bug fixed, `PASS`, 11 turns, 128 s, 11 answers and 14 refusals |
| The same with a short system prompt | `PASS`, 6 turns, 62 s, 3 refusals |
| Claude Code as MCP client | `[the product]-http ... Connected`; tool call not tried |
| Image to qwen3.8-27b on free Groq | "Blue." for a blue square |
| Forced tool choice on Groq, five cases | Four worked; "Say hello." gave tool_use_failed |
| max_tokens 200,000 and n=2 on Groq | 400 with a clear message that [the product] hides |
| OVHcloud without a key: 16,000-token prompt with a tool, and an image | Worked once per model, then 429 |


## Section 7. Not closable by building (recovered: full text)

These are not a matter of money alone. Items that need money are in section 8.

- **110. All requests under EU law.** Where a request is computed can be routed (107). Which law applies depends on your company's seat, the providers' companies and their contracts. RAN today: Anthropic's own docs offer only "global" and "us" as inference regions, and Groq stores its data in the US. Free now: do not claim it. Run [the product] with a local model on a machine in the EU for the only setup where no foreign provider is involved.
- **113. No-training commitment.** A promise to customers is a contract term, and it is only as true as each provider's terms. Free now: list per lane what its own terms say (Groq: not retained by default, up to 30 days for abuse checks, a zero-retention switch exists. Cloudflare: not used for training. Gemini free tier: may be used for improvement). Item 112 generates that table; a lawyer should read any promise you make from it.
- **114. Data processing agreement.** A legal contract between you, your customers and each provider. Free now: the European Commission publishes standard clauses you can start from (NOT CHECKED today); collect the providers' own agreements. Someone qualified must review it before you sign.
- **212. Use your existing model subscription.** [the competitor]'s side unproven. Whether a Claude or ChatGPT subscription may be used through a third-party gateway is for those companies' terms to say, not for code. I have not checked those terms. Free now: keep the subscription beside [the product]. public/setup.html:53 already says a gateway saves nothing on a flat fee. Items 176 and 178 let you switch an agent to [the product] and back.
- **213. Free trial offer.** [the competitor]'s side unproven. A business offer; there is no paid plan to try yet. Free now: a key with an expiry date and a dollar cap already works as a trial (scripts/keys.js create --expires --cap). The model calls in it still cost whoever holds the provider account.
- **220. Cloud and vendor programmes.** [the competitor]'s side unproven. Membership in vendor programmes is a business application, not a feature. Free now: some start-up programmes cost nothing to apply to (terms NOT CHECKED); most want a company and a website. It adds no function to [the product].
- **71. Composer 2.5** and **74. Gemini 3.8 Pro.** Listed as NO WORK: no public API and no such model were found on the pages read, so neither code nor money closes them today.
- **Partly in this group although their code is planned:** 112 (a lawyer has not read the notice), 162 and 164 (consent and professional secrecy), 170 (you must register the apps), 209 (tax rules), 107 and 111 (a region label is the provider's word).
