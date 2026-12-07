# 0005: SQLite for the met log and a serial job queue

**Status:** accepted · **Door:** one-way-ish (data format; migrations are cheap, but a stored log outlives the code)

**Context:** We need a met log, a daily cap counter, job state, dedupe and a paused flag. A single Chrome profile can't be driven by two processes at once.

**Decision:** Use one SQLite file through built-in `node:sqlite` (Node 22+, no dependencies). A single worker runs jobs one at a time, in order.

**Consequences:** No profile lock conflicts, and the pacing looks human. Jobs that arrive while another is running simply wait. The DB file is personal data: it stays out of git, and `reset.sh` handles it.
