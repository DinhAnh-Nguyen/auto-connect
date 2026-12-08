# Handoff plan: anyone can run their own auto-connect

Status: folded into [ADR-0015](adr/0015-laptop-only-self-hosting.md), [handoff.md](handoff.md), [agent-setup.md](agent-setup.md), the spec and the tickets. Kept as the record of the plan. Agreed in a grilling session on 2026-12-07. Input for `/mattpocock-skills:to-spec`. Covers T8 (#9) and replaces its VM part.

## Goal

Anyone who can paste commands into a terminal can run **their own copy** of auto-connect on **their own Windows or Mac laptop** in about 20 minutes, using only Telegram.

**The first thing a new user does is open Claude Code and say: "Set up auto-connect for me."** Their Claude does every step it can and stops only for the few steps a person has to do. The step-by-step guide is the fallback for people setting up by hand.

This message must be impossible to miss:
- It is the **first line under the title** in `README.md`, in a callout box.
- It is the **first section** of `docs/handoff.md`.
- It is in `AGENTS.md` / `CLAUDE.md`, so a user's Claude finds `docs/agent-setup.md` right away.
- It also appears in the README's "Run it" section and is printed by `npm run setup --help`.

## Who and where

- **Users:** tech-comfortable non-developers. They can paste commands but don't know Node or git.
- **Accounts:** each person uses their own Claude Pro or Max plan (any subscription that includes Claude Code), their own LinkedIn account and their own Telegram bot. A bot never acts for anyone but its owner. Your bot already ignores every chat except `TELEGRAM_OWNER_CHAT_ID`.
- **Where it runs:** only on the person's own laptop, Windows or Mac. Linux probably works but isn't promised.
- **Out of scope:**
  - Cloud VM: too much for a small personal project.
  - iOS Shortcut: T9 is deferred, so Telegram is the only channel.
  - Docker.
  - Desktop installers.

## The two ways to set up

### 1. Agent-driven (the main path): "Set up auto-connect for me."

The user's Claude reads `docs/agent-setup.md` and runs everything except the steps only a person can do:

| Step | Who |
|---|---|
| Install Node 22+ and Git (winget / brew) | Claude runs it; **the person approves** any admin or password prompt |
| Clone the repo, `npm install` | Claude |
| Check Claude uses a subscription login with no API key | Claude (`npm run setup` checks) |
| Log in to Claude | **The person**, only if they aren't already |
| Create a Telegram bot with @BotFather and paste the token | **The person**: there's no API for creating bots |
| Send the new bot one message (so setup reads the chat ID) | **The person** |
| Log in to LinkedIn in the window setup opens (including 2FA) | **The person** |
| Write `.env`, generate a random `AUTH_TOKEN`, register Playwright, set up auto-start | Claude |
| `npm run doctor`, fixing anything it reports | Claude |

- `npm run setup` has a **non-interactive mode**: `--telegram-token <t>`, `--autostart yes|no`, `--yes`.
- Output is **plain and parseable**, one line per step:
  - `OK <step>`
  - `NEED_HUMAN <step>: <one-line instruction to pass on>`
  - `FAIL <step>: <plain-English fix>`
- At each `NEED_HUMAN`, Claude relays the exact instruction, for example "Open Telegram, message @BotFather, send /newbot, then paste the token here". It then waits until the script detects the step is done.
- **Safety:** setup never sends a real connection request, never searches LinkedIn and never clicks anything there. The LinkedIn check only confirms the browser is logged in. The first real request is the person's own choice, from their phone.

### 2. By hand: `docs/handoff.md`

Same script, run interactively (`npm run setup` asks the questions). Both paths share one script, so they can't drift apart.

## Scripts (`npm run …`)

All are cross-platform Node scripts, tested.

- **`setup`:**
  - checks Node, Git and Claude Code are installed
  - checks Claude uses a subscription login with no API key
  - verifies the Telegram token with Telegram and reads the chat ID automatically after the person messages the bot
  - opens a visible LinkedIn login window with the bot's own browser profile and detects success, including 2FA
  - generates a random `AUTH_TOKEN`
  - keeps safe defaults (`DAILY_CAP=5`, `SEARCH_CAP=15`) without asking
  - offers auto-start at login, on by default
  - finishes with the `doctor` checks and a "✅ auto-connect is ready" Telegram message
- **`doctor`:** re-runs every check, read-only:
  - Claude subscription, `claude -p` answers
  - Playwright opens LinkedIn while logged in, without clicking
  - Telegram can send
  - the bot answers on `/healthz`

  Each failure prints one plain-English fix.
- **`start` / `stop` / `status`:** control the bot. `status` uses `/healthz`.
- **Auto-start at login:** Task Scheduler on Windows, launchd on Mac. No Claude Code session needed. Requests sent while the laptop was off are handled when it comes back, within Telegram's 24-hour window.
- **`update`:** `git pull`, then `npm ci`, then restart.
- **`reset`:**
  - options: `--linkedin` (logs out of LinkedIn and wipes the browser profile), `--data` (job database and met log), `--all` (everything, including `.env` and auto-start)
  - always asks for confirmation
  - never touches the Claude login; the guide explains Claude's `/logout`

## Bot changes

- **Playwright comes from the repo's own MCP config:** `claude -p --mcp-config <repo>/config/playwright.mcp.json --strict-mcp-config`. Nothing is added to the user's global Claude settings, and uninstalling means deleting the folder. Verify the flags.
- **New Telegram commands:**
  - `/resume`: un-pause after a checkpoint. It replaces `POST /v1/resume`, which non-developers can't use.
  - `/status`: paused or running, today's connections and searches against the caps, and how many jobs are queued.
  - `/help`: example requests.
- **Every pause sends a Telegram message saying how to fix it:**
  - LinkedIn checkpoint (already urgent)
  - Claude logged out: "On your laptop, open a terminal, run `claude`, then `/login`. Then send /resume."
  - Usage limit
- **HTTP API:** kept, but it only answers on the laptop itself (`127.0.0.1`), with `HOST=0.0.0.0` as an advanced option. The guide doesn't mention it. Doctor and status use `/healthz`.

## The guide: `docs/handoff.md`

Linked at the top of the README. Every step shows **what you should see** and a **"⚠️ If you see X instead"** box. Separate Windows and Mac steps where they differ.

0. **Fastest way:** open Claude Code in an empty folder and say **"Set up auto-connect for me."** It will ask you to do 3–5 small things: approve installs, create a Telegram bot, message it, log in to LinkedIn. The rest of this guide is for setting up by hand or if something goes wrong.
1. **What this is**: 30 seconds, plus the LinkedIn terms-of-service warning and what data stays on your computer.
2. **What you need**: a Windows or Mac laptop, a Claude Pro or Max plan, a LinkedIn account, Telegram on your phone, about 20 minutes.
3. **Install the tools**: Node, Git and Claude Code, with a check after each.
4. **Log in to Claude** and confirm it's your subscription, not an API key.
5. **Get the bot**: clone, then `npm run setup`.
6. **Create your Telegram bot**: @BotFather, with screenshots.
7. **Log in to LinkedIn** in the window setup opens, including 2FA and "unusual login".
8. **First test**: send a request, then what each reply means.
9. **Everyday use**:
   - how to phrase requests
   - notes: draft, edit, Send this, Send without note
   - confirming candidates and the daily cap
   - **turning off, sleeping or closing the laptop lid pauses the bot.** Messages sent meanwhile are handled when it wakes, within 24 hours.
10. **When something goes wrong**: one entry per bot message (checkpoint and `/resume`, cap reached, Claude logged out, usage limit, can't find someone), plus `npm run doctor`.
11. **Update, stop, reset, uninstall.**
12. **FAQ:**
    - Can friends use my bot? No: they set up their own.
    - Does it cost money? No, beyond your Claude plan.
    - Is my data shared? No: it stays on your laptop.
    - What happens when my laptop is off?

## Docs cleanup

- Spec: T9 marked "deferred: Telegram is the only channel for now". The Shortcut flow is removed from the main flow.
- README: drop T9 from next steps, and add the "Set up auto-connect for me." callout as the first line.
- `docs/tickets/README.md`: T8 rewritten as laptop-only with no VM, T9 marked deferred.

## Testing

- Unit tests for each script's logic: output lines, checks and reset choices, with fakes. No network.
- Claude runs the Windows flow end to end in a clean folder with a fresh browser profile.
- A Mac user does one real walkthrough before it's called done. The guide records "Mac tested by: …".
- Agent path: a fresh Claude Code session in an empty folder, given only "Set up auto-connect for me.", reaches "✅ auto-connect is ready". It stops only at the person-only steps.

## Delivery

`/clear`, then `/mattpocock-skills:to-spec` from this file, then `/to-tickets`, then `/implement-spec`. That gives one integration branch and one PR.
