# 0008: API contract, runner boundary and edge security

**Status:** accepted · **Door:** two-way (except the `/v1` paths baked into installed Shortcuts, which are cheap to keep forever)

**Context:** Shortcuts may retry requests. Breaking changes must not strand an installed Shortcut. `claude -p` can hang or hit Pro limits. The VM is on the public internet.

**Decision:**
- All routes under `/v1`. POSTs require an `Idempotency-Key` (UUID); a repeated key returns the original jobId.
- Runner: `claude -p --output-format json`, 4 min hard timeout, zod-validated output. Rate limit or timeout → retry at 15 min / 1 h / 4 h, then `error`. Claude auth expired → pause.
- Edge: Cloudflare tunnel with no inbound ports, constant-time token compare, 10 req/min per IP.

**Consequences:** Retries are safe and duplicate jobs don't happen. Adds a Cloudflare account dependency, which is swappable for Caddy.
