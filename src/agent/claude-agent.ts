/**
 * How an agent turn starts `claude -p` (ADR-0018, A0). Kept apart from runner/claude.ts so the exact
 * flags that close the tool set are in one place and pinned by a test.
 */
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE_TIMEOUT_MS, claudeBin, claudeEnv, claudeModel, failureFromOutput, REPO_DIR } from "../runner/claude.js";
import type { RunnerResult } from "../runner/types.js";

/** The MCP server name Claude sees; its tools appear as mcp__ac__<tool>. */
export const AGENT_SERVER = "ac";
export const AGENT_TOOL_PREFIX = `mcp__${AGENT_SERVER}__`;
/** Built-in Claude Code tools a turn may get: web search only, and only when read_external is allowed. */
export const AGENT_WEB_TOOLS = ["WebSearch", "WebFetch"] as const;

const MCP_SERVER_FILE = join(dirname(fileURLToPath(import.meta.url)), "mcp-server.ts");

export interface AgentArgsInput {
  prompt: string;
  mcpConfigPath: string;
  /** Offer WebSearch/WebFetch (the turn's grant includes read_external). */
  web: boolean;
  model: string;
}

/**
 * The flag set that closes the tool set:
 * - `--tools` lists the built-in tools that exist at all ("" = none): no Bash, Read, Edit or browser.
 * - `--strict-mcp-config` + `--mcp-config`: our server only, never the user's global MCP servers.
 * - `--allowedTools`: auto-approves exactly what we offer (in -p mode anything else would be denied anyway).
 * - No session files: our SQLite is the memory (agent-plan 4.3), and nothing is left on disk.
 */
export function agentArgs({ prompt, mcpConfigPath, web, model }: AgentArgsInput): string[] {
  const builtIns = web ? AGENT_WEB_TOOLS.join(",") : "";
  return [
    "-p", prompt,
    "--output-format", "json",
    "--model", model,
    "--tools", builtIns,
    "--allowedTools", [`${AGENT_TOOL_PREFIX}*`, ...(web ? AGENT_WEB_TOOLS : [])].join(","),
    "--mcp-config", mcpConfigPath,
    "--strict-mcp-config",
    "--no-session-persistence",
    "--disable-slash-commands",
  ];
}

/** The per-turn MCP config: run mcp-server.ts with Node + tsx, pointing at the bridge with this turn's token. */
export function mcpConfig(bridgeUrl: string, token: string): { mcpServers: Record<string, unknown> } {
  return {
    mcpServers: {
      [AGENT_SERVER]: {
        command: process.execPath,
        // An absolute URL for the tsx loader, so it resolves whatever folder claude starts us in.
        args: ["--import", import.meta.resolve("tsx"), MCP_SERVER_FILE],
        env: { AC_BRIDGE_URL: bridgeUrl, AC_TURN_TOKEN: token },
      },
    },
  };
}

/**
 * Writes the config to a private temp file (owner-only on Mac/Linux), so the token never shows up in the
 * process list. Returns the path and a cleanup function; call cleanup when the turn ends.
 */
export function writeMcpConfig(bridgeUrl: string, token: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "ac-turn-"));
  const path = join(dir, "mcp.json");
  writeFileSync(path, JSON.stringify(mcpConfig(bridgeUrl, token)), { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows ignores POSIX modes; the temp folder is already per-user there.
  }
  return { path, cleanup: () => { rmSync(dir, { recursive: true, force: true }); } };
}

export interface AgentInvocation {
  prompt: string;
  mcpConfigPath: string;
  web: boolean;
}

/**
 * Runs one agent turn's `claude -p` and returns its final text. Failures are classified like the runner's
 * (timeout, rate limit, logged out) so the worker backs off or pauses the same way.
 */
export function invokeClaude(inv: AgentInvocation, timeoutMs: number = CLAUDE_TIMEOUT_MS): Promise<RunnerResult<string>> {
  return new Promise((resolve) => {
    const child = execFile(
      claudeBin(),
      agentArgs({ ...inv, model: claudeModel() }),
      { cwd: REPO_DIR, env: claudeEnv(), timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err && "killed" in err && err.killed) {
          resolve({ ok: false, failure: "timeout" });
          return;
        }
        let result = "";
        let isError = Boolean(err);
        try {
          const parsed = JSON.parse(stdout) as { result?: unknown; is_error?: unknown };
          result = typeof parsed.result === "string" ? parsed.result : "";
          isError = isError || parsed.is_error === true;
        } catch {
          isError = true;
        }
        if (isError) {
          console.error("agent claude -p failed:", err?.message ?? "", stderr.slice(0, 500), result.slice(0, 500));
          resolve({ ok: false, failure: failureFromOutput(`${result}\n${stderr}\n${stdout}`) });
          return;
        }
        resolve({ ok: true, value: result });
      },
    );
    // claude -p otherwise waits about 3 s for piped stdin; the prompt is in the arguments.
    child.stdin?.end();
  });
}
