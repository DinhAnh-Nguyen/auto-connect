# 0009: Nightly encrypted SQLite backup

**Status:** accepted · **Door:** two-way

**Context:** The met log is the only state that's hard to rebuild. Oracle can reclaim free VMs.

**Decision:** A nightly cron job runs `VACUUM INTO` a snapshot, encrypts it with `age` (public key in `.env`, private key kept off the VM), and uploads it to Oracle Object Storage (free tier). It keeps 14 copies. `reset.sh --restore` pulls the latest.

**Consequences:** Losing the VM costs at most a day of log entries. The private key must be stored safely by the owner.
