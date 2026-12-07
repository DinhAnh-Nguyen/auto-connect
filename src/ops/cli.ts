import { execFile } from "node:child_process";
import { claudeArgs, ACT_TOOLS, claudeBin, claudeEnv } from "../runner/claude.js";
import { formatStep, type CommandResult, type LoginState, type OpsDeps, type StepResult } from "./engine.js";

const CMD_TIMEOUT_MS = 4 * 60_000;

function run(cmd: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: CMD_TIMEOUT_MS, windowsHide: true, env: claudeEnv() }, (err, stdout, stderr) => {
      if (err?.code === "ENOENT") {
        reject(new Error(`${cmd} is not installed`));
        return;
      }
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

const PROBE_PROMPT =
  "Using the Playwright MCP browser, open https://www.linkedin.com/feed/ and look at the page. Do not search, do not open any profile, do not click anything. " +
  "Reply with exactly LOGGED_IN if the feed is shown, or LOGGED_OUT if a login or sign-up page, checkpoint or captcha is shown.";

/** Login-state probe: one page load of the feed in the repo's browser profile (mcp.json), nothing else. */
async function linkedinProbe(): Promise<LoginState> {
  const r = await run(claudeBin(), claudeArgs(PROBE_PROMPT, ACT_TOOLS));
  return r.code === 0 && /LOGGED_IN/.test(r.stdout) && !/LOGGED_OUT/.test(r.stdout) ? "logged_in" : "logged_out";
}

export function realDeps(): OpsDeps {
  return {
    env: { ...process.env, CLAUDE_BIN: claudeBin() },
    run,
    http: async (url, init) => {
      const res = await fetch(url, init);
      return { ok: res.ok };
    },
    linkedinProbe,
    now: () => new Date(),
  };
}

/** Thin wrapper shared by the npm entry points: run a command, print one line per step, exit non-zero on any non-OK. */
export async function main(command: (deps: OpsDeps) => Promise<StepResult[]>): Promise<void> {
  const results = await command(realDeps());
  for (const r of results) console.log(formatStep(r));
  process.exitCode = results.every((r) => r.status === "OK") ? 0 : 1;
}
