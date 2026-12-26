# Graded tasks

Written by `node scripts/eval.mjs --report --write` from the stored answers in `eval/results`. Do not edit it by hand.

<!-- bench:passed -->

| Model | Right | Pass rate | 95% range | Cost per right answer |
|---|--:|--:|--:|--:|
| Auto | 150 of 150 | 100.0% | 97.5% to 100.0% | $0.000570 |
| nemotron-3.5-lightning-30b-a3b | 141 of 143 | 98.6% | 95.0% to 99.6% | $0.000162 |
| gpt-oss-120b | 147 of 150 | 98.0% | 94.3% to 99.3% | $0.000881 |
<!-- /bench:passed -->

<!-- bench:graded -->

- 150 tasks in 6 groups of 25: maths, legal reading, code with tests, extraction, support and long documents. A program checks every answer; no model judges another.
- Last answer stored on 2026-12-26. Costs are the measured tokens at published list prices. The free lanes billed nothing.
- No top model was run on these tasks, so nothing here says how one would do.
- Auto's order of models was chosen from other models' answers to these same tasks, so its result is somewhat flattering.
- Not finished, so not in the first table: gemini-3.5-flash-lite (125 of 150 graded), gpt-oss-20b (125 of 150 graded), qwen3.8-27b (72 of 150 graded).

**Same quality** is written only when the lower end of the 95% range of the difference stays above minus 5 points on the same tasks. Otherwise it is **not shown**, which does not mean worse.

Which server answered: Auto: api.groq.com 101, integrate.api.nvidia.com 49; gemini-3.5-flash-lite: generativelanguage.googleapis.com 125; gpt-oss-120b: api.cloudflare.com 91, api.groq.com 59; gpt-oss-20b: api.cloudflare.com 98, api.groq.com 27; nemotron-3.5-lightning-30b-a3b: integrate.api.nvidia.com 143; qwen3.8-27b: api.groq.com 72. The same model can answer a little differently on another host.

Auto ran on every free lane it may use. 48 of its 150 answers came after a lane it wanted first was at its limit or silent, so another lane or model answered. 63 were asked with one or more lanes switched off (groq, cloudflare, gemini), so Auto chose among the lanes that were left.

Each model against gpt-oss-120b, the largest model Auto uses on the free lanes, on the tasks both have answered:

| Model | Tasks | Right | gpt-oss-120b | Difference in points | 95% range | Pairs on different hosts | Verdict |
|---|--:|--:|--:|--:|--:|--:|---|
| Auto | 150 | 150 | 147 | +2.0 | -0.8 to +5.7 | 107 | same quality |
| nemotron-3.5-lightning-30b-a3b | 143 | 141 | 141 | +0.0 | -3.7 to +3.7 | 143 | same quality |

Every group, with what was not graded:

