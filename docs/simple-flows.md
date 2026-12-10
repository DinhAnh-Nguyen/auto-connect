# The three flows

What the bot does, and nothing more (decided by the owner on 2026-12-10, [ADR-0016](adr/0016-three-flows-and-sessions.md)).

## 1. A session is a chat about one person

Think of it like a phone call about one contact: you dial (send a name or a profile link), talk about that person until you hang up (End session), and if nobody says anything for 5 minutes the line drops by itself and the bot tells you so.

- Every bot message in a session has an **End session** button.
- While a session is open, anything you type belongs to that person: a note, a change to a draft, more details for the search.
- A new request while a session is open gets "You're still in a session with Jane. Tap End session first."
- The 5-minute timer restarts on every message from you or the bot, and never runs out while the bot is still working (searching, sending).
- Ending a session cancels any question still waiting for you. Something you already approved (an invite, a message) still goes out.

## 2. Not connected: invite, with an optional note

1. "On it! Looking for Jane Doe now." The bot searches the web and, within `SEARCH_CAP`, LinkedIn. Unsure: up to 3 buttons to pick from, or a question back.
2. It opens Jane's profile **read-only** (it has no tool that can click) to check the connection. This is one LinkedIn page view.
3. Not connected: "Want to add a note? [Draft one for me] [Send without note] [End session]", or type your own. A typed or drafted note is always shown back with **Send this** first.
4. The bot waits 5-15 s and sends the invite itself, while today's `DAILY_CAP` has room. Past the cap: "I've sent today's automatic invites, so this one is yours to send." with **Open profile** and **Copy note**.

## 3. Already connected: follow-up message or profile summary

"You're already connected with Jane Doe: … [Follow-up message] [Summarize profile] [End session]"

- **Summarize profile:** 4-5 lines (role, company, background, something to talk about), taken from the read in step 2, so usually instant. If that read kept nothing, the bot reads the profile once more (counts toward `SEARCH_CAP`).
- **Follow-up message:** the bot drafts one from your request and the profile. Reply "make it shorter" (or anything that starts like a change) for a new draft, or type your own text. **Send** queues it; the bot opens the chat in LinkedIn and sends that exact text, within `MESSAGE_CAP`. Past the cap you get **Open profile** and **Copy message**.
- A send that fails or is interrupted is **never retried**: "I'm not sure the message to Jane went out. Check your LinkedIn messages before sending it again."

## Safety rails

| Rail | Where it lives |
|---|---|
| `DAILY_CAP` invites (default 5, max 20), `MESSAGE_CAP` messages (default 5, max 20), `SEARCH_CAP` page reads (default 15, max 30) | `config.ts` refuses values above the max; `worker.ts` checks right before each click |
| Random 5-15 s wait before every LinkedIn step | `humanDelay` in `worker.ts` |
| Any login wall, captcha or check pauses everything until `/resume` | worker, for reads, invites and sends |
| Nobody is invited twice | `met_log` dedupe |
| Only confident matches are acted on | rubric + threshold (ADR-0004) |
| The profile check can't click | it gets only `browser_navigate` and `browser_snapshot` |
| A message only goes out after Send on its exact text, at most once | the draft is cleared on the tap; idempotency key on the text; no retry |

## How the code fits together

```
Telegram ─▶ channel (sessions, buttons) ─▶ SQLite: jobs + sessions ─▶ worker (one job at a time)
                                                                        │
                       connect: resolve ─▶ profile check ─▶ note? ─▶ invite
                       message: cap ─▶ delay ─▶ send (never retried)
                       summary: read cap ─▶ delay ─▶ profile read
```

- `src/store/store.ts`: jobs (kinds `connect`, `message`, `summary`) and the `sessions` table.
- `src/worker/worker.ts`: runs each kind with the caps, delays and checkpoint pause.
- `src/channel/channel.ts`: sessions, End session, the 5-minute sweep, drafts and buttons.
- `src/runner/claude.ts`: the `claude -p` prompts, each with its own tool list.

## Removed

The CRM (people, notes, reminders, digests, CSV import, acceptance sync), the agent (open-ended requests, tool bridge, memory), posts and the weekly summary. They remain on their unmerged branches (PR #35-#38) if ever wanted again.

## Testing it on your laptop

```bash
git fetch origin && git switch claude/simple-flows
npm ci && npm run check
cp data/auto-connect.db data/flows-test.db   # optional: keep your real database untouched
# in .env: DB_PATH=data/flows-test.db, and DAILY_CAP=0 + MESSAGE_CAP=0 for a first run that sends nothing
npm run serve
```

| # | Send | Expect |
|---|---|---|
| 1 | `connect me with <someone you're not connected to>, <company>` | Ack with End session, then the note question with its buttons. With `DAILY_CAP=0`, tapping Send without note gives you Open profile instead of a click. |
| 2 | `connect me with <someone you are connected to>` | "You're already connected…" with Follow-up message / Summarize profile / End session. |
| 3 | Summarize profile | 4-5 lines about them, instantly. |
| 4 | Follow-up message, then `make it shorter`, then Send | A new draft, then (with `MESSAGE_CAP=0`) Open profile + Copy message. Set `MESSAGE_CAP=1` to let the bot send one for real. |
| 5 | A new request while a session is open | "Tap End session first." |
| 6 | Wait 5 minutes | "Session with … ended after 5 minutes of no activity." |
| 7 | End session, then tap an old button | Nothing happens. |
| 8 | `/status` | Today's invites, messages and pages read against their caps. |

`DEMO_MODE=1` runs everything with a fake browser: names starting with a-m count as already connected.
