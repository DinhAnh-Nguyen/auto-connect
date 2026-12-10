# Testing the agent (A0–A6) on your laptop

Branch: `claude/agent-a0-a6`. It contains the CRM (C1–C13) underneath, so test it with a **copy** of your database, not your real one, until you're happy.

About 20 minutes. Every step says what you should see.

## 0. Get the branch

```bash
cd auto-connect
npm run stop                     # stop the running bot so two bots don't answer the same chat
git fetch origin claude/agent-a0-a6
git switch claude/agent-a0-a6
npm ci
npm run check                    # typecheck, lint, 582 tests: all green
```

Use a test database so nothing touches your real CRM:

```bash
cp data/auto-connect.db data/agent-test.db      # Windows: copy data\auto-connect.db data\agent-test.db
```

Then in `.env` set `DB_PATH=data/agent-test.db`. Leave `LINKEDIN_MODE` unset (it defaults to `auto`: the bot sends up to `DAILY_CAP` invites itself, then cards). For a first run that sends nothing, set `DAILY_CAP=0`: every invite becomes a card. The migration adds the new tables on first start.

## 1. A0 spike: prove Claude only sees our tools

```bash
npm run agent:spike
```

You should see three lines:

```
OK   wrong token refused
OK   ping called through the bridge
OK   no tools besides ours
```

It makes one small haiku call and never opens LinkedIn. If the second line fails, Claude isn't signed in (`claude` then `/login`). Please paste the output into `docs/spike-notes.md` under "A0".

## 2. Start the bot

```bash
npm run serve
```

The log should say `LINKEDIN_MODE=auto: the bot sends up to 5 invites a day itself, then cards (ADR-0002 risk)` (with your cap).

## 3. Things to try in Telegram

Tick each one off. "Card" means a message with **Copy**, **Open profile**, **Done ✓**, **Edit**, **Skip**.

| # | Send | You should get |
|---|---|---|
| 1 | With `DAILY_CAP=0`: `connect me with <a real person you know>, <their company>` | "On it!…", possibly the note question, then "I've sent today's 0 automatic invites, so this one is yours to send:" and an **invite card**. Nothing happens in LinkedIn. |
| 1b | With `DAILY_CAP=1` and someone you really want to invite | The bot sends it itself ("Invitation sent…"). A second request the same day comes back as a card. |
| 2 | On that card: **Copy note**, **Open profile** | The note is on your clipboard; LinkedIn opens on their profile. Don't send it unless you mean to. |
| 3 | **Done ✓** | "Recorded: invite to …". `/who <name>` now says "invite pending". Tapping Done again says "Already recorded." |
| 4 | Make another card, tap **Edit**, send `shorter please, just say hi` | A new card with your text; the old card's buttons now say it was replaced. Send `no note` after Edit to drop the note. |
| 5 | `met <person A> from <company> and <person B> at <event> tonight` | "On it, thinking…", then after 1–2 min a reply that mentions anyone already in your CRM, plus one card per new person it was sure about. |
| 6 | Right after that: `make the note shorter` | A replacement card; the old one stops working. |
| 7 | `who should I catch up with before <an event you have in the CRM>?` | An answer from your notes only. It should not invent anyone. |
| 8 | `write a post about <something you did>` | A **post card** with **Open LinkedIn**. |
| 9 | `write <someone> a message to buy my consulting services` | A polite refusal mentioning Canada's anti-spam law, and an offer to write a personal follow-up instead. |
| 10 | `find <a very common first name only>` | A question back (which company? where did you meet?), maybe with tap answers. Tap one: it carries on. |
| 11 | `/agent off`, then `who should I catch up with this week?` | The old "Look up / Connect" question. `/ask who should I catch up with?` still reaches the agent. `/agent on` turns it back. |
| 12 | `/help` | Mentions talking to the bot, cards, `/ask` and `/agent`. |

## 4. What to look at in the log

Each turn logs `job <id> agent <seconds>s`. A turn should take well under 4 minutes. If Claude is rate-limited you get one "I'll try again in about 15 minutes" message, not a flood.

## 5. Go back to normal

```bash
npm run stop
git switch claude/project-thread-qaqia6      # or main, whichever you were running
# set DB_PATH back in .env
npm ci && npm start
```

`data/agent-test.db` can be deleted. Your real database was never opened by the new code.

## Known limits on this branch

- The agent can't save notes or reminders itself yet (A7); `/note` still works.
- Agent turns share the one queue with connects, so a question can wait behind a running search (A8 splits them).
- No multi-day tasks ("remind me Friday") yet (A9).
- Only quick connects are sent automatically. Agent-proposed invites, messages and posts are cards (bot-sent messages need C14).
- `LINKEDIN_MODE=handoff` makes everything a card and turns off people search and sync.
