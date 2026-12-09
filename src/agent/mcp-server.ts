/**
 * The agent's MCP server (ADR-0018, A0): a thin stdio proxy between `claude -p` and the main process.
 *
 * `claude -p` starts this file as a child process and talks JSON-RPC to it over stdin/stdout, one JSON
 * message per line. It holds no database handle and no logic: every `tools/list` and `tools/call` is
 * forwarded over HTTP to the bridge in the main process, with the single-turn token from its env. The
 * main process checks that token on every call, so even a misbehaving proxy can't reach a tool the turn
 * wasn't given. Analogy: a hotel phone. It can only ring the front desk, and the desk decides.
 */
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { z } from "zod";

/** What Claude sees about one tool: the MCP `tools/list` entry. */
export interface ToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A tool's answer, always text. `isError` tells Claude the call failed (bad input, denied, over budget). */
export interface ToolCallResult {
  text: string;
  isError: boolean;
}

/** Where the proxy forwards to. The real one is HTTP to the bridge; tests use a fake. */
export interface ToolBackend {
  list(): Promise<ToolInfo[]>;
  call(name: string, args: unknown): Promise<ToolCallResult>;
}

export const SERVER_INFO = { name: "auto-connect-tools", version: "1" } as const;
/** Used only when the client sends no protocolVersion; otherwise we echo the client's. */
export const DEFAULT_PROTOCOL = "2025-06-18";

const RequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

type RpcResponse =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string } };

const ok = (id: string | number, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const err = (id: string | number | null, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

/**
 * Answers one JSON-RPC message. Notifications (no id) get no answer (null). Never throws: a backend
 * failure becomes a tool error result, so Claude can read it and carry on.
 */
export async function handleRpc(raw: unknown, backend: ToolBackend): Promise<RpcResponse | null> {
  const parsed = RequestSchema.safeParse(raw);
  if (!parsed.success) return err(null, -32600, "invalid request");
  const { id, method, params } = parsed.data;
  if (id === undefined) return null;

  switch (method) {
    case "initialize": {
      const asked = typeof params?.protocolVersion === "string" ? params.protocolVersion : DEFAULT_PROTOCOL;
      return ok(id, { protocolVersion: asked, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
    }
    case "ping":
      return ok(id, {});
    case "tools/list": {
      try {
        return ok(id, { tools: await backend.list() });
      } catch {
        return err(id, -32603, "tool list unavailable");
      }
    }
    case "tools/call": {
      const name = typeof params?.name === "string" ? params.name : "";
      let result: ToolCallResult;
      try {
        result = await backend.call(name, params?.arguments ?? {});
      } catch {
        result = { text: "The tool service is unavailable. Finish with what you have.", isError: true };
      }
      return ok(id, { content: [{ type: "text", text: result.text }], isError: result.isError });
    }
    default:
      return err(id, -32601, `method not found: ${method}`);
  }
}

const ListSchema = z.object({ tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) })) });
const CallSchema = z.object({ text: z.string(), isError: z.boolean() });

/** The real backend: POSTs to the bridge in the main process with the turn's bearer token. */
export function httpBackend(baseUrl: string, token: string, doFetch: typeof fetch = fetch): ToolBackend {
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const res = await doFetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`bridge ${path} answered ${String(res.status)}`);
    return res.json();
  };
  return {
    async list() {
      return ListSchema.parse(await post("/list", {})).tools;
    },
    async call(name, args) {
      return CallSchema.parse(await post("/call", { name, arguments: args }));
    },
  };
}

/** Reads JSON-RPC lines from stdin and writes answers to stdout until stdin closes. */
export function serveStdio(backend: ToolBackend): void {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify(err(null, -32700, "parse error"))}\n`);
      return;
    }
    void handleRpc(msg, backend).then((answer) => {
      if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
    });
  });
}

// Started by `claude -p` through the per-turn MCP config: AC_BRIDGE_URL and AC_TURN_TOKEN come from its env block.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const url = process.env.AC_BRIDGE_URL;
  const token = process.env.AC_TURN_TOKEN;
  if (!url || !token) {
    console.error("auto-connect-tools: AC_BRIDGE_URL and AC_TURN_TOKEN are required");
    process.exit(1);
  }
  serveStdio(httpBackend(url, token));
}
