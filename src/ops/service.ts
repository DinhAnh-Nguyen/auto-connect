import { fail, isRunning, ok, type OpsDeps, type StepResult } from "./engine.js";

/**
 * Service commands: auto-start at login, start, stop, update.
 * Step names: autostart, start, stop, git-pull, npm-ci (update also ends with stop + start).
 * Windows uses a per-user Task Scheduler task; macOS a per-user launchd agent. Both run `npm run serve`
 * (the foreground bot) from the repo, log to auto-connect.log there, and read the repo's .env.
 */
export interface ServiceDeps extends OpsDeps {
  platform: string;
  repoDir: string;
  homeDir: string;
  fs: { read(path: string): Promise<string | null>; write(path: string, content: string): Promise<void>; remove(path: string): Promise<void> };
  /** Starts a program in the background, output to logFile; resolves with its pid. */
  spawnDetached(cmd: string, args: string[], opts: { cwd: string; logFile: string }): Promise<number>;
  sleep(ms: number): Promise<void>;
}

export const TASK_NAME = "auto-connect";
export const LAUNCHD_LABEL = "com.auto-connect";
export const LOG_FILE = "auto-connect.log";
export const PID_FILE = "auto-connect.pid";
const HEALTH_WAIT_MS = 30_000;
const POLL_MS = 1_000;

/** On Windows npm and npx are .cmd shims, which Node 22 refuses to run without a shell (EINVAL). Only those get one: other args may hold spaces. */
export function needsShell(cmd: string, os: string = process.platform): boolean {
  return os === "win32" && /^(npm|npx)(\.cmd)?$/i.test(cmd);
}

const isWin = (d: ServiceDeps): boolean => d.platform === "win32";
const isMac = (d: ServiceDeps): boolean => d.platform === "darwin";
const npmBin = (d: ServiceDeps): string => (isWin(d) ? "npm.cmd" : "npm");
const sep = (d: ServiceDeps): string => (isWin(d) ? "\\" : "/");
export const inRepo = (d: ServiceDeps, name: string): string => `${d.repoDir}${sep(d)}${name}`;
export const plistPath = (d: ServiceDeps): string => `${d.homeDir}/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`;

async function tryRun(d: ServiceDeps, cmd: string, args: string[]): Promise<number> {
  try {
    return (await d.run(cmd, args)).code;
  } catch {
    return 1;
  }
}

async function isRegistered(d: ServiceDeps): Promise<boolean> {
  if (isWin(d)) return (await tryRun(d, "schtasks", ["/Query", "/TN", TASK_NAME])) === 0;
  if (isMac(d)) return (await tryRun(d, "launchctl", ["list", LAUNCHD_LABEL])) === 0;
  return false;
}

export function windowsTaskCommand(repoDir: string): string {
  return `cmd /c "cd /d "${repoDir}" && npm run serve >> ${LOG_FILE} 2>&1"`;
}

