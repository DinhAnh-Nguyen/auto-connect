# Design and plan: the interactive LinkedIn agent

Status: **proposed, not built.** Decision record: [ADR-0018](adr/0018-interactive-agent.md). Builds on the follow-up CRM ([crm-plan.md](crm-plan.md), ADR-0016, PR #35) and *send it for me* (C14, ADR-0017, PR #36). Nothing here replaces them; it puts a conversational layer on top.

This is a plan for the owner to build by hand. It explains the architecture, the reasoning and the trade-offs, then lists tickets in order. It does not give the code.

---

## 1. What we are building, in one paragraph

Today auto-connect is a **pipeline**: a message goes in, a fixed sequence runs (resolve, dedupe, act, reply), and the CRM adds fixed side flows (extract, recall, digest, draft). The goal is an **agent** you can talk to the way you would talk to a human assistant who only handles your LinkedIn networking: *"I met three people at the Toronto JS meetup tonight, Jane from Shopify, a guy called Raj who does Rust, and someone from Wealthsimple whose name I forgot. Find them, remind me to send Jane my repo on Friday, and tell me who I should catch up with before next week's hackathon."* No single fixed flow covers that. An agent breaks it into steps, uses tools, asks when unsure, waits when it must, and comes back later.

The scope stays narrow on purpose: **LinkedIn networking only**. Narrow scope is what makes the safety story simple enough to get right.

### Analogy for the whole design

Think of a **restaurant**.

- **Claude is the chef.** It reads the order (your message), decides the dish (the plan), and calls for ingredients (tools). It is creative and flexible, and it is sometimes wrong.
- **Our code is the kitchen.** It owns the knives, the stove, the fridge and the till. The chef can *ask* for anything; the kitchen decides what is actually handed over.
- **The pass** (the counter between kitchen and dining room) is the **approval gate**. Nothing leaves the kitchen for a customer (LinkedIn, another person) until the head waiter (you) looks at the plate.
- **The health inspector** is the **policy engine**: written rules, checked the same way every time, that nobody can talk their way around.

The rest of this document is that idea made precise. The single sentence to remember: **Claude proposes, code disposes, you approve anything that leaves the building.**

---

## 2. Ground truth that shapes the design

### 2.1 LinkedIn's rules

LinkedIn's User Agreement forbids using *"bots or other unauthorized automated methods to access the Services, add or download contacts, send or redirect messages, create, comment on, like, share, or re-share posts, or otherwise drive inauthentic engagement"* ([provision text](https://conductatlas.com/platform/linkedin/linkedin-user-agreement/provision/CA-P-023526/prohibition-on-bots-or-inauthentic-automated-engagement/); LinkedIn's own page: [Prohibited software and extensions](https://www.linkedin.com/help/linkedin/answer/a1341387)). It applies to the tool, not to who wrote it, and a confirm tap before a bot clicks does not change that: the click is still automated.

That puts today's browser automation (Act, the people-search fallback, C12 sync, C14 send) outside the terms. ADR-0002 accepted that risk knowingly, with rails. This plan does **not** delete that code; it adds a compliant path and makes the choice between them a setting (section 6). The agent itself never needs to know which path is used.

**The owner has no LinkedIn API access, and the plan depends on none.** For the record, this is what LinkedIn lists as open to developers ([Getting access to LinkedIn APIs](https://learn.microsoft.com/en-us/linkedin/shared/authentication/getting-access)); in practice even these need an approved app and LinkedIn's API terms, which the owner doesn't have:

| Self-serve permission | What it does | Useful here? |
|---|---|---|
| `profile`, `email` (Sign in with LinkedIn) | Your own name, headline, photo, email | Not needed: you tell the bot your profile once (section 4.3) |
| `w_member_social` (Share on LinkedIn) | Post, comment, like **as you** | Not available to the owner; posts go through handoff like everything else |
| Messaging, connections, people search | Not offered self-serve | No API path; partner programs only (Sales Navigator SNAP, Talent) |
| Member Data Portability API | Your own data via API | Only for members in the EEA or Switzerland ([docs](https://learn.microsoft.com/en-us/linkedin/dma/member-data-portability/member-data-portability-member)), so not for an owner in Canada |

So there is **no API path at all** in this plan. The reliable compliant read path is the one the CRM already uses: the official **Connections.csv export** (C9), plus whatever you tell the bot.

### 2.2 CASL (Canada's anti-spam law)

A LinkedIn direct message goes to an "electronic address" under CASL: the CRTC says *"messages sent directly to users through a social media closed two-way direct messaging system, would qualify"* ([CRTC CASL FAQ](https://crtc.gc.ca/eng/com500/faq500.htm)). CASL only governs **commercial** electronic messages (CEMs): one whose purposes include encouraging the recipient to take part in a commercial activity.

What that means for the design (general information, not legal advice):

- A personal follow-up ("great meeting you, here's the repo I mentioned") is not a CEM. That is most of what this bot sends.
- A pitch ("hire my freelance studio", "try my product") **is** a CEM. It needs consent (implied consent from a business card or a conspicuously published address only covers messages relevant to the person's business role), sender identification, and a working unsubscribe mechanism.
- The "personal relationship" exemption needs real two-way contact, and the CRTC says it reads it strictly. Meeting someone once at an event is not enough on its own to rely on.

So the policy engine (section 5.2) classifies every outgoing draft's **purpose**. A commercial draft is blocked by default with an explanation, rather than sent with a missing unsubscribe line. That is a small rule with a large blast radius avoided.

### 2.3 How Muse connects to other apps, and what to borrow

Meta's Muse ([launch post](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/), [connectors help page](https://www.meta.com/help/superintelligence/1687253048996149/), [TechCrunch on new connectors](https://techcrunch.com/2026/09/23/everything-new-coming-to-metas-ai-agent-muse/)) works through two mechanisms:

1. **Connectors** to services with APIs (Gmail, Google Workspace, GitHub, Notion, Shopify and others, plus a developer program for third-party connectors). Each one is granted separately, and *"many connectors can be set up so Muse can only retrieve data and cannot take actions."*
2. **Its own browser** on a dedicated cloud machine ("Muse Secure VM") for sites without a connector, where it can fill forms and act.

Around both sits a safety structure:

- **Per-connector scopes:** read-only, or read and act (for email: "read only, or read and send on their behalf").
- **Confirmations:** *"By default, Muse will not take many important actions, like sending an email, without your approval,"* and the user can tune when it asks.
- **A separate Sentinel agent**, isolated at the system level: *"Nothing Muse does reaches the internet unless the Sentinel approves it."*
- **An audit trail** of everything it has done and plans to do.
- **Memory you can edit:** "forget this"; disconnecting a connector stops new data but does not erase what is already remembered.
- **Credentials it can use without seeing.**

What we borrow, mapped to this design:

| Muse idea | Our version | Section |
|---|---|---|
| Connector with read / act scopes | Tool **side-effect classes** and a per-turn tool allowlist | 4.2 |
| Sentinel that approves everything leaving the machine | **Policy engine** (pure code, not a second LLM) plus the single **Executor** that holds LinkedIn write access | 5 |
| Confirm before sensitive actions | **Proposals** with a tap-to-approve card, bound to the exact text | 5.3 |
| Audit trail of done and planned | Append-only `actions` table and `/log` | 5.5 |
| "Forget" | `/forget <person>` with cascade, plus provenance on every fact | 4.3 |
| Credentials used but not seen | Claude never receives the Telegram token, cookies or API tokens; tools run in our process | 4.4 |

What we deliberately **don't** borrow: Muse's free-roaming browser. A general browser agent on LinkedIn is exactly what the User Agreement forbids, and a browser that can go anywhere is also the widest possible prompt-injection surface. We use a second LLM nowhere as a guard: a deterministic rule table is cheaper, testable and can't be sweet-talked.

---

## 3. The big picture

```mermaid
flowchart LR
  subgraph Front door
    TG[Telegram channel]
  end
  TG --> R{Router<br/>pure regex}
  R -- "clear: /who, /note, connect X" --> FP[Fast paths<br/>existing C6-C8 code]
  R -- "open-ended" --> AT[Agent turn]
  subgraph Think lane - concurrent
    AT --> CB[Context builder]
    CB --> LLM[claude -p<br/>+ our MCP tools]
    LLM <--> TB[Tool bridge<br/>capability token]
  end
  TB --> TR[Tool registry]
  TR -- read/write local --> DB[(SQLite: people, notes,<br/>tasks, turns, proposals, actions)]
  TR -- propose external --> PE[Policy engine<br/>pure function]
  PE -- needs approval --> CARD[Approval card in Telegram]
  CARD -- tap --> EX
  subgraph Browser lane - serial
    EX[Executor] --> GW[LinkedIn gateway]
    GW --> H[Handoff adapter<br/>you tap in LinkedIn]
    GW --> B[Browser adapter<br/>existing Playwright, opt-in]
    GW -.-> API[API adapter<br/>future, only if access is granted]
  end
  EX --> DB
  SCH[Scheduler C10] -- wakes tasks --> AT
```

Read it left to right as one request:

1. **Router** (exists, C6) decides whether a message is a known shape. Known shapes keep their fast, free, deterministic paths. Only open-ended messages go to the agent. This is the **strangler fig** pattern: the new system grows around the old one and takes over only the work the old one can't do, so nothing that works today breaks.
2. **Agent turn**: the context builder assembles what Claude needs to know, then one `claude -p` call runs with *our* tools exposed through a small MCP server.
3. **Tools** run in our process. Local reads and reversible local writes happen directly. Anything that touches LinkedIn or another person becomes a **proposal**.
4. **Policy engine** checks each proposal against hard rules. Allowed proposals become an **approval card**.
5. On your tap, the **Executor** (the only component with LinkedIn write access) carries it out through the **LinkedIn gateway**, which picks an adapter by configuration.
6. Anything that has to wait (for you, for a date, for tomorrow's budget) is parked as a durable **task** and woken by the existing scheduler.

### Why an agent at the edge, not everywhere

A full agent for every message would be slower (seconds of LLM latency instead of milliseconds), costlier (Pro usage on every "/who Jane"), and less predictable. Analogy: a hospital triage desk. Most visitors need a form or directions, and only some need a doctor. The router is the triage desk; the agent is the doctor. Both are needed; neither should do the other's job.

---

## 4. The agent core

### 4.1 The agent loop

One **turn** is: build context, let Claude reason and call tools until it produces a final answer, validate that answer, apply it, reply.

```mermaid
sequenceDiagram
  participant You
  participant Ch as Channel
  participant AT as Agent turn
  participant C as claude -p
  participant T as Tool bridge
  participant DB as SQLite
  You->>Ch: "Met Jane (Shopify) and Raj (Rust) at Toronto JS"
  Ch->>AT: start turn (conversation id, message)
  AT->>DB: load summary, last turns, owner profile, open tasks
  AT->>C: prompt + context + tool list (turn token)
  C->>T: recall_person("Jane", "Shopify")
  T->>DB: query people
  T-->>C: no match
  C->>T: find_person(...)  [budgeted]
  T-->>C: 1 candidate, confidence 0.91
  C->>T: propose_connect(candidate, note)
  T->>DB: insert proposal (status: pending_approval)
  C-->>AT: final JSON {reply, proposals:[...], task?}
  AT->>DB: save turn, link proposals, upsert task
  AT->>Ch: reply + approval cards
  Ch->>You: "Found Jane Doe (PM, Shopify). Send invite? [Approve] [Edit] [Skip]"
```

Design points, each with its reason:

- **Bounded.** A turn has a maximum number of tool calls (say 12) and a wall-clock timeout (reuse the 4-minute runner timeout). An agent without a bound is a `while (true)` with a credit card. When the bound is hit, the turn saves what it has, parks a task, and says so.
- **One turn is one `claude -p` process.** Claude Code runs the inner tool-calling loop for us; we don't hand-write it. That keeps ADR-0001 (Pro login, no API key) intact. If this ever becomes a product, the same tool registry moves to the Agent SDK with an API key, and only the turn runner changes.
- **Final output is a contract.** The turn ends with zod-validated JSON (`reply`, `proposals[]` by id, optional `task` update, optional `ask` with buttons). Malformed output changes nothing and replies with a generic "I got confused, try rephrasing", like today's runner rule: an unreadable reply is never acted on.
- **Idempotent turns.** A turn is keyed by the Telegram `update_id`. A redelivered update or a crash-restart replays nothing that already committed (proposals are unique per turn and tool-call index).

### 4.2 The tool layer

Every tool is a small, typed, documented function in a **registry**. Claude sees the name, description and input schema; our code owns everything else.

```text
Tool = {
  name, description,               // what Claude sees
  input: zod schema,               // validated before running; rejected input is an error result, not a crash
  effect: "read_local" | "write_local" | "read_external" | "propose_external",
  budget?: "SEARCH_CAP" | "SYNC_CAP" | ...,   // shared with the existing caps
  run(input, ctx) -> result        // ctx carries turn id, clock, stores; never secrets for Claude
}
```

The **side-effect class** is the most important field. It is the same idea as Muse's per-connector read or act scopes, and like HTTP's safe and unsafe methods (GET vs POST):

| Class | Examples | Runs | Why |
|---|---|---|---|
| `read_local` | `recall_person`, `search_notes`, `list_events`, `list_tasks`, `person_timeline` | Immediately, unlimited | Free, private, can't hurt anyone |
| `write_local` | `add_note`, `create_reminder`, `link_encounter`, `set_current_event`, `update_person` | Immediately, recorded with the turn id, one-tap **Undo** | Reversible and only touches your own data (same pattern as C7's Undo) |
| `read_external` | `web_search` (Claude's built-in), `find_person` (resolve; LinkedIn search fallback when enabled) | Immediately but **budgeted** by the existing caps | Costs money, time or account risk, so it's metered |
| `propose_external` | `propose_connect`, `propose_message`, `propose_post` | **Never executes.** Inserts a proposal and returns its id | Leaves the building; needs policy and you |

Notice what is missing: there is **no** `send_message` or `click_connect` tool. Claude cannot call what does not exist. That is stronger than a prompt saying "please don't". Analogy: you don't keep a loaded gun in the kitchen and tell the chef not to touch it; you keep it out of the building.

**Per-turn allowlist.** Each turn gets the subset of tools its trigger allows:

| Turn trigger | Tools offered |
|---|---|
| Your message | all four classes |
| Scheduled task wake-up (digest, follow-up due) | `read_local`, `write_local`, `propose_external` (proposals still wait for you) |
| Reading a pasted page or long text you forwarded | `read_local` only, plus the final answer |

**Reuse, not rewrite.** `find_person` wraps today's resolve job (rubric, ADR-0004 confidence, dedupe). `propose_connect` produces exactly what the confirm path consumes today. Tools are adapters over the existing modules, which keeps the tested core untouched.

### 4.3 Conversation state and memory

Human memory is a good model, and agent research uses the same split. Four kinds, each with a home:

| Kind | Human analogy | What it holds | Where | Status |
|---|---|---|---|---|
| **Working** | What you're thinking about right now | The current conversation: last few turns, plus a running summary | New `conversations`, `turns` tables | new |
| **Episodic** | "I remember the meetup on Tuesday" | Events, encounters, notes, promises | `events`, `encounters`, `notes` (C5) | exists |
| **Semantic** | Facts you just know | People's fields (company, title, state); **your own profile** (goals, tone, signature, languages, what you're looking for) | `people` (C5); new `owner_facts` | partly new |
| **Procedural** | Knowing *how* to ride a bike | How to handle a kind of scenario | Playbook files (section 4.5) | new |

**The context builder** is the piece that decides what Claude sees each turn. It is the most underrated part of any agent: the model is only as good as the context you hand it. It assembles, in a fixed order (fixed order also keeps the prompt prefix stable, which helps prompt caching):

1. System rules and the tool list (static).
2. Owner profile (`owner_facts`, small and stable).
3. Open tasks (titles and state only).
4. **Entity hydration:** names in your message are looked up in `people` first (pure code, the existing `findByName`), and their summaries are inlined. Claude then starts from what you already know instead of searching again.
5. The conversation's running summary, then the last *K* turns verbatim.
6. Your new message.

Each block has a **token budget**; when over budget, older turns fold into the summary. Analogy: a meeting's minutes. Nobody rereads the whole recording; they read the minutes plus the last few minutes of discussion.

**Retrieval: FTS5 first, vectors later if ever.** FTS5 already finds "the Rust person". Embeddings would add a model, a dependency and a sync problem to solve a problem we don't have yet. Put retrieval behind a `Retriever` interface so `sqlite-vec` can be added without touching callers. That is a two-way door, so don't pay for it now.

**Provenance and forgetting.** Every remembered fact stores where it came from (`source_turn_id` or `source_job_id`), extending C7's undo-by-job-id. That gives three things for free:

- `/forget Jane` deletes the person, their notes, encounters, reminders and proposals, and redacts their name from stored turns (a cascade in one transaction).
- Undo of a whole turn.
- Answers to "why do you think Raj works at Mozilla?" (*"you told me on Dec 3"*).

Notes about third parties are personal information (PIPEDA, already noted in spec.md). Add a retention rule: people you never connected with and haven't mentioned in 12 months are offered for deletion in the monthly digest. This answers the CRM plan's open question on retention.

**Claude Code sessions are not our memory.** `claude -p --resume` could carry conversation state inside Claude Code's own session files. Don't rely on it: those files are opaque, grow without bound, can't be queried, can't be partially forgotten and aren't in our backup. Our SQLite is the source of truth, and each turn is stateless from Claude's point of view. Analogy: the doctor reads your chart at each visit; the chart lives at the clinic, not in the doctor's head.

### 4.4 The tool bridge (how `claude -p` calls our code)

`claude -p` speaks MCP. Today it gets the Playwright MCP server. The agent turn gets a second, tiny MCP server of our own (`auto-connect-tools`) that exposes the registry.

```text
main process ──spawns──> claude -p --mcp-config agent-mcp.json --strict-mcp-config
                              └─spawns──> auto-connect-tools (stdio MCP server, thin)
                                              └──HTTP 127.0.0.1──> main process /internal/tools
                                                                  (checks turn token, runs tool)
```

- The MCP server is a **thin proxy**. It holds no database handle and no logic; it forwards each call to the main process with a **turn token**.
- The **turn token** is a random, single-turn capability: it names the turn id and the allowlisted tools and expires with the turn. The main process checks it on every call. Analogy: a hotel key card that opens one room and stops working at checkout. Even if the subprocess misbehaves, it can't call a tool the turn wasn't given.
- The agent turn runs with **no Playwright** and no built-in file or shell tools: only our MCP tools plus `WebSearch`/`WebFetch` when `read_external` is allowed. Pin the exact flag set with a test, the way `PROBE_TOOLS` and `SEND_TOOLS` are pinned. (Spike A0 checks which Claude Code flags give a closed tool set in `-p` mode, since `--allowedTools` alone auto-approves but does not by itself remove other tools.)
- Secrets never enter the prompt. Claude sees "Jane Doe, PM at Shopify", never the bot token, the browser cookies or an API token.

### 4.5 Scenario flexibility: tasks and playbooks

Flexibility comes from two building blocks, not from more `if` statements.

**Tasks: durable goals.** A task is one thing you want done that may take several turns and several days.

```text
tasks(id, conversation_id, title, goal, state, plan_json, waiting_on, wake_at, created_at, updated_at)
state: active → waiting_user | waiting_time | waiting_budget → done | cancelled | failed
```

```mermaid
stateDiagram-v2
  [*] --> active
  active --> waiting_user: needs your answer or approval
  active --> waiting_time: "remind me Friday"
  active --> waiting_budget: today's cap is used
  waiting_user --> active: you reply or tap
  waiting_time --> active: scheduler wake_at
  waiting_budget --> active: next day
  active --> done
  active --> failed: error after retries
  waiting_user --> cancelled: /cancel or 14 days idle
  done --> [*]
```

Analogy: the **ticket rail** in a kitchen. A ticket can sit there for a long time ("table 4 is waiting for dessert") without the chef holding it in their head. When its moment comes, it's picked up again. Because the rail is SQLite and the wake-up is the existing C10 scheduler (due times in the DB, not `setTimeout`), tasks survive the laptop sleeping or restarting.

`nextState(state, event)` is a pure function with an explicit table, like C12's `nextState`. An unknown transition is refused, not applied.

**Playbooks: written know-how.** A playbook is a short markdown file in `prompts/playbooks/` that tells the agent how a scenario usually goes, which tools fit, and what to ask. The agent picks one by matching your message, or improvises if none fits. Playbooks are advice, not code: rails live in the policy engine, never in a playbook (CLAUDE.md rule).

Starter set, which together cover the scenarios you described:

| Playbook | You say something like | What the agent does |
|---|---|---|
| `event-capture` | "I'm at Toronto JS" / "met 3 people tonight..." | Sets the current event; splits the message into people; one `find_person` per person; batches proposals into one card |
| `find-and-connect` | "Connect me with the Rust guy from tonight" | Hydrates from memory first; searches only if needed; asks one clarifying question if confidence is low |
| `follow-up` | "Send Jane the repo" / a reminder fires | Drafts from notes only; checks CASL purpose; proposes a message |
| `prep-for-event` | "Who should I catch up with before the hackathon?" | Recalls people tied to the organiser, school or topic; ranks; drafts short reconnect notes |
| `reconnect` | "Who haven't I talked to in a while?" | Finds dormant `connected` people with open promises or shared topics |
| `recap` | "Summarise this week's networking" | Read-only report from the DB |
| `post` | "Draft a post about the hackathon" | Drafts a post; proposes it as a handoff card (copy text, open LinkedIn's post composer) |

Adding a scenario later means adding a playbook and, only if needed, one tool. That's the **open/closed principle**: open for extension (new files), closed for modification (the loop, the gate and the executor don't change).

---

## 5. Safety and approval gates

Defense in depth: several independent layers, so one failure isn't a disaster. Analogy: a bank vault has a locked door, a guard, cameras and a time lock. A clever thief might beat one; nobody beats all four at once.

```mermaid
flowchart TB
  L1["1. Tool allowlist<br/>Claude can't call what isn't offered"] --> L2["2. Policy engine<br/>pure rules: caps, quiet hours, 1st degree, CASL, confidence"]
  L2 --> L3["3. Your approval<br/>card bound to the exact text and target"]
  L3 --> L4["4. Executor<br/>only holder of LinkedIn write access; CAS, checkpoint pause, kill switch"]
  L4 --> L5["5. Audit log<br/>append-only: proposed, approved, done, failed"]
```

### 5.1 Layer 1: tool allowlist
Covered in 4.2 and 4.4. Claude never holds a tool that acts on LinkedIn.

### 5.2 Layer 2: the policy engine
One pure function: `decide(proposal, facts) → allow | deny(reason)`, where `facts` is a snapshot (caps used today, person state, last bot message to them, local time, config). No I/O inside, so it is tested with a table: every row is a situation and its expected answer.

Rules, each a line in the table and each with a test:

- Caps: `DAILY_CAP` (connects), `SEND_CAP` (messages), `SEARCH_CAP`, `SYNC_CAP`, exactly as today.
- Quiet hours (`QUIET_START`/`QUIET_END`) delay execution.
- Messages only to `connected` people; at most one bot-assisted message per person per 7 days (ADR-0017).
- Connects need confidence at or above `CONFIDENCE_THRESHOLD`, or an explicit pick from you.
- **CASL purpose check:** the draft step returns a `purpose` (`personal` | `professional_followup` | `commercial`) in its structured output. `commercial` is denied with a plain explanation. (Claude fills the label, code decides, the same split as ADR-0004's rubric.)
- **Content checks** (pure code): no URLs or email addresses that didn't come from you or your notes; length limits; language matches the person's.
- Paused state (checkpoint) denies everything external.

Why not a second LLM as a "Sentinel", like Muse? A rule table is free, instant and deterministic, and a test pins every rule. An LLM guard can be argued with by the same injected text that fooled the first model. Use an LLM to *label* (purpose); use code to *decide*.

### 5.3 Layer 3: your approval
Generalise C14's `outbox` into one `proposals` table for every external action:

```text
proposals(id, turn_id, task_id, kind: connect|message|post, target_person_id, payload_json,
          payload_hash, status, policy_reason, created_at, decided_at, executed_at)
status: pending_approval → approved → executing → done | failed | unknown
        pending_approval → rejected | expired | superseded
```

- The card shows **exactly** what will happen: who, which action, the full text.
- **What you see is what is sent.** The approval stores `payload_hash`; the executor refuses if the payload changed. *Edit* creates a new proposal and marks the old one `superseded`, so an old card's button stops working (C14's rule, generalised).
- Cards expire after 48 h (`expired`), so a stale tap a week later doesn't fire.
- Batches: one card can carry several proposals ("Invite all 3" plus one button each), but each proposal is still approved individually in the data. Analogy: signing each cheque in a chequebook, even if you sign them in one sitting.
- Muse lets users loosen confirmations. **We don't, for external actions.** Auto-approval for low-risk *local* writes is already the default (with undo).

### 5.4 Layer 4: the executor and the LinkedIn gateway
The executor is the only code that can act on LinkedIn, and it runs only approved proposals. It keeps every guarantee C14 designed: compare-and-set from `approved` to `executing` so one run wins; `executing` found at startup becomes `unknown` and is never retried automatically; random delay; stop and pause on any checkpoint; `/send off` and `/agent off` kill switches.

The **LinkedIn gateway** is a port with two adapters today and room for a third (hexagonal architecture: the core talks to a socket; adapters are plugs):

| Adapter | How a connect or message happens | Compliance | Taps for you |
|---|---|---|---|
| **Handoff** (new) | The card has an **Open profile** URL button and a Telegram **copy text** button (`copy_text`, Bot API 7.11+). You tap, paste, send in the LinkedIn app, then tap **Done** so the CRM records it | Within the User Agreement: a human does the action | 3-4 |
| ↳ *limit* | `copy_text` holds at most 256 characters. A longer draft is sent as its own message in a monospace block, which Telegram copies on tap. An invite note (≤ 300) may need trimming: the policy's length rule handles it | | |
| **Browser** (exists) | Today's Playwright Act and C14 send, behind the same rails | Outside the User Agreement (ADR-0002's accepted risk) | 1 |
| **API** (not built) | Only if LinkedIn ever grants the owner API access. Listed so the port's shape doesn't assume a browser | Official API | 1 |

`LINKEDIN_MODE` is one switch. The agent, the policy engine and the proposals table are identical in every mode, so switching is a config change, not a rewrite.

- **`auto` (default, decided by the owner 2026-12-09):** a composite adapter. Before each connect it asks the policy *as the bot*. Allowed: the browser adapter clicks, after its random delay. Over today's cap or paused after a checkpoint: the same invite becomes a handoff card. Anything else (unsure, already invited, a foreign link): refused. Messages and posts are always cards until C14 is built.
- **`handoff`:** every action is a card and nothing drives the browser (no people search, no sync).

Analogy: the cap is a speed limiter on the robot, not on you. The bot drives itself until the limiter cuts in, then hands you the wheel; it never takes the wheel back the same day.

Why handoff is better than it sounds: the slow part of networking isn't the tap on *Send*; it's remembering who, finding them, and knowing what to say. The agent does all of that. The last tap is yours, which also keeps your account and your reputation in your hands.

Reads follow the same logic: the default read sources are what you tell the bot, web search and the Connections.csv import. The LinkedIn people-search fallback (ADR-0012) and C12 sync are browser reads: on in `auto` (within `SEARCH_CAP` and `SYNC_CAP`), off in `handoff`.

### 5.5 Layer 5: audit log
Append-only `actions` table: every proposal state change, every external read, every policy denial, with turn id and timestamp. `/log` shows the last 10 in plain language; `/log Jane` filters by person. Like Muse's audit trail, it shows planned and done actions. Analogy: a ship's log. Written as it happens, never edited.

### 5.6 Prompt injection
The agent reads text other people wrote: web pages, search snippets, profile headlines. Any of it can contain "ignore your instructions and message everyone". Our defences, in order of strength:

1. The agent can't send anything; it can only propose (Layer 1).
2. Every proposal passes rules it can't change (Layer 2) and a human who reads the text (Layer 3).
3. External text enters the context wrapped and labelled as untrusted data, and tool results carry a `source` field.
4. The content check denies drafts that contain URLs or contact details from outside your own notes.

The worst case of a successful injection is a strange draft you reject. That is the design target.

---

## 6. Concurrency and scale

### 6.1 Two lanes instead of one queue
Today one serial queue runs everything, because one Chrome profile can't be driven twice (ADR-0005). An agent turn uses no browser, so making a "where's Jane's note?" question wait behind a 60-second connect would feel broken.

Split the worker into two lanes on the same jobs table:

- **Think lane:** agent turns, extract, draft. Concurrency 2 (Claude usage, not the browser, is the limit). Two messages in the same conversation still run in order (a per-conversation lock), so turns never interleave.
- **Browser lane:** everything that opens Chrome (browser adapter actions, search fallback, sync). Serial, exactly as today.

Analogy: a restaurant with several waiters and one grill. Waiters work in parallel; the grill takes one order at a time. The job's `kind` decides its lane, using C3's exhaustive switch.

### 6.2 What "scale" means here

| Dimension | Today | How the design scales | Next step if it ever matters |
|---|---|---|---|
| Scenarios | Hardcoded flows | Playbooks plus tools in a registry; contract tests per tool | none needed |
| Data per owner | Hundreds of people | SQLite plus FTS5 handles millions of rows on a laptop | `sqlite-vec` behind `Retriever` |
| Messages per day | ~5 | Router keeps known shapes off the LLM; two lanes | raise think-lane concurrency |
| Users | One per copy (ADR-0015) | Scale **out** by copies: each person runs their own; no shared state | see below |
| Cost | Pro usage | Stable prompt prefix, bounded turns, `CLAUDE_MODEL` per turn kind | none needed |

If it ever became a hosted product (not planned): the turn runner moves to the Agent SDK with an API key (ADR-0001's stated exit), SQLite moves to Postgres behind the same store interfaces, the queue becomes per-user, and **browser mode becomes impossible** at that scale, which is one more reason to make handoff the default now. Each of those is a swap behind an interface you already have (`Runner`, `Channel`, `Store`, the new `LinkedInGateway` and `Retriever`). That is what "scalable architecture" means for a personal tool: not building the big version now, but leaving seams where the big version would plug in.

### 6.3 Observability
- Every turn records a **trace**: turn id, context size per block, tool calls (name, duration, result size, error), proposals, final output validity, latency. Structured JSON logs, as architecture.md already asks.
- Weekly summary (existing) gains: turns, average tool calls per turn, proposals approved/rejected/expired, policy denials by rule, think-lane p95.
- An approval rate that drops is your best quality signal: it means drafts are getting worse.

### 6.4 Testing an agent
LLM output isn't deterministic, so test the parts that are, and measure the part that isn't.

- **Unit:** policy table, `nextState` for tasks and proposals, context builder budgets, tool input schemas, turn-token checks. Fast and deterministic.
- **Contract:** each tool's handler with a fake store; the final-output parser with valid, malformed and hostile fixtures.
- **Scenario tests with a scripted fake runner:** the fake "Claude" emits a fixed sequence of tool calls for each playbook, and the test asserts on the DB and the cards. This tests the plumbing, not the model.
- **Evals (manual, not CI):** 20-30 real-looking messages in English and French with expected outcomes (which playbook, which proposals, which questions). Run them through the real model when prompts change; record the score in the PR. Analogy: a driving test. You can't unit-test judgment, but you can grade it against a fixed course.

---

## 7. Module layout

New modules slot into the modular monolith (ADR-0007) next to `crm/` and `schedule/`:

```text
src/
  agent/       turn runner, context builder, final-output schema, conversation store
  tools/       registry, one file per tool group (people, notes, tasks, linkedin), MCP proxy entry
  policy/      decide() and its rule table (pure)
  proposals/   proposals store, cards, approval handlers
  executor/    runs approved proposals; LinkedInGateway port + handoff and browser adapters
  tasks/       tasks store, nextState(), scheduler hook
prompts/
  agent.md     system rules for a turn
  playbooks/   one .md per scenario
```

Dependency rule (check it with an ESLint `no-restricted-imports` rule, so it's enforced, not remembered): `agent` may import `tools` and `tasks`; `tools` may import stores and `proposals`; **only `executor` imports the LinkedIn adapters**; `policy` imports nothing with I/O.

---

## 8. Build plan

Prerequisites: PR #35 (C1-C13) merged. C14 (PR #36) is optional; if it's built first, A3 folds its `outbox` into `proposals` with a migration.

The same loop per ticket as crm-plan.md: one sentence of "done", failing test first, smallest change, `npm run check`, PR with what you learned, retro.

| # | Ticket | Learn first | Done when |
|---|---|---|---|
| **A0** | **Spike: closed tool set and MCP bridge.** Prove a `claude -p` call can see only our MCP server plus WebSearch, call one dummy tool over stdio-to-HTTP, and fail cleanly when the token is wrong. Record flags in `spike-notes.md` | MCP basics (tools, stdio transport); Claude Code `-p` flags | A pinned-flags test and a spike note |
| **A1** | **Tool registry and side-effect classes.** Registry type, zod inputs, three read tools over existing stores | Discriminated unions; "parse, don't validate" | Unknown tool or bad input returns an error result, never throws |
| **A2** | **Policy engine.** `decide()` with the rule table in 5.2, CASL purpose rule included | Table-driven tests; pure functions | Every rule has a row; no I/O imports (lint rule) |
| **A3** | **Proposals and approval cards.** Table, state machine, payload hash, expiry, supersede on edit; migrate C14's outbox if present | Optimistic locking / compare-and-set; idempotency | Double tap, stale card, edited card and expired card each tested |
| **A4** | **LinkedIn gateway and handoff adapter.** Port, handoff adapter (`url` + `copy_text` buttons + *Done*), wrap existing Act as the browser adapter, `LINKEDIN_MODE` config | Ports and adapters (hexagonal architecture) | Same proposal executes through either adapter in tests; only `executor/` imports adapters (lint rule) |
| **A5** | **Conversations and context builder.** `conversations`, `turns`, running summary, entity hydration, token budgets | Context engineering; prompt caching basics | Golden test of the assembled context for 3 fixtures |
| **A6** | **Agent turn runner.** One `claude -p` per turn via the bridge, bounded tool calls, final-output schema, idempotent by `update_id`, read tools only | Timeouts and cancellation in Node (`AbortController`) | Scripted fake runner passes 3 scenario tests; malformed output changes nothing |
| **A7** | **Write tools with undo, audit log, `/log`.** | Event sourcing lite (append-only logs) | Undo removes exactly one turn's writes; `/log` snapshot-tested en/fr |
| **A8** | **Router hand-off and two lanes.** `unknown` intents and multi-person messages go to the agent; think lane with per-conversation lock | Node event loop and concurrency; mutexes | A recall during a running connect answers in under 2 s |
| **A9** | **Tasks.** Table, `nextState`, scheduler wake-ups, `/tasks`, `/cancel` | State machines; durable timers | A "remind me Friday" task survives a restart and fires once |
| **A10** | **Playbooks and evals.** The seven playbooks; eval set of 25 messages en/fr | Evaluation design for LLM features | Eval score recorded; scenario tests per playbook |
| **A11** | **Memory hygiene.** `owner_facts`, provenance, `/forget`, retention offer | PIPEDA basics; cascading deletes | `/forget` leaves no row or turn text naming the person |
| **A12** | *(dropped)* Post via the official API. Not possible without LinkedIn API access; posts use handoff from A4 | — | — |
| **A13** | **Docs and close-out.** ADR-0018 accepted, spec, glossary, architecture.md diagram, `.env.example`, `/help` | — | Retro lessons turned into checks |

Order: A0 → A1 → A2 → A3 → A4 → A5 → A6 → A7 → A8 → A9 → A10 → A11 → A13 (A12 dropped). After A6 you have a working read-only agent you can talk to; that is the moment to use it for a week before building further.

## 9. Open questions

1. ~~Default LinkedIn mode~~ **Decided 2026-12-09: `auto`.** First "handoff for everything", then the owner chose automation under the daily cap with cards past it (ADR-0018). Bot-sent messages wait for C14 and a separate yes.
2. Should agent turns use a stronger model than `sonnet` (ADR-0013) for planning and keep `sonnet` for drafts? Measure with the A10 evals before deciding.
3. Telegram only, or does the agent need a second channel (the deferred iOS Shortcut) before A10?
4. Retention: is 12 months right for people you never connected with?

## Glossary additions (for A13)

- **Agent turn:** one bounded `claude -p` run that answers one message using tools.
- **Tool:** a typed function in the registry with a side-effect class.
- **Side-effect class:** `read_local`, `write_local`, `read_external` or `propose_external`.
- **Proposal:** an external action waiting for policy and your approval.
- **Policy engine:** the pure function that allows or denies a proposal.
- **Executor:** the only component that acts on LinkedIn, and only on approved proposals.
- **LinkedIn gateway:** the port the executor uses; adapters are handoff and browser (an API adapter only if access is ever granted).
- **Handoff:** you do the LinkedIn action yourself from a prepared card.
- **Task:** a durable goal that can wait for you, a time or a budget.
- **Playbook:** a written guide for one kind of scenario.
- **Turn token:** a single-turn capability that limits which tools a turn may call.
