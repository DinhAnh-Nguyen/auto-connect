/**
 * The tool bridge (ADR-0018, A0): the main-process side of the agent's MCP proxy.
 *
 * It listens on 127.0.0.1 on a random port (never the public API port) and serves two routes, /list and
 * /call. Each request carries a **turn token**: a random, single-turn capability naming the turn, the tools
 * it may use and how many calls it has left. Analogy: a hotel key card that opens one room and stops
 * working at checkout. The bridge checks the card on every call; the proxy is never trusted.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import type { ToolCallResult, ToolInfo } from "../agent/mcp-server.js";

/** What one turn may do. Mutable `calls` counts tool calls against `maxCalls`. */
export interface TurnGrant {
  turnId: number;
  allowed: ReadonlySet<string>;
  maxCalls: number;
  calls: number;
  expiresAt: number;
}

/** Runs tools for a grant. The registry (A1) implements it; the bridge only handles transport and tokens. */
export interface ToolHost {
  list(grant: TurnGrant): ToolInfo[];
  call(grant: TurnGrant, name: string, args: unknown): Promise<ToolCallResult>;
}

export interface Bridge {
  /** Starts listening on 127.0.0.1 and returns the base URL. Idempotent. */
  start(): Promise<string>;
  /** Issues a token for one turn. */
  grant(turnId: number, allowed: Iterable<string>, opts?: { maxCalls?: number; ttlMs?: number }): string;
  revoke(token: string): void;
  /** Transport-free entry point (the HTTP server calls it; tests call it directly). */
  handle(token: string | undefined, path: string, body: unknown): Promise<{ status: number; body: unknown }>;
  close(): Promise<void>;
}

/** Tool calls per turn. An agent without a bound is a `while (true)` with a credit card (agent-plan 4.1). */
export const MAX_CALLS = 12;
/** A token outlives the 4 min turn timeout a little, then dies even if nobody revokes it. */
export const TOKEN_TTL_MS = 5 * 60_000;
const BODY_MAX = 64 * 1024;

const CallBody = z.object({ name: z.string().min(1).max(64), arguments: z.unknown().optional() });

export function createBridge(host: ToolHost, now: () => number = Date.now): Bridge {
  const grants = new Map<string, TurnGrant>();
  let server: Server | undefined;
  let baseUrl: string | undefined;

  const live = (token: string | undefined): TurnGrant | undefined => {
    if (!token) return undefined;
    const g = grants.get(token);
    if (!g) return undefined;
    if (now() > g.expiresAt) {
      grants.delete(token);
      return undefined;
    }
    return g;
  };

  const handle: Bridge["handle"] = async (token, path, body) => {
    const g = live(token);
    if (!g) return { status: 401, body: { error: "unknown or expired turn token" } };
    if (path === "/list") return { status: 200, body: { tools: host.list(g) } };
    if (path !== "/call") return { status: 404, body: { error: "not found" } };
    const parsed = CallBody.safeParse(body);
    if (!parsed.success) return { status: 400, body: { error: "bad call" } };
    const { name } = parsed.data;
    // Checked here, not in the proxy: the card is checked at the door, every time.
    if (!g.allowed.has(name)) return { status: 200, body: { text: `Tool ${name} is not available in this turn.`, isError: true } };
    if (g.calls >= g.maxCalls) {
      return { status: 200, body: { text: "Step limit reached for this turn. Stop calling tools and give your final answer now.", isError: true } };
    }
    g.calls += 1;
    return { status: 200, body: await host.call(g, name, parsed.data.arguments ?? {}) };
  };

  const readBody = (req: IncomingMessage): Promise<unknown> =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > BODY_MAX) {
          reject(new Error("body too large"));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
        } catch (e) {
          reject(e instanceof Error ? e : new Error("bad json"));
        }
      });
      req.on("error", reject);
    });

  return {
    async start() {
      if (baseUrl) return baseUrl;
      const srv = createServer((req, res) => {
        const send = (status: number, body: unknown): void => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (req.method !== "POST") {
          send(405, { error: "POST only" });
          return;
        }
        const auth = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
        readBody(req)
          .then((body) => handle(auth, req.url ?? "", body))
          .then((r) => {
            send(r.status, r.body);
          })
          .catch(() => {
            send(400, { error: "bad request" });
          });
      });
      server = srv;
      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${String((srv.address() as AddressInfo).port)}`;
      return baseUrl;
    },
    grant(turnId, allowed, opts = {}) {
      const token = randomBytes(32).toString("base64url");
      grants.set(token, {
        turnId,
        allowed: new Set(allowed),
        maxCalls: opts.maxCalls ?? MAX_CALLS,
        calls: 0,
        expiresAt: now() + (opts.ttlMs ?? TOKEN_TTL_MS),
      });
      return token;
    },
    revoke(token) {
      grants.delete(token);
    },
    handle,
    async close() {
      grants.clear();
      const srv = server;
      server = undefined;
      baseUrl = undefined;
      if (srv) await new Promise<void>((resolve) => srv.close(() => { resolve(); }));
    },
  };
}
