# 0007: Modular monolith

**Status:** accepted · **Door:** two-way

**Context:** One owner, about 5 requests a day, one free VM. Microservices or a message broker would add operations work and gain nothing.

**Decision:** One Node process with modules (api, store, worker, runner, notifier, canary) behind interfaces. The queue lives in SQLite; there is no broker.

**Consequences:** One thing to deploy and debug. A worker crash restarts the whole process (systemd), which is fine at this scale. The worker could be split out later if needed.
