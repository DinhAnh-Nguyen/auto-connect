/**
 * A0 spike: proves a `claude -p` turn sees only our MCP tools (plus web search when allowed), can call one
 * over the bridge, and that a wrong token is refused. Run it on your laptop: `npm run agent:spike`.
 * It makes one small Claude call (haiku) and never opens LinkedIn.
 */
import { execFile } from "node:child_process";
import { claudeBin, claudeEnv, REPO_DIR } from "../runner/claude.js";
import { createBridge, type ToolHost } from "../tools/bridge.js";
import { agentArgs, writeMcpConfig } from "./claude-agent.js";
import { httpBackend } from "./mcp-server.js";

const SECRET = `pong-${String(Math.floor(Math.random() * 1e6))}`;

const host: ToolHost = {
  list: () => [{ name: "ping", description: "Returns a secret word. Call it once.", inputSchema: { type: "object", properties: {} } }],
  call: (_g, name) => Promise.resolve(name === "ping" ? { text: SECRET, isError: false } : { text: "unknown", isError: true }),
};

async function main(): Promise<void> {
  const bridge = createBridge(host);
  const url = await bridge.start();
  const token = bridge.grant(0, ["ping"]);

  // 1. A wrong token is refused by the bridge.
  const refused = await httpBackend(url, "wrong-token").list().then(() => false, () => true);
  console.log(`${refused ? "OK  " : "FAIL"} wrong token refused`);

  // 2. One real turn: Claude lists its tools and calls ping.
  const cfg = writeMcpConfig(url, token);
  const prompt =
    "List the exact names of every tool you can call, one per line, then call the ping tool and reply with " +
    'ONLY this JSON: {"tools": [...names], "ping": "<what ping returned>"}';
  const out = await new Promise<string>((resolve) => {
    const child = execFile(
      claudeBin(),
      agentArgs({ prompt, mcpConfigPath: cfg.path, web: false, model: "haiku" }),
      { cwd: REPO_DIR, env: claudeEnv(), timeout: 120_000, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (e, stdout, stderr) => {
        if (e) console.error(stderr.slice(0, 800));
        resolve(stdout);
      },
    );
    // claude -p waits for piped stdin otherwise; the prompt is in the arguments.
    child.stdin?.end();
  });
  cfg.cleanup();
  await bridge.close();

  let result = "";
  try {
    const parsed = (JSON.parse(out) as { result?: unknown }).result;
    result = typeof parsed === "string" ? parsed : "";
  } catch {
    console.log("FAIL claude -p output was not JSON:", out.slice(0, 500));
    process.exit(1);
  }
  console.log(result);
  const sawPing = result.includes(SECRET);
  const extra = /\b(Bash|Read|Edit|Write|Glob|Grep|WebSearch|WebFetch|playwright|Task)\b/.test(result);
  console.log(`${sawPing ? "OK  " : "FAIL"} ping called through the bridge`);
  console.log(`${extra ? "FAIL" : "OK  "} no tools besides ours`);
  process.exit(refused && sawPing && !extra ? 0 : 1);
}

void main();
