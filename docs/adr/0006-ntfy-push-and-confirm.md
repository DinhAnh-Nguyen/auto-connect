# 0006: ntfy for push, with action buttons for confirm

**Status:** superseded by ADR-0011 · **Door:** two-way

**Context:** Async results need a free way to reach an iPhone, and `needs_confirmation` needs a one-tap choice.

**Decision:** Send results with ntfy (server and topic set in `.env`). A `needs_confirmation` push has one action button per candidate (up to 3). Each button opens the confirm Shortcut, which calls `POST /connect/confirm { jobId, linkedinUrl }`. Confirm skips Resolve but keeps dedupe, the cap, the delay and the checkpoint check. A checkpoint sends an urgent push and pauses the queue until a manual `POST /resume`.

**Consequences:** The topic name acts as a secret, so make it long and random (or self-host ntfy). If ntfy's iOS action buttons turn out to be too limited, we can swap the push channel behind a `Notifier` interface.
