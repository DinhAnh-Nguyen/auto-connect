# auto-connect

Tell a Telegram bot who you just met, and it sends them a LinkedIn connection request for you.

> **You:** connect me with Jane Doe, she's a SAIT student, we met at the hackathon
> **Bot:** On it! Looking for Jane Doe now. I'll be back in about a minute.
> **Bot:** Found Jane Doe (Software Development student at SAIT): linkedin.com/in/… Want to add a note? *[Send without note]*
> **You:** Great meeting you at the hackathon!
> **Bot:** Done! Invitation sent to Jane Doe.

It's a personal project. One server serves one person, and it runs on a Claude Pro subscription: no API key and no per-request cost.

## How it works

```
Telegram ──▶ channel ──▶ SQLite job queue ──▶ worker (one job at a time)
                                                 │
                     ┌───────────────────────────┴──────────────┐
                     ▼  in parallel                             ▼
          claude -p + web search                  claude -p + Playwright (logged-in browser)
          (find candidate profiles)               (one LinkedIn people search, read-only)
                     └──────────────┬───────────────────────────┘
                                    ▼
                 rubric → confidence (pure function, not the model)
                                    ▼
              confident? ── no ──▶ ask a follow-up question or offer up to 3 candidates
                 │ yes
                 ▼
     already met? daily cap? note? ──▶ random delay ──▶ claude -p + Playwright clicks Connect
                                    ▼
                         reply in the same chat (EN or FR)
```

- **Claude Code in headless mode** (`claude -p`) does the fuzzy work: reading free-text requests, searching, and driving the browser. Each step has its own allowed-tools list ([ADR-0001](docs/adr/0001-claude-code-headless-with-pro.md)).
- **The model never decides on its own.** Claude fills in a rubric (name match, company match, context match, unique result), and a pure TypeScript function turns it into a confidence score. Below the threshold, the bot asks the owner instead of connecting ([ADR-0004](docs/adr/0004-rubric-based-confidence.md)).
- **Async jobs.** Requests go into a SQLite queue and the worker runs them one at a time, so the bot replies right away and reports the result when it's done ([ADR-0003](docs/adr/0003-async-jobs-with-push.md), [ADR-0005](docs/adr/0005-sqlite-serial-queue.md)).
- **A request takes about 90 s,** from message to "request sent" (measured at 96 s, down from 223 s), without loosening the safety rails ([ADR-0013](docs/adr/0013-fast-pipeline.md)). Each step's time is logged.

## Safety rails

Automating LinkedIn breaks its terms of service, so the app is built to stay low-volume and to stop at the first sign of trouble:

- a daily connection cap (`DAILY_CAP`, default 5) and a separate daily search cap (`SEARCH_CAP`, default 15)
- a random delay before every browser action
- any login wall, captcha or security check stops the job and pauses the whole queue until the owner resumes it
- a log of people already met, so nobody is contacted twice
- `claude -p` runs without API keys in its environment, so it can only use the Pro login and never bills an API account

## Run it

Requirements: Node 22+, Claude Code logged in with a Pro account, and the Playwright MCP server registered with a persistent browser profile that you have logged in to LinkedIn once. The steps are in [docs/spike-runbook.md](docs/spike-runbook.md).

```bash
npm install
cp .env.example .env   # set AUTH_TOKEN, TELEGRAM_BOT_TOKEN, TELEGRAM_OWNER_CHAT_ID
npm start              # bot plus HTTP API on :8787
npm run check          # typecheck, lint and tests (also the pre-commit hook)
```

There's also a small authenticated HTTP API (`POST /v1/connect`, `GET /v1/jobs/:id`, `POST /v1/resume`, `GET /healthz`), documented in [docs/spec.md](docs/spec.md).

## Engineering

- TypeScript strict mode with `any` banned, ESLint, ESM, Node 22
- Vitest suite with in-memory SQLite and fake runners: no network, runs in under a second
- CI and a pre-commit hook on every change, and small PRs with evidence
- design decisions recorded as [ADRs](docs/adr/), each marked as a one-way or two-way door
- a modular monolith: `channel/`, `api/`, `jobs/`, `worker/`, `resolve/`, `runner/` and `store/` ([ADR-0007](docs/adr/0007-modular-monolith.md))

## Status and next steps

The Telegram bot, the worker, the safety rails and the HTTP API work, and the bot is used for real requests. Next:

- **T8:** self-host on a free VM (systemd and a Cloudflare tunnel)
- **T9:** an iOS Shortcut for hands-free capture
- push notifications, nightly encrypted backups and uptime checks: designed ([ADR-0006](docs/adr/0006-ntfy-push-and-confirm.md), [ADR-0009](docs/adr/0009-encrypted-nightly-backup.md), [ADR-0010](docs/adr/0010-availability-and-observability.md)), not built yet