| Group | Model | Arm | Tasks | Graded | Passed | Failed | Skipped | Pass rate (95% range) | Not graded | Tokens in / out | List price | Per passed task |
|---|---|---|--:|--:|--:|--:|--:|---|--:|--:|--:|--:|
| **all 150** | auto | full | 150 | 150 | 150 | 0 | 0 | 100.0% (97.5% to 100.0%) | 0.0% | 314571 / 53833 | $0.08556 | $0.000570 |
| code | auto | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 2089 / 19635 | $0.00360 | $0.000144 |
| documents | auto | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 281669 / 3292 | $0.00633 | $0.000253 |
| extraction | auto | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 9050 / 9447 | $0.00969 | $0.000388 |
| legal | auto | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 7756 / 5544 | $0.02667 | $0.001067 |
| maths | auto | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 2252 / 13338 | $0.03077 | $0.001231 |
| support | auto | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 11755 / 2577 | $0.00848 | $0.000339 |
| **all 150** | gemini-3.5-flash-lite | full | 150 | 125 | 120 | 0 | 25 | 96.0% (91.0% to 98.3%) | 16.7% | 29011 / 24144 | $0.06906 | $0.000576 |
| code | gemini-3.5-flash-lite | full | 25 | 25 | 23 | 0 | 0 | 92.0% (75.0% to 97.8%) | 0.0% | 1545 / 5771 | $0.01489 | $0.000647 |
| extraction | gemini-3.5-flash-lite | full | 25 | 25 | 23 | 0 | 0 | 92.0% (75.0% to 97.8%) | 0.0% | 8168 / 4536 | $0.01379 | $0.000600 |
| legal | gemini-3.5-flash-lite | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 7496 / 3454 | $0.01088 | $0.000435 |
| maths | gemini-3.5-flash-lite | full | 25 | 25 | 24 | 0 | 0 | 96.0% (80.5% to 99.3%) | 0.0% | 1099 / 9522 | $0.02413 | $0.001006 |
| support | gemini-3.5-flash-lite | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 10703 / 861 | $0.00536 | $0.000215 |
| **all 150** | gpt-oss-120b | full | 150 | 150 | 147 | 0 | 0 | 98.0% (94.3% to 99.3%) | 0.0% | 292274 / 46626 | $0.12955 | $0.000881 |
| code | gpt-oss-120b | full | 25 | 25 | 24 | 0 | 0 | 96.0% (80.5% to 99.3%) | 0.0% | 3242 / 12859 | $0.01020 | $0.000425 |
| documents | gpt-oss-120b | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 257063 / 3785 | $0.08752 | $0.003501 |
| extraction | gpt-oss-120b | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 8546 / 8876 | $0.00912 | $0.000365 |
| legal | gpt-oss-120b | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 8661 / 5354 | $0.00666 | $0.000266 |
| maths | gpt-oss-120b | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 2694 / 12345 | $0.00965 | $0.000386 |
| support | gpt-oss-120b | full | 25 | 25 | 23 | 0 | 0 | 92.0% (75.0% to 97.8%) | 0.0% | 12068 / 3407 | $0.00640 | $0.000278 |
| **all 150** | gpt-oss-20b | full | 150 | 125 | 115 | 0 | 25 | 92.0% (85.9% to 95.6%) | 16.7% | 35104 / 72545 | $0.03208 | $0.000279 |
| code | gpt-oss-20b | full | 25 | 25 | 21 | 0 | 0 | 84.0% (65.3% to 93.6%) | 0.0% | 3238 / 23150 | $0.00888 | $0.000423 |
| extraction | gpt-oss-20b | full | 25 | 25 | 24 | 0 | 0 | 96.0% (80.5% to 99.3%) | 0.0% | 8658 / 11476 | $0.00560 | $0.000233 |
| legal | gpt-oss-20b | full | 25 | 25 | 24 | 0 | 0 | 96.0% (80.5% to 99.3%) | 0.0% | 8661 / 7835 | $0.00429 | $0.000179 |
| maths | gpt-oss-20b | full | 25 | 25 | 22 | 0 | 0 | 88.0% (70.0% to 95.8%) | 0.0% | 2654 / 18601 | $0.00715 | $0.000325 |
| support | gpt-oss-20b | full | 25 | 25 | 24 | 0 | 0 | 96.0% (80.5% to 99.3%) | 0.0% | 11893 / 11483 | $0.00616 | $0.000256 |
| **all 150** | nemotron-3.5-lightning-30b-a3b | full | 150 | 143 | 141 | 0 | 7 | 98.6% (95.0% to 99.6%) | 4.7% | 328445 / 145690 | $0.02278 | $0.000162 |
| code | nemotron-3.5-lightning-30b-a3b | full | 25 | 20 | 19 | 0 | 5 | 95.0% (76.4% to 99.1%) | 20.0% | 1458 / 26623 | $0.00270 | $0.000142 |
| documents | nemotron-3.5-lightning-30b-a3b | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 298209 / 8199 | $0.00828 | $0.000331 |
| extraction | nemotron-3.5-lightning-30b-a3b | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 8410 / 40546 | $0.00426 | $0.000171 |
| legal | nemotron-3.5-lightning-30b-a3b | full | 25 | 24 | 23 | 0 | 1 | 95.8% (79.8% to 99.3%) | 4.0% | 7612 / 26087 | $0.00280 | $0.000122 |
| maths | nemotron-3.5-lightning-30b-a3b | full | 25 | 24 | 24 | 0 | 1 | 100.0% (86.2% to 100.0%) | 4.0% | 1420 / 30088 | $0.00304 | $0.000127 |
| support | nemotron-3.5-lightning-30b-a3b | full | 25 | 25 | 25 | 0 | 0 | 100.0% (86.7% to 100.0%) | 0.0% | 11336 / 14147 | $0.00170 | $0.000068 |
| **all 150** | qwen3.8-27b | full | 150 | 72 | 71 | 0 | 78 | 98.6% (92.5% to 99.8%) | 52.0% | 17058 / 15719 | $0.07652 | $0.001078 |
| code | qwen3.8-27b | full | 25 | 20 | 20 | 0 | 5 | 100.0% (83.9% to 100.0%) | 20.0% | 1427 / 4690 | $0.01990 | $0.000995 |
| extraction | qwen3.8-27b | full | 25 | 16 | 16 | 0 | 9 | 100.0% (80.6% to 100.0%) | 36.0% | 5181 / 2777 | $0.01525 | $0.000953 |
| legal | qwen3.8-27b | full | 25 | 13 | 13 | 0 | 12 | 100.0% (77.2% to 100.0%) | 48.0% | 3957 / 2439 | $0.01292 | $0.000994 |
| maths | qwen3.8-27b | full | 25 | 10 | 9 | 0 | 15 | 90.0% (59.6% to 98.2%) | 60.0% | 595 / 5248 | $0.02147 | $0.002385 |
| support | qwen3.8-27b | full | 25 | 13 | 13 | 0 | 12 | 100.0% (77.2% to 100.0%) | 48.0% | 5898 / 565 | $0.00698 | $0.000537 |
<!-- /bench:graded -->

