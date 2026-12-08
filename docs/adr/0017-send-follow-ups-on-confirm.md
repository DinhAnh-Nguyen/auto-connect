# 0017: Send a drafted follow-up only after a per-message tap, off by default

**Status:** proposed · **Door:** two-way for the code (`SEND_CAP=0` turns it off), one-way for the account (a LinkedIn restriction can't be undone)

**Context:** ADR-0016 drafts follow-up messages and leaves sending to the owner. Copying a draft into LinkedIn is friction, and friction means skipped follow-ups. LinkedIn's User Agreement (8.2) forbids bots that send messages, the same rule auto-connect already bends for invites. Messages carry more risk than invites: the recipient can report them as spam, and identical or bursty sends look like a bot.

**Decision:**
- **One tap per message.** A draft is stored in an `outbox` row before it is shown. *Send it for me* on that card queues a `send` job for that row's exact text. Editing makes a new row; the old card's button stops working. Nothing is ever sent without a tap on the card that shows the text.
- **Undo window.** The job runs no sooner than 60 s after the tap; *Cancel* works until then.
- **Rails in code:** `SEND_CAP` per day (default 0 = off, suggested 5), separate from the connect cap; only people whose state is `connected`; at most one bot-sent message per person per 7 days; never in quiet hours; `/send off` kill switch; the same random delay and checkpoint pause as Act.
- **Narrow browser tools.** `SEND_TOOLS` lists navigate, snapshot, click, type and press key only (no evaluate, no wildcard), pinned by a test.
- **Never double-send.** `UNIQUE(draft row)` absorbs duplicate taps. A compare-and-set (`status='approved'` → `'sending'`) lets one run open the browser. A row found in `sending` at startup becomes `unknown` and is never retried automatically; the owner checks LinkedIn and taps *It went* or *Send again*. The prompt also replies ALREADY_SENT if the exact text is already in the conversation.

**Consequences:** Follow-ups become one tap. LinkedIn automation grows by up to `SEND_CAP` messages a day for owners who opt in; self-hosted copies send nothing unless their owner turns it on. A crash at the wrong moment costs one manual check instead of a duplicate message. Changes ADR-0016's "not done: sending messages". To undo: `SEND_CAP=0`; the outbox table can stay.

Plan: [crm-plan.md](../crm-plan.md), ticket C14.
