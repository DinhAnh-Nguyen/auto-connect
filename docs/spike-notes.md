# T2 spike notes

_Fill in while running `spike-runbook.md`. Facts only; mark guesses as guesses._

## Environment
- Host: **Windows 11 laptop** (spike moved off the VM by choice; the VM comes in T8). x86_64.
- Node v22.18.0; @playwright/mcp 0.0.86; Playwright Chromium build 1255.

## Claude login
- Same Pro login as the interactive Claude Code on this laptop (no separate login needed).
- Survives reboot? (y/n):

## Playwright MCP config
- Exact `claude mcp add` command that worked:
  `claude mcp add playwright --scope local -- npx -y @playwright/mcp@latest --executable-path <ms-playwright>/chromium-1255/chrome-win64/chrome.exe --user-data-dir <repo>/.browser-profile --headless`
- `--browser` only accepts chrome|firefox|webkit|msedge (system browsers). Chrome is not installed, so we use `--executable-path` with the bundled Chromium instead, which is the same approach the VM will need.
- Headless works with the logged-in profile? (y/n): yes. 2026-12-07, after re-registering with `--headless` appended: logged in, final URL `/feed/`, title "Feed | LinkedIn", 12.8 s (18 s wall), no clicks.

## LinkedIn login persistence
- Method used (VNC / other):
- Still logged in after 24 h? (y/n): pending. 2026-12-07 check via `claude -p` + Playwright MCP: logged in = yes, title "Feed | LinkedIn", stayed on `/feed/` (no authwall), 14.7 s (22 s wall), no clicks.

## Resolve
- Query used (name redacted ok): "M. B., student, met at SAIT (Calgary)", WebSearch only.
- Right person ranked #1? Candidates returned: no. 1 candidate (a namesake profile URL, a fintech worker, not a SAIT student). Claude marked it a weak match and returned needs_confirmation itself. Web search finds little on ordinary students.
- Time / tokens: 15.5 s (21 s wall), ~$0.35, 414 output tokens.

## Act: Connect flow
- Where the Connect button was (main / under More): main button (2nd-degree profile, 2026-12-07). Earlier, the 1st-degree target (SAIT student, given by URL) was already 1st-degree: "· 1st" badge, buttons Message + More, no Connect. Claude detected it and stopped without clicking (35 s random delay first).
- Dialog steps seen ("Add a note" / "Send without a note" / email prompt): Connect opened a dialog titled "Add a note to your invitation?" (Add a note / Send without a note / Dismiss). After "Send without a note" the dialog closed, with no email prompt. The button became "Pending" (aria: "Pending, click to withdraw invitation sent to …").
- Final state reported vs. seen on phone: run 1, "already connected", matched the page. Run 2, "Pending": confirmed on phone under My Network → Sent (2026-12-07).
- Time / tokens: run 1 22.7 s, ~$0.42; run 2 (real connect) 45.4 s (51 s wall), ~$0.50.

## Checkpoints
- Any seen? What did the page look like (URL, title, text)? None in the 3 runs on 2026-12-07.

## Surprises / open questions
- Resolving with WebSearch alone failed for a student: it returned one wrong namesake (correctly flagged needs_confirmation). Open question: should resolve search inside logged-in LinkedIn, or should the user supply a URL? (Added to spec.)
- Act correctly detected "already connected" (1st badge) and stopped without clicking. Keep that check in the act prompt.
- Playwright MCP saves screenshots wherever it likes (`.playwright-mcp/` or the repo root). `.playwright-mcp/` is now gitignored. T6 should set an explicit output dir.

## Decisions → ADRs
- None new. Using `--executable-path` with bundled Chromium is a setup detail (recorded above), not an ADR.

## C12 spike: Sent invitations page (to do by hand, in the bot's browser profile)
- Page URL today (the code assumes `https://www.linkedin.com/mynetwork/invitation-manager/sent/`):
- How many invites the first page shows without scrolling:
- Whether an invite the other person ignored stays on the list (if it disappears, "missing" means "accepted or ignored"):

Until this is filled in, keep SYNC_CAP=0.

## A0: closed tool set for agent turns (2026-12-09)

Goal: a `claude -p` agent turn sees only our MCP tools (plus WebSearch/WebFetch when the turn allows them), calls them through the bridge, and a wrong token is refused.

Flags (pinned in `src/agent/mcp-bridge.test.ts`): `--tools ""` (or `"WebSearch,WebFetch"`) removes every other built-in tool; `--strict-mcp-config --mcp-config <per-turn file>` loads only our server; `--allowedTools mcp__ac__*` auto-approves it; `--no-session-persistence` keeps no session files; `--disable-slash-commands`. Checked against `claude --help` on Claude Code 2.1.341.

What is proven in CI without Claude: the real stdio proxy (`src/agent/mcp-server.ts`, started exactly as the per-turn config starts it) handshakes, lists and calls a tool through the bridge; wrong, expired and revoked tokens are refused; a turn stops after 12 calls.

**Still to run on the owner's laptop** (needs a signed-in Claude): `npm run agent:spike`. It makes one small haiku call and prints three OK/FAIL lines: wrong token refused, ping called through the bridge, no tools besides ours. Record the result here.

Gotcha: `claude -p` waits about 3 s for piped stdin when started from Node; the turn runner closes stdin at once.