<!-- bench:selected -->

The same model with the whole text and with only the passages that fit the question. Off unless asked for.

| Kind of work | Model | Tasks | Tokens in, less | Price, less | Right, selected | Right, whole text | 95% range of the difference | Verdict |
|---|---|--:|--:|--:|--:|--:|--:|---|
| questions about a public document set | nemotron-3.5-lightning-30b-a3b | 24 | 54.4% | 39.5% | 24 | 24 | -13.8 to +13.8 | not shown |
| questions on long public reports | nemotron-3.5-lightning-30b-a3b | 24 | 64.9% | 48.2% | 20 | 24 | -35.9 to +0.4 | not shown |
<!-- /bench:selected -->

<!-- bench:other -->

- Asked twice: of 40 short backend tasks sent again to nemotron-3.5-lightning-30b-a3b in the same words, 40 second answers came from the cache. Both rounds cost $0.001923 instead of $0.003846.
- Repairs: real Claude Code on nemotron-3.5-lightning-30b-a3b solved 7 of 10 small bugs that have a test, for $0.011810 per solved one and 254958 tokens in per bug.
- Long chats: a fact from the start asked back at the end, 14 chats on gemini-3.5-flash-lite. With a summary of the old messages 12 were right, with the whole chat 14; 76.7% fewer tokens in. For this one question it cost $0.04568 against $0.03032, because writing the summary is in the price; the next questions use it again. Both sides on the same host for every pair (generativelanguage.googleapis.com 14). Left out: 1 more that went out as the whole chat, with nothing saved (no summary: gemini returned 429).
- Long chats: a fact from the start asked back at the end, 9 chats on gpt-oss-20b. With a summary of the old messages 8 were right, with the whole chat 9; 65.7% fewer tokens in. For this one question it cost $0.01414 against $0.01037, because writing the summary is in the price; the next questions use it again. Both sides on the same host for every pair (api.groq.com 9). Left out: 6 more that went out as the whole chat, with nothing saved (summary refused: it has a number, code or name that is not in the chat).
- Three separate questions in one message, one normal call on gemini-3.5-flash-lite: all three right in 4 of 10, $0.006819 per message with all three right.
- Three separate questions in one message, one normal call on nemotron-3.5-lightning-30b-a3b: all three right in 8 of 10, $0.000359 per message with all three right.
<!-- /bench:other -->