export function launchdPlist(repoDir: string): string {
  const log = `${repoDir}/${LOG_FILE}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>-lc</string><string>cd "${repoDir}" &amp;&amp; exec npm run serve</string></array>
  <key>WorkingDirectory</key><string>${repoDir}</string>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

/** Registers the start-at-login task or agent. Skips when already registered. */
export async function registerAutostart(d: ServiceDeps): Promise<StepResult> {
  if (!isWin(d) && !isMac(d)) return fail("autostart", "Auto-start is only supported on Windows and Mac. Run the bot yourself with: npm run start.");
  if (await isRegistered(d)) return ok("autostart");
  if (isWin(d)) {
    const code = await tryRun(d, "schtasks", ["/Create", "/TN", TASK_NAME, "/SC", "ONLOGON", "/RL", "LIMITED", "/F", "/TR", windowsTaskCommand(d.repoDir)]);
    return code === 0 ? ok("autostart") : fail("autostart", "Windows would not create the start-at-login task. Run setup again from a normal (not shared or locked-down) account.");
  }
  await d.fs.write(plistPath(d), launchdPlist(d.repoDir));
  const code = await tryRun(d, "launchctl", ["load", "-w", plistPath(d)]);
  return code === 0 ? ok("autostart") : fail("autostart", "macOS would not load the start-at-login agent. Run setup again, or start the bot with: npm run start.");
}

/** Removes the task or agent (used by reset --all). Never errors when nothing is registered. */
export async function removeAutostart(d: ServiceDeps): Promise<StepResult> {
  if (isWin(d)) {
    if (await isRegistered(d)) await tryRun(d, "schtasks", ["/Delete", "/TN", TASK_NAME, "/F"]);
  } else if (isMac(d)) {
    if (await isRegistered(d)) await tryRun(d, "launchctl", ["unload", "-w", plistPath(d)]);
    await d.fs.remove(plistPath(d));
  }
  return ok("autostart-removed");
}

async function waitForHealth(d: ServiceDeps, up: boolean): Promise<boolean> {
  const deadline = d.now().getTime() + HEALTH_WAIT_MS;
  for (;;) {
    if ((await isRunning(d)) === up) return true;
    if (d.now().getTime() >= deadline) return false;
    await d.sleep(POLL_MS);
  }
}

/** Starts the bot in the background and waits for /healthz. Does nothing when it already answers. */
export async function startBot(d: ServiceDeps): Promise<StepResult> {
  if (await isRunning(d)) return ok("start");
  if (await isRegistered(d)) {
    if (isWin(d)) await tryRun(d, "schtasks", ["/Run", "/TN", TASK_NAME]);
    else await tryRun(d, "launchctl", ["start", LAUNCHD_LABEL]);
  } else {
    const pid = await d.spawnDetached(npmBin(d), ["run", "serve"], { cwd: d.repoDir, logFile: inRepo(d, LOG_FILE) });
    await d.fs.write(inRepo(d, PID_FILE), String(pid));
  }
  return (await waitForHealth(d, true))
    ? ok("start")
    : fail("start", `The bot did not come up in 30 seconds. Look at ${LOG_FILE} in the project folder, then run doctor.`);
}

/** Ends the bot (scheduled run and any background process we started). Does nothing when it is not running. */
export async function stopBot(d: ServiceDeps): Promise<StepResult> {
  if (await isRegistered(d)) {
    if (isWin(d)) await tryRun(d, "schtasks", ["/End", "/TN", TASK_NAME]);
    else await tryRun(d, "launchctl", ["stop", LAUNCHD_LABEL]);
  }
  const pid = (await d.fs.read(inRepo(d, PID_FILE)))?.trim();
  if (pid && /^\d+$/.test(pid)) {
    if (isWin(d)) await tryRun(d, "taskkill", ["/PID", pid, "/T", "/F"]);
    else await tryRun(d, "kill", [pid]);
  }
  await d.fs.remove(inRepo(d, PID_FILE));
  return (await waitForHealth(d, false)) ? ok("stop") : fail("stop", "The bot is still answering. Close its window or restart the computer, then run status.");
}

export async function runStart(d: ServiceDeps): Promise<StepResult[]> {
  return [await startBot(d)];
}

export async function runStop(d: ServiceDeps): Promise<StepResult[]> {
  return [await stopBot(d)];
}

/** git pull, stop, npm ci, then start. Stops at the first failure (after a failed pull the bot keeps running). */
export async function runUpdate(d: ServiceDeps): Promise<StepResult[]> {
  const out: StepResult[] = [];
  if ((await tryRun(d, "git", ["pull", "--ff-only"])) !== 0) {
    return [fail("git-pull", "Git could not update the code. Check your internet connection and that you have no local edits, then run update again.")];
  }
  out.push(ok("git-pull"));
  // Stop first: on Windows a running bot locks files in node_modules and npm ci cannot replace them.
  const stopped = await stopBot(d);
  if (stopped.status !== "OK") return [...out, stopped];
  if ((await tryRun(d, npmBin(d), ["ci"])) !== 0) {
    return [...out, stopped, fail("npm-ci", "Installing dependencies failed. Check your internet connection, then run update again. The bot is stopped: run start after it works.")];
  }
  return [...out, stopped, ok("npm-ci"), await startBot(d)];
}
