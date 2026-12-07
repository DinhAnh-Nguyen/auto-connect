# 0003: Async jobs with push results

**Status:** accepted · **Door:** two-way

**Context:** iOS Shortcuts time out after about 60 s. Resolve plus the 20–90 s safety delay plus browser actions often take longer.

**Decision:** `POST /connect` enqueues a job and replies `202 { jobId }` right away. The result goes to the phone as a push. `GET /jobs/:id` exists for debugging.

**Consequences:** The safety delay stays intact and the Shortcut stays simple. We now need a job store and a push channel. Switching to polling later is cheap.
