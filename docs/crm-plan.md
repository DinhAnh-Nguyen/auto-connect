# Implementation plan: follow-up CRM

Status: proposed. Decision record: [ADR-0016](adr/0016-follow-up-crm.md). Full design (data model, flows, Telegram UX, reasoning): [design write-up](https://claude.ai/artifact/Hws2QtdUozT7ECV7FPedcU).

This is a build plan for the owner to code by hand. It gives the order, the files, the tests and the "done" line for each ticket. It does not give the code. When `/to-tickets` runs, each `C` ticket becomes one GitHub issue, and each issue is one PR (the rule in `CLAUDE.md`).

## Do this first (outside the code)

- [ ] Request your LinkedIn data export (Settings → Data privacy → Get a copy of your data → Connections) **before 2026-12-20**. From that date the export drops email, company and job title. Keep the file out of git (it is personal data about other people); C9 imports it.

## How to work each ticket

The same loop every time. Analogy: a pilot's checklist. It feels slow on ticket one and saves you on ticket nine.

1. Read the ticket and the design section it links to. Write down, in one sentence, what will be true when it's done.
2. **Write the failing test first.** It proves you understood the behaviour before you wrote it, and it stops you from testing what you happened to build.
3. Make it pass with the smallest change. Then tidy.
4. `npm run check` green (typecheck, lint, tests, lockfile).
5. Open the PR. In the description, say what you learned and what surprised you.
6. Retro (`CLAUDE.md`): turn each lesson into an automated check where you can.

Ground rules for every ticket:

- **Inject the clock.** Every function that cares about time takes `now: () => Date`, as `openStore` already does. Never call `new Date()` deep inside logic; tests can't control it.
- **Claude extracts, code decides.** Any `claude -p` output is parsed with zod and rejected if malformed. Claude never writes to the DB.
- **Rails live in code.** No new LinkedIn access except C12, and C12 goes through a cap, the random delay and the checkpoint pause, enforced by a test.
- **English and French.** Every new reply has both, snapshot-tested like `replies.test.ts`.

## Order and dependencies

```
Phase 0  C1 migrations ─┬─ C2 canonicalUrl ─┐
                        └─ C3 jobs.kind ────┴─ C4 split store
Phase 1  C5 people tables + met_log move ─ C6 router ─ C7 extract job ─ C8 recall + commands
Phase 2  C9 import (needs C5)
Phase 3  C10 scheduler ─ C11 reminders + digest + drafts (needs C7)
Phase 4  C12 spike, then acceptance sync (needs C5, C10)
         C13 docs, ADR accepted
Phase 5  C14 send it for me (needs C11; ADR-0017, off by default)
```

Phases 2 and 3 can swap. Phase 4 is optional: decide after using Phases 1 to 3 for a few weeks.

---

## Phase 0: Foundations (no visible change)

### C1: Schema migration runner

**Why.** `store.ts` creates tables with `CREATE TABLE IF NOT EXISTS`. That can add a table but never change one, and every later ticket changes the schema. Your DB and every friend's self-hosted DB must upgrade in the same order. Analogy: a building's renovation log. Each step is numbered, done once, and recorded on the wall.

**Files.** New `src/store/migrations.ts` (+ test). `src/store/store.ts` calls it on open.

**Guidance.**
- Keep a list of `{ version, sql }` steps. Step 1 is today's exact schema, so an existing DB (already holding those tables) passes through it harmlessly.
- Read the current version with `PRAGMA user_version`; run each higher step inside `BEGIN … COMMIT`; set `PRAGMA user_version = N` inside the same transaction. Look up why SQLite lets `PRAGMA user_version` be set inside a transaction and what happens on a crash halfway.
- Refuse to open a DB whose version is **higher** than the code knows (someone ran a newer build, then rolled back). Fail loudly; don't guess.

**Tests.** Fresh `:memory:` DB ends at the latest version. A DB created by the old schema (build it in the test with the old SQL) upgrades and keeps its rows. Running twice is a no-op. A failing step rolls back and leaves the version unchanged. A "future" version is refused.

**Done when.** All existing store tests pass unchanged on top of the runner.

### C2: One canonical LinkedIn URL

**Why.** Identity. If `linkedin.com/in/Jane-Doe` and `https://www.linkedin.com/in/jane-doe/` are two keys, dedupe and recall silently split one person into two. This was also an item in the earlier improvements review.

**Files.** New `src/crm/url.ts` (+ test). Use it in `resolve/`, `worker/` (dedupe and Act) and the channel's `PROFILE_URL` handling.

**Guidance.**
- Output shape: `https://www.linkedin.com/in/<slug>/`, slug lowercased and percent-decoded, query string and fragment dropped.
- Return `null` (not a throw) for anything that isn't a `/in/` profile URL; let the caller decide.
- Consider a branded type (`type ProfileUrl = string & { __brand: "ProfileUrl" }`) so the compiler stops you passing a raw string where a canonical one is needed. Read up on "branded types in TypeScript" first; it's the type system doing the reviewer's job.

**Tests.** A table test with at least 10 shapes: mixed case, `http`, no `www`, country subdomain (`ca.linkedin.com`), trailing slash or not, query string, `#fragment`, percent-encoded accents, `/company/` URL → null, garbage → null.

**Done when.** No code path compares or stores a LinkedIn URL without going through `canonicalUrl()`.

### C3: Job kinds

**Why.** New work (`extract`, `draft`, `sync`) must share the serial queue (one Chrome profile, paced Claude calls; ADR-0005) without counting against the connect cap.

**Files.** Migration step in C1's list; `src/store/store.ts`; `src/worker/worker.ts`.

**Guidance.**
- `kind TEXT NOT NULL DEFAULT 'connect'`, so old rows and the HTTP API need no change.
- The worker becomes a small dispatcher: `switch (job.kind)`. Make the `switch` exhaustive (TypeScript `never` check) so adding a kind without a handler is a compile error.
- `capUsedToday()` must count only `connect` jobs. Write that test before touching the query.

**Tests.** Old-style enqueue still produces `connect`. A non-connect job with status `connected` doesn't count against the cap. Unknown kind fails the type check (that one is enforced by the compiler, not a test).

**Done when.** Existing worker tests pass; one new test per point above.

### C4: Split the store

**Why.** `store.ts` already holds jobs, met log, caps, pause state and idempotency. Adding six tables to it makes one file that every test must fake. Interface segregation: a consumer should depend only on the methods it uses.

**Files.** `src/store/db.ts` (opens `DatabaseSync`, runs migrations), `src/store/jobs.ts` (today's `Store`), `src/store/people.ts` (empty `PeopleStore` for now). Re-export from `store.ts` so imports don't break in this PR.

**Guidance.** Pure refactor. No behaviour change, no new tests needed beyond moving existing ones. If you find yourself changing a test's expectations, stop: that's a behaviour change sneaking in.

**Done when.** Diff is moves and re-exports only; `npm run check` green.

---

## Phase 1: Remember and recall

### C5: People, events, encounters, notes

**Why.** The core model: a person is not the same thing as a meeting. See the design's "Data model" section.

**Files.** Migration step; `src/store/people.ts`; `src/crm/types.ts`.

**Guidance.**
- Tables: `people`, `events`, `encounters`, `notes`, and `notes_fts` (FTS5, external content on `notes`, kept in sync by `AFTER INSERT/UPDATE/DELETE` triggers). Read the SQLite FTS5 docs section "External Content Tables" before writing the triggers; the delete trigger has a non-obvious form.
- `people.linkedin_url` is `UNIQUE` but nullable (you can remember someone you haven't found yet).
- Migration copies `met_log` into `people`: `pending` → `invited`; `connected` and `already_connected` → `connected`. `findMet()` now reads `people`. Leave `met_log` in place, unused, for one release.
- Merge rule for upserts: never overwrite a filled field with null.
- `PeopleStore` methods to start with: `upsertPerson`, `findByUrl`, `findByName`, `findOrCreateEvent`, `addEncounter`, `addNote`, `searchNotes`, `personSummary`.

**Tests.** Migration from a DB with `met_log` rows. Upsert keeps non-null fields. `findByName("andre")` finds "André" (accent and case folding; decide where folding happens and test it). `searchNotes("rust")` finds a note containing "Rust compilers". Deleting a note removes it from search.

**Done when.** Dedupe behaves exactly as before, now backed by `people`.

### C6: Intent router

**Why.** Today any 3+ word message becomes a connect job. "Remind me what I talked about with Raj" would spend a LinkedIn search. Rule: **when unsure, choose the action that can't spend LinkedIn budget.**

**Files.** New `src/crm/classify.ts` (+ test); `src/channel/channel.ts` calls it before `enqueueConnect`.

**Guidance.**
- `classify(text) → "connect" | "recall" | "note" | "unknown"`. Pure, regex-based, like the existing `NEW_REQUEST` and `NOTE_INSTRUCTION`. No Claude call: it must be instant and free.
- Order: slash commands, then the existing open-question window (ADR-0014), then `classify`.
- `unknown` → reply with two buttons, *Look up* and *Connect*.

**Tests.** A fixture list of at least 20 real-looking messages in English and French, each with its expected intent, including the tricky ones ("find out what Raj said", "add a note for Jane", "connect me with the guy from Shopify").

**Done when.** No recall-shaped fixture produces a connect job.

### C7: Extract memory after a connect

**Why.** You already describe the meeting in the connect request ("PM at Shopify, met at Toronto JS, I said I'd send her my repo"). Extract it, don't make you type it twice.

**Files.** `src/runner/types.ts` + `claude.ts` (`extractMemory`), new `prompts/extract.md`, `src/crm/extract.ts` (zod schema + apply), worker handler for kind `extract`.

**Guidance.**
- When a connect job reaches `connected`, `pending` or `already_connected`, enqueue an `extract` job for it. Don't do it inline: a Claude failure here must never touch the invite.
- `claude -p` with an **empty tool allowlist**, like the note drafter. Output schema: `{ event?: {name, date?}, talkedAbout: string[], promises: {text, dueHint?}[] }`.
- Prompt rule to copy from ADR-0014: use only what the message says; never invent.
- After applying, reply "Saved Jane: …" with an *Undo* button. Undo deletes exactly the rows this job created (store the job id on them).
- Also add `/event <name>`: sets a "current event" in `meta` for 12 hours, used when extraction finds no event.

**Tests.** With a fake runner: valid JSON creates the right rows; malformed JSON creates nothing and doesn't change the connect job's status; Undo removes only that job's rows; same event name within ±3 days reuses the event.

**Done when.** A real connect from your phone ends with a correct "Saved …" message.

### C8: Recall and note commands

**Why.** The payoff of C5 to C7.

**Files.** `src/crm/recall.ts` (query + template), `src/channel/replies.ts`, `src/channel/channel.ts`.

**Guidance.**
- `/who <name or topic>`, `/note <name>: <text>`, `/met <event>`, and the free-text forms the router sends to recall.
- 0 matches: say so, offer *Remember someone new*. 1: answer. 2–3: one button each (reuse the `needs_confirmation` button pattern). More: ask for more detail.
- The answer is a **template**, not a Claude paraphrase: a recall answer is a claim about your past, and a template can't invent one.
- Keep callback data under Telegram's 64-byte limit: ids, not names.

**Tests.** Snapshot tests for each case in both languages. A recall never enqueues a job of kind `connect` (assert on the store).

**Done when.** "What did I talk about with Raj?" from your phone answers in under 2 s.

---

## Phase 2: Import your existing network

### C9: Import Connections.csv

**Why.** People you connected with by hand are invisible to dedupe today. The official export reads LinkedIn zero times.

**Files.** `src/channel/telegram.ts` (download a sent document via `getFile`), new `src/crm/import.ts` (parse + preview + apply), migration for `imports`.

**Guidance.**
- Accept a `.csv` document only, with a size limit. Hash it (`node:crypto` SHA-256); a known hash → "already imported".
- The file may start with a few "Notes:" lines. Find the header row by looking for the `First Name` column; don't assume line 1. Treat every column except first name, last name and URL as optional (after 2026-12-20 company and title are gone).
- Parse CSV with quoted fields correctly (names contain commas). Either write a small RFC 4180 parser with tests, or justify a dependency in the PR; the repo keeps dependencies minimal.
- **Two phases.** Parse and compute counts without writing, reply with *Import* / *Cancel*. On *Import*, one transaction. Analogy: `git diff` before `git commit`.
- An imported person who is `invited` becomes `connected`.
- Delete the downloaded file after import.

**Tests.** Fixture CSVs (fake names): with preamble, without, with and without company/title, quoted commas, a broken row (reported, not fatal), same file twice. After import, a connect request for an imported person returns `already_connected` with no Act and no cap use.

**Done when.** Your real export imports, and the preview counts match what you expect.

---

## Phase 3: Follow-up nudges

### C10: Durable scheduler

**Why.** The laptop sleeps and restarts (ADR-0015). A `setTimeout` for Thursday dies with the process; a row with `due_at = Thursday` survives. Analogy: a pill organiser, not a kitchen timer.

**Files.** New `src/schedule/scheduler.ts` (+ test); `src/main.ts` calls `scheduler.tick(now)` from the existing interval.

**Guidance.**
- A registry of daily chores: `{ name, hourLocal, run }`. A chore runs when `meta.last_run:<name>` isn't today's local date (`TIMEZONE`) and the local hour is past `hourLocal`; then it records today.
- Quiet hours (`QUIET_START`, `QUIET_END`, defaults 21 and 8) block proactive sends.
- A re-entrancy guard: if a tick is still awaiting Telegram, the next tick returns at once. Read about how `setInterval` and `async` callbacks interleave on Node's event loop; this is the bug the guard prevents.
- Optionally move the weekly summary onto this scheduler, so all timed work lives in one place.

**Tests.** With an injected clock: runs once per day; restart in the same day doesn't re-run; laptop asleep past 09:00 runs on wake; quiet hours delay; DST change day; two overlapping ticks run the chore once.

**Done when.** No timed behaviour in the codebase depends on the process staying alive.

### C11: Reminders, digest and drafted follow-ups

**Why.** The feature you'll feel: "send Jane that repo you mentioned?"

**Files.** Migration for `reminders`; `src/crm/reminders.ts`; digest chore; new `draft` job kind; `prompts/follow-up.md`; channel replies and buttons.

**Guidance.**
- A `promise` note creates one reminder (unique on `note_id`, so re-running extraction can't double it). Due: event date + `FOLLOWUP_DAYS` (default 3) at 09:00 local, or a parsed `dueHint`.
- One digest message per day with everything due, grouped by event. Buttons: *Draft message*, *Done*, *Snooze 3d*, *Dismiss*. If the laptop was off for days, one "while you were away" digest, never a burst.
- *Draft message* enqueues a `draft` job: empty tool allowlist, uses only the person's notes, shows the text plus an *Open profile* link button. **The bot never sends it.** You copy and send.
- `/followups` lists open reminders now; `/followups off|on` toggles proactive messages (pause notices still come).

**Tests.** Reminder creation is idempotent; due-date rules; digest rendering snapshots (en/fr); each button's state change; `off` suppresses the digest; no code path sends a message to anyone but the owner chat (assert on the fake `Sender`).

**Done when.** Three days after a real event you get one digest, and Draft gives you text you'd actually send.

---

## Phase 4: Acceptance tracking (optional)

### C12: Spike, then daily acceptance sync

**Why.** Learn which invites were accepted without visiting profiles. It is the only ticket that adds LinkedIn automation, so it goes last and starts with a spike.

**Spike first** (record in `docs/spike-notes.md`, by hand in the bot's browser profile):
- the Sent invitations page URL today;
- how many invites the first page shows without scrolling;
- whether an invite the other person ignored stays on your list (if it disappears, "missing" means "accepted or ignored", and the state must say so).

**Files.** `src/runner/types.ts` (new `LinkedInReader` interface, one method `sentInvitations()`), `src/runner/claude.ts` (implemented with the existing `PROBE_TOOLS`: navigate and snapshot only), new `src/crm/state.ts` (`nextState()`), `sync` job handler, `SYNC_CAP` in config and `.env.example`.

**Guidance.**
- Runs as a daily chore that enqueues one `sync` job, only if someone is `invited` and `SYNC_CAP` (default 1, 0 = off) allows. Same random delay and checkpoint pause as Act.
- **Watermark rule.** Only mark "accepted" for invites sent after the oldest invite visible on the page. Analogy: if you can only see the top of a pile of letters, you can't say last month's letter is gone.
- **Empty-read rule.** Zero links while you have pending invites means the read failed. Change nothing; tell the owner once.
- `nextState(current, signal)` is a pure function with an explicit transition table (`none → invited → connected | stale | withdrawn`). Unknown transitions are refused, not applied.
- 21 days still `invited` → `stale`, and the digest suggests withdrawing by hand. The bot never withdraws.

**Tests.** Full `nextState` table; watermark with a fake reader (newer missing → accepted, older missing → unchanged); empty read changes nothing; checkpoint pauses the queue; `SYNC_CAP=0` never calls the reader; a test pins `PROBE_TOOLS` to exactly the two tools.

**Done when.** A week of real runs with no wrong "accepted" (check against your LinkedIn by hand).

### C13: Docs and close-out

- [ ] ADR-0016 status → accepted, edited for anything the spike or the build changed
- [ ] `spec.md`: new statuses and commands; `glossary.md`: person, encounter, note, promise, reminder, digest, sync, watermark
- [ ] `.env.example`: `FOLLOWUP_DAYS`, `QUIET_START`, `QUIET_END`, `SYNC_CAP`
- [ ] `/help` text lists the new commands (en/fr)
- [ ] Retro across the whole feature: which lesson became a check?

## Phase 5: Send it for me (opt-in)

### C14: Send a drafted follow-up after a tap

**Why.** Copying a draft into LinkedIn is the step you'll skip on a busy week. Decision: [ADR-0017](adr/0017-send-follow-ups-on-confirm.md). Design write-up: [send it for me](https://claude.ai/artifact/6oEyhbiW1dKNfQ1vnWhJFt). This is the riskiest ticket in the plan (messages can be reported as spam), so it ships off.

**Files.** Migration for `outbox`; `src/crm/outbox.ts` (+ test); `src/crm/followups.ts` (store the draft, new buttons); `send` job kind in `src/store/store.ts` and `src/worker/worker.ts`; `src/runner/types.ts` + `claude.ts` (`sendMessage`, `SEND_TOOLS`, `parseSendReply`); `SEND_CAP` in config and `.env.example`; `/send on|off`.

**Guidance.**
- `outbox(id, person_id, reminder_id, text, status, created_at, sent_at)`, status `approved → sending → sent | not_connected | failed | unknown`, plus `drafted` and `cancelled`. The draft handler inserts a `drafted` row before showing the card; buttons carry the row id, never the text (64-byte limit).
- *Send it for me*: check the rails (`SEND_CAP > 0`, `/send` on, person `connected`, no bot send to them in 7 days, today's sends under cap), then `drafted → approved` and enqueue a `send` job with `run_after` 60 s out. Reply with *Cancel*. Quiet hours push `run_after` to `QUIET_END`.
- The handler starts with `UPDATE outbox SET status='sending' WHERE id=? AND status='approved'`. Zero rows changed means someone else has it, or it was cancelled: stop. Read about compare-and-set first; it is the same idea as optimistic locking.
- On startup, every `sending` row becomes `unknown` and the owner gets *It went* / *Send again*. Never retry after the click: a timeout before the browser step may back off as usual, anything after it may not.
- `parseSendReply`: SENT, ALREADY_SENT, NOT_CONNECTED, CHECKPOINT; anything else marks the row `unknown` and pauses the queue, as `parseActReply` treats an unreadable reply as a checkpoint.
- Prompt copies Act's shape: checkpoint first, no 1st-degree badge means NOT_CONNECTED, read the last messages and reply ALREADY_SENT if this exact text is there, type the text between tags character for character, send, reply SENT once it shows in the thread.

**Tests.** Double tap creates one job; two workers on one row open the browser once; cancel inside the window sends nothing; `SEND_CAP=0` never calls `sendMessage`; not-connected person refused before queuing; 7-day rule; quiet hours delay; a `sending` row at startup becomes `unknown` and is not requeued; checkpoint pauses the queue; a test pins `SEND_TOOLS`; replies snapshot-tested in en/fr.

**Done when.** With `SEND_CAP=1`, one real follow-up goes out after a tap, and a forced crash between click and reply ends in `unknown`, not a second message.

## Out of scope

Sending messages without a per-message tap (C14 sends only after one), emails to contacts, profile enrichment or scraping, withdrawing invites, a web UI, syncing to other CRMs. See ADR-0016.

## Open questions (decide before or during the phase named)

- Phase 4: build it at all, or is a monthly import enough?
- Phase 1: is "same event name within ±3 days" good enough, or should `/event` be the only way?
- Phase 3: is 3 days and 09:00 right for you?
- Self-hosting: ship the CRM on for everyone, or behind `CRM_ENABLED`? It stores notes about third parties.
- Retention: expire notes about people you never connected with after, say, 12 months?
