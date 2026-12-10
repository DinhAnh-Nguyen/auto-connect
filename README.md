# auto-connect

> **New here? Open Claude Code and say: "Set up auto-connect for me."** Claude does the setup and asks you only for the few things a person must do. By hand instead? Follow the [step-by-step guide](docs/handoff.md).

Tell a Telegram bot who you just met. It does one of three things:

1. **Not connected yet:** it sends them a LinkedIn invitation, with a note if you want one.
2. **Already connected:** it tells you so and offers a **follow-up message** (drafted, you tap Send) or a **profile summary**.
3. Each person is a **session**: tap **End session** when you're done, or it ends by itself after 5 minutes of no activity, with a notice.

> **You:** connect me with Jane Doe, she's a SAIT student, we met at the hackathon
> **Bot:** On it! Looking for Jane Doe now. I'll be back in about a minute. *[End session]*
> **Bot:** Found Jane Doe (Software Development student at SAIT): linkedin.com/in/… Want to add a note? *[Draft one for me] [Send without note] [End session]*
> **You:** Great meeting you at the hackathon!
> **Bot:** Done! Invitation sent to Jane Doe. *[End session]*

The full design is in [docs/simple-flows.md](docs/simple-flows.md).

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

- daily caps on what the bot does itself: invites (`DAILY_CAP`, default 5, max 20), follow-up messages (`MESSAGE_CAP`, default 5, max 20) and LinkedIn pages read (`SEARCH_CAP`, default 15, max 30). Past a cap, the bot hands you the invite or message to send yourself
- a follow-up message is only sent after you tap Send on its exact text, and a failed send is never retried
- a random delay before every browser action
- any login wall, captcha or security check stops the job and pauses the whole queue until the owner resumes it
- a log of people already met, so nobody is contacted twice
- `claude -p` runs without API keys in its environment, so it can only use the Pro login and never bills an API account

## Run it

The fastest way: open Claude Code in an empty folder and say **"Set up auto-connect for me."** It follows [docs/agent-setup.md](docs/agent-setup.md). The same steps are in the [step-by-step guide](docs/handoff.md) for setting up by hand. `npm run setup -- --help` prints this message too.

It runs on your own Windows or Mac laptop. It needs Node 22+, Git, Claude Code on a Pro or Max plan, a LinkedIn account and Telegram.

```bash
npm install
npm run setup          # one command from a fresh clone to a working bot
npm run doctor         # re-checks everything, changes nothing
npm run start          # also: stop, status, update, reset
npm run check          # typecheck, lint and tests (also the pre-commit hook)
```

There's also a small authenticated HTTP API for developers (`POST /v1/connect`, `GET /v1/jobs/:id`, `POST /v1/resume`, `GET /healthz`). It answers only on the laptop itself. It is documented in [docs/spec.md](docs/spec.md).

## Engineering

- TypeScript strict mode with `any` banned, ESLint, ESM, Node 22
- Vitest suite with in-memory SQLite and fake runners: no network, runs in under a second
- CI and a pre-commit hook on every change, and small PRs with evidence
- design decisions recorded as [ADRs](docs/adr/), each marked as a one-way or two-way door
- a modular monolith: `channel/`, `api/`, `jobs/`, `worker/`, `resolve/`, `runner/` and `store/` ([ADR-0007](docs/adr/0007-modular-monolith.md))

## Status and next steps

The Telegram bot, the worker, the safety rails and the HTTP API work, and the bot is used for real requests. Next:

- **Self-setup (T8):** laptop-only setup with one command and a guide for non-developers ([ADR-0015](docs/adr/0015-laptop-only-self-hosting.md)). The iOS Shortcut (T9) is deferred: Telegram is the only channel for now.
- push notifications, nightly encrypted backups and uptime checks: designed ([ADR-0006](docs/adr/0006-ntfy-push-and-confirm.md), [ADR-0009](docs/adr/0009-encrypted-nightly-backup.md), [ADR-0010](docs/adr/0010-availability-and-observability.md)), not built yet
