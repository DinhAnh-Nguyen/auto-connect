# Architecture plan

The playbook steps applied to this project: one owner, about 5 requests a day, one free VM.

## 1. Drivers
**Features:** see `spec.md` (capture → resolve → act → push → confirm).

**Quality attributes (measurable):**
| Attribute | Target | SLI / how measured |
|---|---|---|
| Correctness | 0 wrong auto-connects | fixture suite (T3) plus a monthly manual review of the met log |
| Latency | p95 ≤ 5 min from request to push | `pushed_at - created_at` in SQLite |
| Safety | ≤ `DAILY_CAP` connects a day; never act after a checkpoint | tests (T5); `cap_used` per day |
| Availability | best effort; MTTR ≤ 15 min after an alert | healthchecks.io alert plus `setup.sh` rebuild |
| Security | no open inbound ports; API token, Telegram bot token and chat id only in `.env` | config review in T8 |

**Constraints:** free tier only (Oracle VM, Claude Pro, Telegram Bot API, Cloudflare). LinkedIn has no API. iOS Shortcuts time out at about 60 s. Pro usage limits apply. Coupling is kept loose with interfaces (`Runner`, `Channel`, `Store`), so each constraint can be swapped out (ADR-0001, 0011).

## 2. Pattern: modular monolith (ADR-0007)
```
iPhone Shortcut ──HTTPS──> Cloudflare tunnel ──> Node process
                                                   ├─ api      (/v1/*, auth, zod, rate limit)
                                                   ├─ store    (node:sqlite: jobs, met log, cap, paused, idempotency keys)
                                                   ├─ worker   (serial loop, delay, cap, retry/backoff)
                                                   ├─ runner   (claude -p --output-format json + Playwright MCP)
                                                   ├─ channel (Telegram)
                                                   └─ canary   (daily login check, plain Playwright)
```

## 3. API and communication (ADR-0008)
- REST under `/v1`, async 202 + jobId (ADR-0003). The `Idempotency-Key` header is required on POSTs.
- Runner: spawn `claude -p --output-format json` with a 4 min hard timeout, and validate the output with zod.
- Edge: Cloudflare tunnel (no inbound ports), constant-time bearer token check, 10 req/min per IP.
- Claude failures: rate limit or timeout → requeue at 15 min / 1 h / 4 h, then `error` and a push. Claude auth expired → pause the queue and push.

## 4. Data (ADR-0005, 0009)
- One SQLite file. Backed up nightly: `VACUUM INTO` → age-encrypted → Oracle Object Storage, 14 copies kept.
- No sharding, replication or CDN: at about 5 requests a day these add only cost.

## 5. Scale
Vertical only, which is enough. The serial queue *is* the throttle, by design (LinkedIn safety).

## 6. Streams / big data
Not applicable.

## 7. Availability and observability (ADR-0010)
- systemd `Restart=always`, `/healthz`, and a healthchecks.io ping that pushes when the server is down.
- A daily LinkedIn canary (no Claude, no clicks) pauses the queue and pushes if logged out.
- Each job records timings, status and confidence. A weekly Telegram summary reports p95 latency, confirmation rate, errors and cap use.
- Structured JSON logs go to journald. Logs contain no PII beyond names.
