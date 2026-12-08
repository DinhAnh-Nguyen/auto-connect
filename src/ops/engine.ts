import { API_BILLING_VARS } from "../runner/claude.js";

/**
 * Ops engine: maintenance steps that each yield one parseable line.
 *   OK <step>
 *   NEED_HUMAN <step>: <instruction>
 *   FAIL <step>: <fix>
 *
 * Stable step names (the agent guide reuses this list). Later commands add steps, never rename these:
 *   doctor: node, git, claude-cli, billing-env, claude-plan, claude-answers, telegram-send, healthz, linkedin-login
 *   status: bot-running
 *   setup: node, git, claude-cli, billing-env, claude-plan, telegram-token, telegram-message, linkedin-login, then the doctor steps (healthz left out) and ready
 *   service (see service.ts): autostart, start, stop, git-pull, npm-ci
 *   reset (see reset-engine.ts): reset, reset-confirm, stop, reset-linkedin, reset-data, reset-env, autostart-removed, claude-login-kept
 * To add a command, write `async function runX(deps, opts): Promise<StepResult[]>` composed of the steps below.
 */
export type StepStatus = "OK" | "NEED_HUMAN" | "FAIL";

export interface StepResult {
  status: StepStatus;
  step: string;
  /** One line of plain English, written to be relayed word for word. Absent for OK. */
  message?: string;
}

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type LoginState = "logged_in" | "logged_out";

/** Everything the engine touches outside itself. Injected so tests never need a machine, network or account. */
export interface OpsDeps {
  env: Record<string, string | undefined>;
  /** Runs a program; rejects when it cannot be started (not installed). */
  run(cmd: string, args: string[]): Promise<CommandResult>;
  /** HTTP call (Telegram, /healthz); rejects on network failure. */
  http(url: string, init?: { method: "POST"; headers: Record<string, string>; body: string }): Promise<{ ok: boolean; json?: unknown }>;
  /** Checks LinkedIn login state in the bot's browser profile. Never searches, visits profiles or clicks. */
  linkedinProbe(): Promise<LoginState>;
  now(): Date;
}

export function formatStep(r: StepResult): string {
  return r.status === "OK" ? `OK ${r.step}` : `${r.status} ${r.step}: ${r.message ?? ""}`;
}

export const ok = (step: string): StepResult => ({ status: "OK", step });
export const fail = (step: string, message: string): StepResult => ({ status: "FAIL", step, message });
export const needHuman = (step: string, message: string): StepResult => ({ status: "NEED_HUMAN", step, message });

async function tryRun(deps: OpsDeps, cmd: string, args: string[]): Promise<CommandResult | null> {
  try {
    return await deps.run(cmd, args);
  } catch {
    return null;
  }
}

const claudeBinary = (deps: OpsDeps): string => deps.env.CLAUDE_BIN ?? "claude";

export async function nodeStep(deps: OpsDeps): Promise<StepResult> {
  const r = await tryRun(deps, "node", ["--version"]);
  const major = Number(/v?(\d+)/.exec(r?.stdout ?? "")?.[1] ?? 0);
  return major >= 22 ? ok("node") : fail("node", "Install Node.js 22 or newer from nodejs.org, then run doctor again.");
}

export async function gitStep(deps: OpsDeps): Promise<StepResult> {
  const r = await tryRun(deps, "git", ["--version"]);
  return r?.code === 0 ? ok("git") : fail("git", "Install Git from git-scm.com, then run doctor again.");
}

export async function claudeCliStep(deps: OpsDeps): Promise<StepResult> {
  const r = await tryRun(deps, claudeBinary(deps), ["--version"]);
  return r?.code === 0 ? ok("claude-cli") : fail("claude-cli", "Install Claude Code from claude.com/claude-code, then run doctor again.");
}

export function billingStep(deps: OpsDeps): StepResult {
  const set = API_BILLING_VARS.filter((name) => deps.env[name]);
  return set.length === 0
    ? ok("billing-env")
    : fail("billing-env", `Remove ${set.join(", ")} from your environment so Claude uses your subscription, not API billing.`);
}

