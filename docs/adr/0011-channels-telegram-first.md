# 0011: Channels behind one interface, Telegram first

**Status:** accepted (supersedes ADR-0006) · **Door:** two-way

**Context:** Asking the agent by chat ("connect with Jane Doe, PM at Shopify, met at Toronto JS") is a better front door than a Shortcut plus separate pushes, and it is the pattern messaging assistants use. iMessage has no public API: it needs an always-on Mac relay or Apple Messages for Business (registered company). Neither fits this project, so iMessage is out for now.

**Decision:** Add a `Channel` interface with two directions: an inbound message becomes a job (the same path as `POST /v1/connect`), and a job status becomes a reply in the same chat. The first adapter is a Telegram bot using the official Bot API with long polling, so no inbound port is needed. `needs_confirmation` replies carry up to 3 inline buttons, one per candidate. Tapping one runs confirm, which skips Resolve but keeps dedupe, the cap, the delay and the checkpoint check. A checkpoint sends an urgent reply and pauses the queue. Only the owner's chat id (in `.env`) is accepted, and every other chat is ignored. Replies are in English or French, matching the language of the request.

**Consequences:** ntfy and the confirm Shortcut are no longer required. The HTTP API stays for scripts and the optional iOS Shortcut. Adding a channel (Signal, or iMessage later via a Mac relay) means writing one adapter. The bot token and chat id are secrets in `.env`.
