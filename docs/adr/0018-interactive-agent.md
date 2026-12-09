# 0018: An interactive networking agent: Claude proposes, code disposes, the owner approves

**Status:** proposed · **Door:** two-way for the code (`/agent off`, router falls back to C6 paths); one-way for the default LinkedIn mode once people rely on it

**Context:** The bot runs fixed flows: connect, recall, note, digest, draft. Real networking requests are open-ended ("met three people at Toronto JS, find them, remind me to send Jane my repo Friday, who should I see before the hackathon?"). The owner wants a Muse-like assistant scoped to LinkedIn networking. LinkedIn's User Agreement forbids bots that add contacts, send messages or post, and a confirm tap before an automated click doesn't change that. The owner has no LinkedIn API access (it needs an approved app and a signed agreement), so nothing may depend on an API; the portability API is EEA and Switzerland only anyway. CASL covers direct messages on social platforms when they are commercial.

**Decision:**
- **Router first, agent second.** Known message shapes keep their C6-C8 fast paths. Open-ended or multi-step messages start an **agent turn**: one bounded `claude -p` run (Pro login, ADR-0001) with our own tools exposed through a thin MCP proxy and a single-turn token checked by the main process.
- **Tools carry a side-effect class:** `read_local`, `write_local` (auto-run with undo), `read_external` (budgeted by existing caps), `propose_external` (never executes). No tool that acts on LinkedIn is ever given to Claude.
- **Proposals, policy, approval, executor.** External actions become rows in a `proposals` table (generalising C14's outbox). A pure policy function applies caps, quiet hours, 1st-degree and 7-day rules, the confidence threshold, content checks and a CASL purpose rule (commercial drafts denied). The owner approves each proposal on a card bound to a payload hash. Only the executor acts, through a `LinkedInGateway` port with **handoff** and **browser** adapters chosen by `LINKEDIN_MODE`. An API adapter fits the same port only if access is ever granted; none is built.
- **Memory:** conversation turns and a running summary in SQLite (not Claude Code session files); facts carry provenance; `/forget` cascades; FTS5 retrieval behind a `Retriever` interface.
- **Flexibility:** durable **tasks** (state machine, woken by the C10 scheduler) and markdown **playbooks** per scenario.
- **Concurrency:** a think lane (agent turns, concurrency 2, ordered per conversation) and the existing serial browser lane.
- **Default mode (decided by the owner, 2026-12-09):** `handoff` for connects, messages, posts and browser reads. The browser adapter stays in the code, off by default, as the owner's explicit opt-in under ADR-0002.

**Changed during the build (A0–A6):**
- `LINKEDIN_MODE` is one switch (`handoff` | `browser`), not one per action kind. The browser adapter covers connects only; messages and posts are always handoff cards (C14's browser send isn't built).
- In handoff mode an `invited` person may be messaged: the bot only learns acceptance from an import or the (off) sync, and the owner sees the truth in LinkedIn. Browser mode still requires `connected`.
- Handoff mode also turns off the LinkedIn people-search fallback (ADR-0012) and acceptance sync (ADR-0016), since both drive the browser.
- The cap counts the bot's own invites plus the ones the owner marks Done from a card.
- An agent turn is a background job on the existing queue (kind `agent`), so a slow turn never blocks Telegram polling. The two-lane split stays in A8.
- Only a profile link the owner pasted counts as "owner picked"; Claude can't claim it.

**Consequences:** The bot handles multi-step scenarios and remembers context across days. Claude can't reach LinkedIn directly, so a prompt injection or bad plan costs at most a rejected draft. With handoff as default, the default install stays within LinkedIn's terms; the cost is 3-4 taps per action instead of 1 and the end of "zero taps" for connects (spec v1 goal), which is why the default is the owner's decision. New tables: `conversations`, `turns`, `tasks`, `proposals`, `actions`, `owner_facts`. Agent turns add Pro usage; the router keeps routine messages off the LLM. To undo: `/agent off`; tables can stay.

Plan: [agent-plan.md](../agent-plan.md). User flows: [agent-flows.md](../agent-flows.md).
