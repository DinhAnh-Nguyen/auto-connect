# 0010: Best-effort availability, fast recovery, canary and SLIs

**Status:** accepted · **Door:** two-way

**Context:** A personal tool doesn't need an uptime SLO, but silent failures (process down, LinkedIn logged out) waste requests and can trigger checkpoints.

**Decision:**
- No uptime SLO. systemd `Restart=always`, `/healthz`, a healthchecks.io ping that alerts through the Telegram channel (ADR-0011).
- Daily canary: plain Playwright opens the LinkedIn feed and checks that it's logged in. No Claude, no clicks. On failure, pause the queue and push.
- SLIs stored per job in SQLite. A weekly Telegram summary reports p95 latency (target ≤ 5 min), confirmation rate, errors and cap use.

**Consequences:** Problems surface before a real request fails. The canary adds one LinkedIn page view a day, which is very low risk.
