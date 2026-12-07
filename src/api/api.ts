import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { confirmJob } from "../jobs/confirm.js";
import { enqueueConnect } from "../jobs/enqueue.js";
import type { Store } from "../store/store.js";

export interface ApiDeps {
  store: Store;
  authToken: string;
  /** Injected clock in epoch ms, for the rate limiter. */
  now?: () => number;
}

const RATE_LIMIT = 10;
const WINDOW_MS = 60_000;
const MAX_BODY = 16_384;

const ConfirmSchema = z.object({ jobId: z.number().int().positive(), linkedinUrl: z.string() });

/** SHA-256 both sides so lengths match, then compare in constant time. */
function tokenMatches(given: string, expected: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(given), h(expected));
}

function send(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
  return true;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text === "" ? {} : JSON.parse(text);
}

/** node:http request handler for the /v1 API (ADR-0008). */
export function createApiHandler(deps: ApiDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const { store, authToken } = deps;
  const now = deps.now ?? Date.now;
  const hits = new Map<string, number[]>();

  const limited = (ip: string): boolean => {
    const t = now();
    const recent = (hits.get(ip) ?? []).filter((h) => t - h < WINDOW_MS);
    if (recent.length >= RATE_LIMIT) {
      hits.set(ip, recent);
      return true;
    }
    recent.push(t);
    hits.set(ip, recent);
    return false;
  };

  const route = async (req: IncomingMessage, res: ServerResponse): Promise<unknown> => {
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (method === "GET" && path === "/healthz") return send(res, 200, { ok: true });
    if (!path.startsWith("/v1/")) return send(res, 404, { error: "not_found" });

    if (limited(req.socket.remoteAddress ?? "unknown")) return send(res, 429, { error: "rate_limited" });

    const auth = req.headers.authorization ?? "";
    if (!auth.startsWith("Bearer ") || !tokenMatches(auth.slice(7), authToken)) {
      return send(res, 401, { error: "unauthorized" });
    }

    const jobMatch = /^\/v1\/jobs\/(\d+)$/.exec(path);
    if (method === "GET" && jobMatch?.[1] !== undefined) {
      const job = store.getJob(Number(jobMatch[1]));
      if (!job) return send(res, 404, { error: "not_found" });
      return send(res, 200, {
        status: job.status,
        ...(job.linkedinUrl !== null && { person: { linkedinUrl: job.linkedinUrl, confidence: job.confidence } }),
        ...(job.candidates !== null && { candidates: job.candidates }),
      });
    }

    const known = new Set(["/v1/connect", "/v1/connect/confirm", "/v1/resume"]);
    if (method !== "POST" || !known.has(path)) return send(res, 404, { error: "not_found" });

    const key = req.headers["idempotency-key"];
    if (typeof key !== "string" || key === "") return send(res, 400, { error: "idempotency_key_required" });

    if (path === "/v1/resume") {
      store.resume();
      return send(res, 200, { resumed: true });
    }

    let body: unknown;
    try {
      body = await readJson(req);
    } catch {
      return send(res, 400, { error: "invalid_body" });
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return send(res, 400, { error: "invalid_body" });
    }

    if (path === "/v1/connect") {
      // API callers are never asked for a note: no note means send without one ("").
      const result = enqueueConnect(store, { note: "", ...body, idempotencyKey: `api:${key}` });
      return result.ok ? send(res, 202, { jobId: result.job.id }) : send(res, 400, { error: result.error });
    }

    const parsed = ConfirmSchema.safeParse(body);
    if (!parsed.success) return send(res, 400, { error: "invalid_body" });
    const confirmed = confirmJob(store, parsed.data.jobId, parsed.data.linkedinUrl);
    if (confirmed.ok) return send(res, 202, { jobId: confirmed.job.id });
    const status = { not_found: 404, invalid_url: 400, conflict: 409 }[confirmed.error];
    return send(res, status, { error: confirmed.error });
  };

  return (req, res) => {
    route(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: "internal" });
      else res.end();
    });
  };
}
