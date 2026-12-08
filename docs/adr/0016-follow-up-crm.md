# 0016: A local follow-up CRM that reads LinkedIn at most once a day

**Status:** accepted (2026-12-08) · **Door:** one-way-ish (stored memories outlive the code; the read budget is two-way)

**Context:** The met log only records LinkedIn URLs the bot sent invites to. It can't say where I met someone or what we talked about, it never learns whether an invite was accepted, and it doesn't know people I connected with by hand, so dedupe misses them. Reading LinkedIn more often would fix some of this but adds account risk.

**Decision:**
- **People, events, encounters, notes and reminders** live in the existing SQLite file, behind a new `crm/` module and a `PeopleStore` interface. `people` replaces `met_log` as the dedupe source; a numbered migration copies it over.
- **Memory comes from the owner, not from LinkedIn.** After a connect, one no-tools `claude -p` call extracts the event, topics and promises from the request into zod-validated JSON. Our code writes the rows.
- **Recall is SQL plus FTS5 with a template answer.** Claude only summarises long histories.
- **Nudges go to the owner only.** One daily digest at 09:00 local, outside quiet hours. Drafted messages are shown, never sent; the owner sends them by hand.
- **Acceptance:** the official `Connections.csv` export, imported by Telegram upload with a preview, and at most one read-only view a day of the Sent invitations page (`SYNC_CAP`, 0 or 1; it ships as 0 until the Sent-invitations spike in `spike-notes.md` is done on the real account) using only navigate and snapshot tools. An invite missing from that page counts as accepted only if it is newer than the oldest invite shown. An empty read changes nothing.
- **Scheduling** is due-times in SQLite checked by the existing tick, with `last_run` dates in `meta`. No timers in memory, no cron library.
- **The intent router** sends a message to connect only when it reads like a connect request; when unsure it asks.

**Changed during the build:**
- `SYNC_CAP` defaults to 0, not 1, and is capped at 1 by config validation.
- A recall or note message never answers an open "which company?" question (ADR-0014): that answer would spend a LinkedIn search.
- The CRM is on for every install (no `CRM_ENABLED` flag): it only stores what the owner tells it, locally, and never contacts anyone. Email addresses in the import are never read.
- The Connections.csv upload is kept in memory only, never written to disk, so there is no file to delete afterwards.
- Chores record their run date before running: a failed digest is skipped for the day rather than retried every tick.
- SQLite foreign keys are turned on when the database opens.

**Consequences:** Dedupe covers the whole network after one import, and recall works offline in under 2 s. LinkedIn automation grows by at most one page view a day. The jobs table gains a `kind` column, and the worker dispatches on it. The DB now holds notes about other people, so the nightly encrypted backup (ADR-0009) and `reset` matter more. To undo: set `SYNC_CAP=0` and `/followups off`; the tables can stay. Not done: sending messages, profile enrichment, withdrawing invites.

Plan: [crm-plan.md](../crm-plan.md). Design write-up: https://claude.ai/artifact/Hws2QtdUozT7ECV7FPedcU
