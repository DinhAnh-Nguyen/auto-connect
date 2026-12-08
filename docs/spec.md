# Spec v1

## Goal
From a phone, with zero taps after speaking, Claude finds a person I met and sends them a LinkedIn connection request. It also saves them as a contact.

## Flow
1. **Capture.** I send the query (name, company, context) to the Telegram bot by text or dictation (ADR-0011). The HTTP API takes the same query. The iOS Shortcut (T9) is deferred: Telegram is the only channel for now.
2. **Save contact.** (Deferred with T9; not part of the current flow.) The Shortcut would save an iPhone contact from the query, with the note "met at X, <date>".
3. **Request.** The channel (or `POST /v1/connect` with a bearer token and `{ "query": "...", "note"?: "..." }`) enqueues a **job**. The bot replies "queued" right away, and the API replies `202 { jobId }` (ADR-0003).
4. **Worker.** One job runs at a time, in order, from the SQLite queue (ADR-0005).
5. **Resolve.** The worker runs `claude -p` with the resolve prompt. Claude uses web search and returns candidates, each with a filled-in **rubric**. The server computes **confidence** from the rubric with a pure function (ADR-0004).
6. **Dedupe.** If the top candidate's LinkedIn URL is already in the met log, skip Act and report its last known status. A skipped job does not count against the cap.
7. **Act.** If confidence ≥ `CONFIDENCE_THRESHOLD` (default 0.85) and today's cap isn't used up, wait a random 5–15 s (ADR-0013), then Claude uses Playwright MCP to open the profile and click Connect. It adds a note only if one was given.
   Otherwise the result is `needs_confirmation` with the top 3 candidates.
8. **Notify.** The server replies in the same chat (ADR-0011), in English or French to match the request. A `needs_confirmation` reply has one inline button per candidate (up to 3).
9. **Confirm.** Tapping a candidate button (or calling `POST /v1/connect/confirm { jobId, linkedinUrl }`) skips Resolve but still goes through dedupe, the cap, the delay and the checkpoint check.

## API
- `POST /v1/connect`: `{ query, note? }` → `202 { jobId }`
- `POST /v1/connect/confirm`: `{ jobId, linkedinUrl }` → `202 { jobId }`
- `GET /v1/jobs/:id`: `{ status, person?, candidates? }` (for debugging and fallback)
- `POST /v1/resume`: clears the checkpoint pause
- `GET /healthz`: liveness check (no auth)
- All `/v1` endpoints require `Authorization: Bearer $AUTH_TOKEN`. POSTs also require `Idempotency-Key: <uuid>`, and a repeated key returns the original jobId (ADR-0008).

Architecture, quality targets and operations: see `architecture.md`.

## Statuses
`queued` | `running` | `connected` | `already_connected` | `pending` | `needs_confirmation` | `checkpoint` | `cap_reached` | `paused` | `error`

## Checkpoint handling
On any checkpoint the worker stops, sets a `paused` flag in SQLite and sends an urgent push. New jobs are queued but don't run until I clear the checkpoint by hand and call `POST /v1/resume` (or run `reset.sh`). It never resumes on its own.

## Failure handling
- Claude rate limit or timeout: requeue at 15 min / 1 h / 4 h, then `error` and a push.
- Claude auth expired, or the daily LinkedIn canary finds it logged out: pause, the same as a checkpoint.

## Storage
A single SQLite file (`node:sqlite`, no dependencies) holds the jobs, the met log, the daily cap counter, the paused flag, idempotency keys and per-job timings. It is backed up nightly, encrypted, off the VM (ADR-0009).

## Non-goals (v0)
- More than one user per server (others run their own copy on their own laptop, see T8 and ADR-0015)
- Platforms other than LinkedIn
- An Android app
- Auto-generated connection notes
- Screenshot capture as input

## Constraints
- Free: runs on the owner's own laptop (Windows or Mac, ADR-0015), Claude Code signed in with the owner's own Pro account, Playwright with a persistent Chrome profile.
- Safety rails: `DAILY_CAP` (default 5), a random 5–15 s delay before each browser step (ADR-0013), stop and pause on checkpoint, a serial queue.
- The HTTP API listens on `127.0.0.1` only. Personal values (token, Telegram bot token and owner chat id, threshold, cap) live in `.env`. They are personal data that stay on the owner's server, in the spirit of PIPEDA.

## Open questions
- **Resolve source (from T2).** WebSearch alone could not find an ordinary person (a student); it returned one wrong namesake, correctly marked `needs_confirmation`. Decide whether resolve also searches inside the logged-in LinkedIn session (adds browser actions to the daily budget), or whether the user can pass a profile URL directly.