/**
 * Reads `claude auth status` (JSON) so the bot only ever runs on a paid claude.ai subscription
 * (Pro, Max, Team, Enterprise), never on per-request API billing. Any subscription type other than
 * free passes, so a plan name we have not seen yet doesn't lock anyone out.
 */
export async function claudePlanStep(deps: OpsDeps): Promise<StepResult> {
  const r = await tryRun(deps, claudeBinary(deps), ["auth", "status"]);
  const unreadable = fail("claude-plan", "Could not read your Claude login. Run `claude update` in a terminal, then run this again.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(r?.stdout ?? "");
  } catch {
    return unreadable;
  }
  if (typeof parsed !== "object" || parsed === null) return unreadable;
  const s = parsed as { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown };
  if (s.loggedIn !== true) {
    return needHuman("claude-plan", "Open a terminal, run `claude`, type /login and sign in with your paid Claude plan, then run this again.");
  }
  if (s.authMethod !== "claude.ai") {
    return fail("claude-plan", "Claude is logged in with an API key, which is billed per request. Run `claude`, type /logout, then /login with your paid Claude plan.");
  }
  const plan = typeof s.subscriptionType === "string" ? s.subscriptionType.trim() : "";
  return plan !== "" && plan !== "free"
    ? ok("claude-plan")
    : fail("claude-plan", `This Claude login is on the ${plan || "free"} plan, which can't run Claude Code. auto-connect needs a paid Claude plan: upgrade at claude.ai/upgrade, then run this again.`);
}

async function claudeAnswersStep(deps: OpsDeps): Promise<StepResult> {
  const r = await tryRun(deps, claudeBinary(deps), ["-p", "Reply with the single word: pong"]);
  return r?.code === 0 && r.stdout.trim() !== ""
    ? ok("claude-answers")
    : fail("claude-answers", "Claude did not answer. Open a terminal, run `claude`, log in with your Claude account, then run doctor again.");
}

async function telegramSendStep(deps: OpsDeps): Promise<StepResult> {
  const token = deps.env.TELEGRAM_BOT_TOKEN;
  const chat = deps.env.TELEGRAM_OWNER_CHAT_ID;
  if (!token || !chat) return fail("telegram-send", "Telegram is not set up yet. Run setup to connect your bot.");
  try {
    const res = await deps.http(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: "auto-connect doctor: Telegram works.", disable_notification: true }),
    });
    if (res.ok) return ok("telegram-send");
  } catch {
    // fall through to the fix
  }
  return fail("telegram-send", "Telegram could not send you a message. Check the bot token and your internet connection, or run setup again.");
}

/** The bot's health URL. Always 127.0.0.1: status and doctor only ever talk to this laptop. */
export function healthUrl(env: OpsDeps["env"]): string {
  return `http://127.0.0.1:${env.PORT ?? "8787"}/healthz`;
}

export async function isRunning(deps: OpsDeps): Promise<boolean> {
  try {
    return (await deps.http(healthUrl(deps.env))).ok;
  } catch {
    return false;
  }
}

async function healthzStep(deps: OpsDeps): Promise<StepResult> {
  return (await isRunning(deps)) ? ok("healthz") : fail("healthz", "The bot is not answering. Start it with: npm run start.");
}

async function linkedinLoginStep(deps: OpsDeps): Promise<StepResult> {
  return (await deps.linkedinProbe()) === "logged_in"
    ? ok("linkedin-login")
    : needHuman("linkedin-login", "LinkedIn is logged out. Run setup and log in to LinkedIn in the browser window that opens.");
}

/** Read-only re-check of the whole install. */
export async function runDoctor(deps: OpsDeps): Promise<StepResult[]> {
  return [
    await nodeStep(deps),
    await gitStep(deps),
    await claudeCliStep(deps),
    billingStep(deps),
    await claudePlanStep(deps),
    await claudeAnswersStep(deps),
    await telegramSendStep(deps),
    await healthzStep(deps),
    await linkedinLoginStep(deps),
  ];
}

/** Is the bot running? Asks /healthz on 127.0.0.1. */
export async function runStatus(deps: OpsDeps): Promise<StepResult[]> {
  return (await isRunning(deps))
    ? [ok("bot-running")]
    : [fail("bot-running", "The bot is not running. Start it with: npm run start.")];
}
