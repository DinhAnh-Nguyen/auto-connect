import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { createBridge, MAX_CALLS, type ToolHost } from "../tools/bridge.js";
import { agentArgs, AGENT_TOOL_PREFIX, mcpConfig, writeMcpConfig } from "./claude-agent.js";
import { handleRpc, httpBackend, type ToolBackend } from "./mcp-server.js";
import { existsSync, readFileSync } from "node:fs";

const host: ToolHost = {
  list: (g) => [...g.allowed].map((name) => ({ name, description: `the ${name} tool`, inputSchema: { type: "object" } })),
  call: (_g, name, args) => Promise.resolve({ text: `${name}:${JSON.stringify(args)}`, isError: false }),
};

const fakeBackend: ToolBackend = {
  list: () => Promise.resolve([{ name: "ping", description: "p", inputSchema: { type: "object" } }]),
  call: (name) => (name === "boom" ? Promise.reject(new Error("down")) : Promise.resolve({ text: "pong", isError: false })),
};

describe("handleRpc", () => {
  it("echoes the client's protocol version on initialize", async () => {
    const r = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01" } }, fakeBackend);
    expect(r).toMatchObject({ id: 1, result: { protocolVersion: "2099-01-01", capabilities: { tools: {} } } });
  });

  it("does not answer notifications", async () => {
    expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, fakeBackend)).toBeNull();
  });

  it("wraps tool results as MCP text content", async () => {
    const r = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ping", arguments: {} } }, fakeBackend);
    expect(r).toEqual({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "pong" }], isError: false } });
  });

  it("turns a backend failure into a tool error, never a crash", async () => {
    const r = await handleRpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "boom" } }, fakeBackend);
    expect(r).toMatchObject({ result: { isError: true } });
  });

  it("rejects unknown methods and malformed messages", async () => {
    expect(await handleRpc({ jsonrpc: "2.0", id: 4, method: "resources/list" }, fakeBackend)).toMatchObject({ error: { code: -32601 } });
    expect(await handleRpc({ hello: "world" }, fakeBackend)).toMatchObject({ error: { code: -32600 } });
  });
});

describe("bridge", () => {
  const bridge = createBridge(host);
  afterEach(async () => {
    await bridge.close();
  });

  it("refuses a missing or unknown token", async () => {
    expect((await bridge.handle(undefined, "/list", {})).status).toBe(401);
    expect((await bridge.handle("nope", "/list", {})).status).toBe(401);
  });

  it("lists and runs only the tools the turn was granted", async () => {
    const t = bridge.grant(7, ["recall_person"]);
    expect((await bridge.handle(t, "/list", {})).body).toEqual({ tools: [expect.objectContaining({ name: "recall_person" })] });
    expect((await bridge.handle(t, "/call", { name: "recall_person", arguments: { q: "Jane" } })).body).toEqual({
      text: 'recall_person:{"q":"Jane"}',
      isError: false,
    });
    expect((await bridge.handle(t, "/call", { name: "propose_connect" })).body).toMatchObject({ isError: true });
  });

  it("stops a turn after MAX_CALLS tool calls", async () => {
    const t = bridge.grant(1, ["x"]);
    for (let i = 0; i < MAX_CALLS; i++) expect((await bridge.handle(t, "/call", { name: "x" })).body).toMatchObject({ isError: false });
    expect((await bridge.handle(t, "/call", { name: "x" })).body).toMatchObject({ isError: true, text: expect.stringContaining("Step limit") as string });
  });

  it("expires tokens and honours revoke", async () => {
    let clock = 0;
    const b = createBridge(host, () => clock);
    const t = b.grant(1, ["x"], { ttlMs: 1000 });
    expect((await b.handle(t, "/list", {})).status).toBe(200);
    clock = 1001;
    expect((await b.handle(t, "/list", {})).status).toBe(401);
    const t2 = b.grant(2, ["x"]);
    b.revoke(t2);
    expect((await b.handle(t2, "/list", {})).status).toBe(401);
  });

  it("serves the proxy over HTTP on 127.0.0.1 only", async () => {
    const url = await bridge.start();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const t = bridge.grant(3, ["ping"]);
    expect(await httpBackend(url, t).list()).toEqual([expect.objectContaining({ name: "ping" })]);
    await expect(httpBackend(url, "bad").list()).rejects.toThrow();
  });
});

describe("the real stdio proxy, end to end without Claude", () => {
  it("handshakes, lists and calls a tool through the bridge", async () => {
    const bridge = createBridge(host);
    const url = await bridge.start();
    const token = bridge.grant(9, ["ping"]);
    const server = mcpConfig(url, token).mcpServers.ac as { command: string; args: string[]; env: Record<string, string> };
    const child = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: child.stdout });
    const answers: unknown[] = [];
    const next = (): Promise<unknown> =>
      new Promise((resolve) => {
        const pending = answers.shift();
        if (pending !== undefined) resolve(pending);
        else lines.once("line", (l) => { resolve(JSON.parse(l)); });
      });
    const send = (msg: unknown): void => {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    };

    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(await next()).toMatchObject({ id: 1, result: { serverInfo: { name: "auto-connect-tools" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(await next()).toMatchObject({ id: 2, result: { tools: [{ name: "ping" }] } });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ping", arguments: { a: 1 } } });
    expect(await next()).toMatchObject({ id: 3, result: { content: [{ type: "text", text: 'ping:{"a":1}' }] } });

    child.kill();
    await bridge.close();
  }, 20_000);
});

describe("agent claude -p flags (pinned)", () => {
  it("closes the tool set: no built-ins, our MCP server only, no session files", () => {
    expect(agentArgs({ prompt: "P", mcpConfigPath: "/tmp/x.json", web: false, model: "sonnet" })).toEqual([
      "-p", "P", "--output-format", "json", "--model", "sonnet",
      "--tools", "",
      "--allowedTools", `${AGENT_TOOL_PREFIX}*`,
      "--mcp-config", "/tmp/x.json", "--strict-mcp-config",
      "--no-session-persistence", "--disable-slash-commands",
    ]);
  });

  it("adds only WebSearch and WebFetch when web is allowed, never a browser", () => {
    const args = agentArgs({ prompt: "P", mcpConfigPath: "/c", web: true, model: "sonnet" });
    expect(args[args.indexOf("--tools") + 1]).toBe("WebSearch,WebFetch");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe(`${AGENT_TOOL_PREFIX}*,WebSearch,WebFetch`);
    expect(args.join(" ")).not.toMatch(/playwright|Bash|Edit|Write/);
  });

  it("writes the per-turn config to a private temp file and removes it", () => {
    const cfg = writeMcpConfig("http://127.0.0.1:1", "tok");
    expect(JSON.parse(readFileSync(cfg.path, "utf8"))).toMatchObject({ mcpServers: { ac: { env: { AC_TURN_TOKEN: "tok" } } } });
    cfg.cleanup();
    expect(existsSync(cfg.path)).toBe(false);
  });
});
