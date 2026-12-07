# 0012: LinkedIn people search as a capped fallback for Resolve

**Status:** accepted · **Door:** two-way

**Context:** Resolve used web search only, so the bot never opened LinkedIn except to click Connect. In the first live test it found no match for a student whom the owner found in seconds with LinkedIn's own search. Search engines index few student profiles, so web search alone misses the people this tool is most often for: people met at school events and hackathons.

**Decision:** Web search stays the first step, because it costs the account nothing. Only when it gives no confident match, the worker runs one read-only LinkedIn people search in the logged-in Playwright browser: one results page for the name plus the company or school, top results only, no profile visits, no paging and no action buttons. Its candidates are merged with the web ones and scored with the same rubric and threshold. Safety rails:
- a separate daily search cap, `SEARCH_CAP` (default 15; 0 turns the fallback off);
- the same random 20–90 s delay before the search;
- a login wall, captcha or security check stops the search, marks the job `checkpoint` and pauses the queue, as Act does.

A failed or unreadable search falls back to the web-search result. A pasted `linkedin.com/in/` link in a chat message skips Resolve entirely.

**Consequences:** Hard-to-find people are now found, at the cost of up to `SEARCH_CAP` extra automated page views a day on the owner's account. That is about the same as searching by hand. Set `SEARCH_CAP=0` to go back to web search only.
