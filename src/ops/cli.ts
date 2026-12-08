import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname } from "node:path";
import { needsShell, type ServiceDeps } from "./service.js";
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright-core";
import { runSetup, parseSetupArgs, SETUP_HELP, type SetupDeps } from "./setup-engine.js";
import { runReset, parseResetArgs, RESET_HELP } from "./reset-engine.js";
import { claudeArgs, PROBE_TOOLS, BROWSER_PROFILE_DIR, REPO_DIR, claudeBin, claudeEnv } from "../runner/claude.js";
import { formatStep, type CommandResult, type LoginState, type OpsDeps, type StepResult } from "./engine.js";

const CMD_TIMEOUT_MS = 4 * 60_000;

function run(cmd: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: REPO_DIR, timeout: CMD_TIMEOUT_MS, windowsHide: true, env: claudeEnv(), shell: needsShell(cmd) }, (err, stdout, stderr) => {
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
  const r = await run(claudeBin(), claudeArgs(PROBE_PROMPT, PROBE_TOOLS));
  return r.code === 0 && /LOGGED_IN/.test(r.stdout) && !/LOGGED_OUT/.test(r.stdout) ? "logged_in" : "logged_out";
}

export function realDeps(): OpsDeps {
  return {
    env: { ...process.env, CLAUDE_BIN: claudeBin() },
    run,
    http: async (url, init) => {
      const res = await fetch(url, init);
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        json = undefined;
      }
      return { ok: res.ok, json };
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

/** Visible login window in the bot's own profile. Only loads the login page and waits for the feed: no clicks, no typing, no searching. */
async function linkedinLogin(timeoutMs: number): Promise<LoginState | "no_chrome"> {
  let context;
  try {
    context = await chromium.launchPersistentContext(BROWSER_PROFILE_DIR, { headless: false, channel: "chrome" });
  } catch {
    return "no_chrome";
  }
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    // The feed sends a logged-out profile to the login page and a flagged one to its checkpoint, so one URL covers both.
    await page.goto("https://www.linkedin.com/feed/");
    await page.waitForURL(/linkedin\.com\/feed/, { timeout: timeoutMs });
    return "logged_in";
  } catch {
    return "logged_out";
  } finally {
    await context.close();
  }
}

/** Runs a program in the background (own process, output to logFile) that outlives this command. */
function spawnDetached(cmd: string, args: string[], opts: { cwd: string; logFile: string }): Promise<number> {
  const out = openSync(opts.logFile, "a");
  const child = spawn(cmd, args, { cwd: opts.cwd, detached: true, stdio: ["ignore", out, out], windowsHide: true, shell: needsShell(cmd) });
  closeSync(out);
  child.unref();
  return Promise.resolve(child.pid ?? 0);
}

export function realServiceDeps(): ServiceDeps {
  return {
    ...realDeps(),
    platform: platform(),
    repoDir: REPO_DIR,
    homeDir: homedir(),
    fs: {
      read: async (p) => {
        try {
          return await readFile(p, "utf8");
        } catch {
          return null;
        }
      },
      write: async (p, c) => {
        await mkdir(dirname(p), { recursive: true });
        await writeFile(p, c, "utf8");
      },
      remove: (p) => rm(p, { force: true, recursive: true }),
    },
    spawnDetached,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** Like `main`, for commands that start, stop or register things. */
export async function mainService(command: (deps: ServiceDeps) => Promise<StepResult[]>): Promise<void> {
  const results = await command(realServiceDeps());
  for (const r of results) console.log(formatStep(r));
  process.exitCode = results.every((r) => r.status === "OK") ? 0 : 1;
}

export function realSetupDeps(): SetupDeps {
  return {
    ...realServiceDeps(),
    ask: async (q) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(q);
      } finally {
        rl.close();
      }
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    randomToken: () => randomBytes(24).toString("hex"),
    linkedinLogin,
  };
}

/** Entry for `npm run setup`: prints NEED_HUMAN lines as they happen, then the final line per step. */
export async function mainSetup(argv: string[]): Promise<void> {
  const opts = parseSetupArgs(argv);
  if (opts.help) {
    console.log(SETUP_HELP);
    return;
  }
  const results = await runSetup(realSetupDeps(), { ...opts, emit: (r) => { console.log(formatStep(r)); } });
  for (const r of results) console.log(formatStep(r));
  process.exitCode = results.every((r) => r.status === "OK") ? 0 : 1;
}

/** Entry for `npm run reset`: asks first unless --yes. */
export async function mainReset(argv: string[]): Promise<void> {
  const opts = parseResetArgs(argv);
  if (opts.help) {
    console.log(RESET_HELP);
    return;
  }
  const results = await runReset(realSetupDeps(), { ...opts, say: (l) => { console.log(l); } });
  for (const r of results) console.log(formatStep(r));
  process.exitCode = results.every((r) => r.status === "OK") ? 0 : 1;
}
