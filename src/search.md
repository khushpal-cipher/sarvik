# Web search: which provider, and what comes next

- **Now:** Tavily, on its free plan (1,000 searches a month, no card, pay-as-you-go left off). When they run out, searches stop until the first of the next month.
- **Planned paid switch:** Brave. The owner's reason, in his words, is that it is the same index Anthropic uses. That is his reason. Nobody here has verified it.
- **How to switch:** change the settings, not the code. Set `KIF_SEARCH=brave` and `KIF_SEARCH_KEY` to the Brave key, then restart. The base URL follows from the name; `KIF_SEARCH_URL` replaces it if needed. Set `KIF_SEARCH_USD` to the price of one search, so the ledger and the monthly limits count it. The Brave part is written from its documentation and tested against a stand-in only: run one real search after the switch.
- **Keep it that way:** only `PROVIDERS` in `search.js` may know what a provider's request or answer looks like. The code that calls it sees title, url, text and date.
- **Before paying for search:** once the owner is on a paid model plan, check whether that plan already includes web search. If it does, drop this separate search instead of paying twice.
