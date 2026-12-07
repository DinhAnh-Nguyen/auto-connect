# 0013: A chat request should finish in about 90 seconds

**Status:** accepted · **Door:** two-way

**Context:** A chat request took 4–6 minutes from message to reply. Steps ran one after another: web Resolve, a 20–90 s wait, the LinkedIn search, another 20–90 s wait, then Act, and every `claude -p` call used the account's default model. The owner wants a reply that says the request was sent within about 90 s.

**Decision:**
- Web Resolve and the LinkedIn people search (ADR-0012) run at the same time on every request, still limited by `SEARCH_CAP`. Both answers are merged and scored with the same rubric and threshold. If web Resolve fails but the search found someone, the job goes on with the search result.
- The random wait before each browser step (search and Act) is now 5–15 s instead of 20–90 s. It is still random, and it still runs before every browser step.
- Every `claude -p` step runs with `--model sonnet`. Set `CLAUDE_MODEL` to change it.

The other rails stay as they are: the daily connect cap, the daily search cap, and stop-and-pause on any checkpoint or captcha.

**Consequences:** Each request now makes one LinkedIn search page view, even when web search alone would have been enough. Pacing looks less human. To undo this, set the wait range back in `humanDelay`, or set `SEARCH_CAP=0` to stop the LinkedIn search.
