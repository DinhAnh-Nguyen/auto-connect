# Spec v0 (draft — refine in first CLI session)

## Goal
From a phone, with zero taps after speaking, Claude finds a person I met and sends them a LinkedIn connection request. It also saves them as a contact.

## Flow
1. **Capture.** I tell the iOS Shortcut a name, company and context (by voice, text, or a shared screenshot later).
2. **Request.** The Shortcut sends `POST /connect` with a bearer token and `{ "query": "...", "note"?: "..." }`.
3. **Resolve.** The server runs `claude -p` with the resolve prompt. Claude uses web search to find candidates and scores how confident it is in each.
4. **Act.**
   - If confidence is at or above the threshold and today's cap isn't used up, Claude uses Playwright MCP to open the profile and click Connect (adding a note if one was given).
   - Otherwise it returns `needs_confirmation` with the top 3 candidates.
5. **Respond.** The server returns `{ status, person: {name, title, company, linkedinUrl}, candidates? }`.
6. **Save.** The Shortcut adds the contact with a note ("met at X, <date>") and shows the result.

## Statuses
`connected` | `already_connected` | `pending` | `needs_confirmation` | `checkpoint` (LinkedIn verification hit) | `cap_reached` | `error`

## Non-goals (v0)
- Supporting more than one user per server
- Platforms other than LinkedIn
- An Android app

## Constraints
- Free: Oracle Cloud always-free VM, Claude Code signed in with Pro, Playwright with a persistent Chrome profile.
- Safety rails: `DAILY_CAP` (default 5), a random 20–90 s delay before acting, stop on checkpoint.
- The endpoint is protected by `AUTH_TOKEN` and served over HTTPS (Caddy or a Cloudflare tunnel).

## Open questions (grill these)
- How should `CONFIDENCE_THRESHOLD` be set and tested deterministically?
- Should the endpoint wait for Claude to finish (synchronous), or respond right away and push the result later (async)? The Shortcut times out after about 60 s.
- Where is the log of people I've met stored (SQLite? JSONL)?
- How do I confirm a `needs_confirmation` result? (A second Shortcut call with the chosen URL?)
