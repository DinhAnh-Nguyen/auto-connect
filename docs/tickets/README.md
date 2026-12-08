# Tickets

Work one at a time, in order. Each ticket is small (well under 150k tokens), ends with `npm run check` green, and finishes with a short retro.

### T1: Scaffold
TS strict, Node 22+, ESM, eslint, vitest, GitHub Actions CI.
- [ ] `npm run check` runs typecheck + lint + test and passes on a trivial test
- [ ] `tsconfig` has `strict: true`; eslint forbids `any`
- [ ] CI runs `npm run check` on every push
- [ ] `.gitignore` covers `.env`, `*.db`, browser profile dir, logs; `.env.example` lists every variable

### T2: Manual spike (VM)
On the VM, `claude -p` + Playwright MCP connects with one real person by hand.
- [ ] `docs/spike-notes.md` records: commands, MCP config, how login persisted, the Connect selectors/flow, what a checkpoint looks like, time taken
- [ ] Any new decision goes in an ADR; any open question goes in the spec

> These tickets moved to GitHub Issues #4–#10, which are now the source of truth.

### T3: Rubric, scoring and resolve schema
- [ ] zod schema for the resolve output (candidates + rubric)
- [ ] pure `score(rubric)` and `decide(candidates, threshold)` functions
- [ ] vitest fixtures: clear match ≥ 0.85, ambiguous namesake < 0.85, no results → `needs_confirmation`/`error`, malformed JSON rejected
- [ ] resolve prompt in `prompts/resolve.md` that asks for the rubric and never asks for a number

### T4: SQLite store
`node:sqlite` with jobs, met log, cap counter and paused flag.
- [ ] tested functions: enqueue, next job, set status, `capUsedToday` (in local time, set in `.env`), dedupe lookup by URL, pause/resume
- [ ] tests use an in-memory DB
- [ ] deduped jobs don't count against the cap

### T5: Worker + runner
- [ ] serial worker loop; one job at a time
- [ ] `Runner` interface wraps `claude -p`; tests use a fake runner
- [ ] safety rails tested: delay is injected (20–90 s in prod, 0 in tests), cap enforced, checkpoint → `paused` + no further jobs run until resume
- [ ] runner spawns `claude -p --output-format json` with a 4 min timeout; timeout or rate limit → backoff 15m/1h/4h then `error`; auth expired → pause (tested with the fake runner)
- [ ] records per-job timings (created/started/pushed)
- [ ] maps all outcomes onto the spec statuses

### T6: HTTP API
- [ ] `/v1/connect`, `/v1/connect/confirm`, `/v1/jobs/:id`, `/v1/resume`, `/healthz`
- [ ] `Idempotency-Key` required on POSTs; a repeated key returns the same jobId (tested)
- [ ] constant-time token compare; 10 req/min per-IP limit (tested)
- [ ] missing or wrong bearer token → 401 (tested)
- [ ] input validated with zod; `/connect` returns `202 { jobId }` within 1 s
- [ ] confirm skips resolve but keeps dedupe/cap/delay/checkpoint (tested)

### T7: ntfy notifier
- [ ] `Notifier` interface plus ntfy implementation; a fake in tests
- [ ] the message for each status is snapshot-tested; `needs_confirmation` has ≤ 3 action buttons that open the confirm Shortcut URL
- [ ] checkpoint push is high priority
- [ ] weekly summary (p95 latency, confirmation rate, errors, cap use) computed from the store and tested

### T8: Self-setup on a laptop (laptop-only, no VM)
Replaces the VM plan. See [ADR-0015](../adr/0015-laptop-only-self-hosting.md) and the guides [handoff.md](../handoff.md) and [agent-setup.md](../agent-setup.md).
- [ ] `npm run setup` (flags `--telegram-token`, `--yes`, `--autostart`), `doctor`, `start`, `stop`, `status`, `update` and `reset`, each printing `OK` / `NEED_HUMAN` / `FAIL` lines
- [ ] auto-start at login: Task Scheduler on Windows, launchd on Mac
- [ ] Telegram `/resume`, `/status` and `/help`; every pause sends a fix-it message
- [ ] HTTP API on `127.0.0.1` by default; Playwright from the repo's `mcp.json`
- [ ] guides for people and agents; README first-line callout "Set up auto-connect for me."
- [ ] a Mac user does one real walkthrough (the guide records "Mac tested by")

### T9: iOS Shortcuts (deferred)
Deferred: Telegram is the only channel for now. The checklist below is kept for later.
- [ ] `shortcut/README.md` with build steps for the main Shortcut (dictate → save contact → POST /v1/connect with Idempotency-Key → show "queued")
- [ ] confirm Shortcut (URL input → POST /v1/connect/confirm)
- [ ] manual end-to-end test recorded: one real connection plus one confirm
