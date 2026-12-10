# User flows: the interactive agent

Every flow from the owner's side, in Telegram. Companion to [agent-plan.md](agent-plan.md). Default LinkedIn mode is **handoff** (ADR-0018): the bot prepares, you do the LinkedIn action yourself.

Legend: **Today** = built (main, or #35 CRM). **A#** = ticket that adds or changes it.

## The one card every action uses (A3, A4)

Every invite, message or post ends in a **handoff card**: who, what, the exact text, and buttons.

```mermaid
stateDiagram-v2
  [*] --> Shown: bot proposes
  Shown --> Shown: Copy text / Open profile (no state change)
  Shown --> Done: you tap Done after sending in LinkedIn
  Shown --> Replaced: Edit, or "make it shorter" (new card, old buttons stop working)
  Shown --> Skipped: Skip
  Shown --> Expired: 48 h without a tap
  Done --> [*]
```

| You tap | What happens |
|---|---|
| **Copy text** | Text goes to your clipboard (≤ 256 chars; longer text arrives as its own tap-to-copy message) |
| **Open profile** | Opens the person's LinkedIn page (or the post composer for a post) |
| **Done** | Recorded: person becomes `invited` (connect) or the reminder closes (message). Counts toward today's cap |
| **Edit** | Bot asks "what should change?", then shows a new card; the old one stops working |
| **Skip** | Nothing recorded; the person stays as they were |
| Done twice / old card | "Already recorded" or "This card was replaced", nothing changes |

---

## 1. Quick connect: "connect me with Jane Doe, PM at Shopify" (Today → changed in A4)

1. Bot replies at once: "On it! Looking for Jane Doe…" (ADR-0014).
2. Web search + LinkedIn people-search fallback (auto mode, within `SEARCH_CAP`); confidence from the rubric.
3. **Confident:** asks for a note (or *Send without note*). Then, in auto mode (default), **the bot sends the invite itself** after a random 5-15 s wait, while fewer than `DAILY_CAP` invites went out today. Past the cap, or in handoff mode, you get the card instead.

| When | You see |
|---|---|
| Nobody confident found | "Which company, school or event?" Your answer retries the search |
| 2–3 possible people | One button per candidate; pick one, then the card |
| Already in your CRM as connected | "You're already connected with Jane (since Mar 4)." No card |
| Today's cap used up (the bot's invites plus the ones you marked Done) | "I've sent today's 5 automatic invites, so this one is yours to send:" and the card |
| LinkedIn checkpoint or captcha during a click | The queue pauses, you get the checkpoint notice; nothing else is clicked until `/resume` |
| Claude busy or rate-limited | "Taking longer than usual, I'll retry in 15 min." |
| Claude logged out | Pause notice with how to fix it |

## 2. Recall: "/who Jane", "what did I talk about with Raj?", "/met Toronto JS" (Today)

Instant answer from your notes (no Claude, no LinkedIn). 0 matches: "I don't know anyone called…". 2–3 matches: one button each.

## 3. Note: "/note Jane: loves Rust" (Today)

Saved instantly. Unknown name: added as a new person. Missing name: "Who is this note about?"

## 4. Import your network: send Connections.csv (Today)

Preview with counts → *Import* / *Cancel*. Same file twice: "already imported". Broken rows reported, not fatal.

## 5. Daily digest and follow-up drafts (Today → changed in A4)

09:00, outside quiet hours: one message listing due promises. Per item: *Draft message*, *Done*, *Snooze 3d*, *Dismiss*. *Draft message* now gives a handoff card. Laptop off for days: one "while you were away" digest, never a burst. `/followups off` stops it.

## 6. Controls (Today, + A6)

`/status`, `/resume` (after a checkpoint), `/help`, `/followups on|off`, and from A6 `/agent on|off` (off = unclear messages get today's *Look up* / *Connect* buttons instead of the agent).

---

## 7. Talk to it: anything open-ended (A5, A6)

1. You write naturally. The router sends clear commands to flows 1–6, everything else to the agent.
2. The agent reads your CRM first (names in your message are looked up automatically), searches only for people it doesn't know, then answers and/or shows cards.
3. It remembers the conversation, so a follow-up like "and Raj too" or "shorter" works.

| When | You see |
|---|---|
| It can't tell what you want | One clarifying question with buttons |
| It hits its step limit (12 tool calls / 4 min) | What it finished, and "Want me to continue?" |
| Its answer is malformed | "I got confused, could you rephrase?" Nothing is changed |
| Search cap used for today | Uses web search only and says so |
| `/agent off` | Flow 6 behaviour |

## 8. Event capture: "met Jane from Shopify and Raj (Rust) at Toronto JS tonight" (A6)

1. Splits the message into people.
2. Known person: "Raj is already in your CRM, met at RustConf in March."
3. New person: searches, then one card per person, batched in one message ("Invite all 2" opens them one by one).
4. A person it can't find: "Couldn't find the Wealthsimple person. Any name or detail?"

*Saving "met at Toronto JS" as an encounter through the agent comes in A7; until then the existing extract step (C7) still saves it after a connect.*

## 9. Ask about your network (A6)

"Who works on Rust?", "who haven't I followed up with?", "who did I meet at hackathons this year?" Answers come only from your notes and CRM fields. It never guesses facts; "I don't have that" when it doesn't know.

## 10. Draft a message: "write Kevin a thank-you for the intro" (A6)

1. Drafts from your notes only, in the person's language.
2. Card with the message.

| When | You see |
|---|---|
| Not connected yet | "Kevin isn't a connection yet. Invite first?" with an invite card |
| You had a message drafted for them in the last 7 days | "You messaged Kevin on Tuesday. Still want another?" |
| It reads as a sales pitch (CASL) | "This reads like a commercial message, which Canadian anti-spam law restricts. I can make it a personal follow-up instead." |
| Contains a link or email you never gave it | Blocked: "I removed a link that didn't come from your notes." |

## 11. Draft a post: "write a post about winning the hackathon" (A6)

Card with the post text, *Copy text* and *Open LinkedIn* (post composer). You post it yourself.

---

## Later tickets

| Ticket | Flow it adds | Example |
|---|---|---|
| **A7** | The agent saves notes, encounters and reminders itself, each with **Undo**; `/log` shows what it did | "remember Jane wants my repo" → "Saved for Jane. [Undo]" · `/log Jane` |
| **A8** | Ask anything while a slow job runs; answers don't wait behind a search | "/who Raj" during a connect answers in under 2 s |
| **A9** | Multi-day **tasks** that wait for a date, your answer or tomorrow's cap; survive the laptop sleeping | "remind me Friday to send Jane the repo" → Friday 09:00 card · `/tasks`, `/cancel 3` |
| **A10** | **Playbooks** for richer scenarios | "prep me for the hackathon" (who to see, open promises, short reconnect drafts) · "who haven't I talked to in a while?" · "recap my week" |
| **A11** | **Your profile** and **forgetting** | "I'm looking for a backend internship" (shapes drafts) · `/forget Jane` removes everything about her · monthly "12 people you never connected with, delete?" |
| **A13** | `/help` lists all of the above, in English and French | — |

Not planned yet: the bot sending messages or posts by itself (messages need C14 and your yes), messages to anyone but you on Telegram, withdrawing invites. Invites the agent proposes in a conversation stay cards; only quick connects are sent automatically.
