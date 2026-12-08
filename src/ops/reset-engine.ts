import { BROWSER_PROFILE_NAME } from "../runner/claude.js";
import { fail, ok, type StepResult } from "./engine.js";
import { removeAutostart, stopBot, type ServiceDeps } from "./service.js";

/**
 * reset: wipe exactly what the owner picks. Step names: reset, reset-confirm, stop, reset-linkedin, reset-data,
 * reset-env, autostart-removed, claude-login-kept.
 * The met log lives in the job database, so wiping the database wipes it. The Claude login is never touched.
 */
export interface ResetDeps extends ServiceDeps {
  ask(question: string): Promise<string>;
}

export interface ResetOptions {
  linkedin: boolean;
  data: boolean;
  all: boolean;
  yes: boolean;
  /** Prints a plain line (the list of targets, the pointer to /logout). */
  say?: (line: string) => void;
}

export const RESET_HELP = `Usage: npm run reset -- --linkedin | --data | --all [--yes]
  --linkedin  Forget the LinkedIn login (the next setup logs in again)
  --data      Delete the job database and the met log
  --all       Delete both, plus .env, and remove auto-start
  --yes       Do not ask for confirmation`;

export function parseResetArgs(argv: string[]): Omit<ResetOptions, "say"> & { help: boolean } {
  return {
    linkedin: argv.includes("--linkedin"),
    data: argv.includes("--data"),
    all: argv.includes("--all"),
    yes: argv.includes("--yes"),
    help: argv.includes("--help") || argv.includes("-h"),
  };
}

const isAbs = (p: string): boolean => /^([A-Za-z]:[\\/]|[\\/])/.test(p);

export async function runReset(d: ResetDeps, opts: ResetOptions): Promise<StepResult[]> {
  const say = opts.say ?? ((): void => undefined);
  const linkedin = opts.linkedin || opts.all;
  const data = opts.data || opts.all;
  if (!linkedin && !data) return [fail("reset", "Say what to reset: --linkedin, --data or --all. Nothing was deleted.")];

  const sep = d.platform === "win32" ? "\\" : "/";
  const resolve = (p: string): string => (isAbs(p) ? p : `${d.repoDir}${sep}${p.replace(/^\.[\\/]/, "")}`);
  const profile = resolve(BROWSER_PROFILE_NAME);
  const db = resolve(d.env.DB_PATH ?? "data/auto-connect.db");
  const envFile = resolve(".env");

  const targets: { label: string; paths: string[]; step: string }[] = [];
  if (linkedin) targets.push({ label: `${profile} (the LinkedIn login)`, paths: [profile], step: "reset-linkedin" });
  if (data) targets.push({ label: `${db} (jobs and the met log)`, paths: [db, `${db}-wal`, `${db}-shm`], step: "reset-data" });
  if (opts.all) targets.push({ label: `${envFile} (your settings)`, paths: [envFile], step: "reset-env" });

  say("This will delete:");
  for (const t of targets) say(`  ${t.label}`);
  if (opts.all) say("  the auto-start registration");
  say("It never touches your Claude login. To sign out of Claude, type /logout inside Claude Code.");

  if (!opts.yes) {
    const answer = (await d.ask("Delete these? (y/N) ")).trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") return [fail("reset-confirm", "You did not confirm, so nothing was deleted.")];
  }

  const stopped = await stopBot(d);
  if (stopped.status !== "OK") return [stopped];
  const results: StepResult[] = [stopped];
  for (const t of targets) {
    for (const p of t.paths) await d.fs.remove(p);
    results.push(ok(t.step));
  }
  if (opts.all) results.push(await removeAutostart(d));
  results.push(ok("claude-login-kept"));
  return results;
}
