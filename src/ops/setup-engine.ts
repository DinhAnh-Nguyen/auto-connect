import {
  billingStep,
  claudePlanStep,
  claudeCliStep,
  fail,
  gitStep,
  needHuman,
  nodeStep,
  ok,
  runDoctor,
  type LoginState,
  type StepResult,
} from "./engine.js";
import { DEFAULT_DAILY_CAP, DEFAULT_MESSAGE_CAP, DEFAULT_SEARCH_CAP } from "../config.js";
import { inRepo, registerAutostart, startBot, type ServiceDeps } from "./service.js";

/** Deps for setup: the doctor deps plus a file system, prompts, a clock sleeper and the LinkedIn login window. */
export interface SetupDeps extends ServiceDeps {
  /** Asks the person one question (interactive mode only). */
  ask(question: string): Promise<string>;
  sleep(ms: number): Promise<void>;
  randomToken(): string;
  /**
   * Opens a visible browser with the bot's profile and waits until the LinkedIn feed loads or the timeout passes.
   * Never searches, opens a profile or clicks.
   */
  linkedinLogin(timeoutMs: number): Promise<LoginState | "no_chrome">;
}

export interface SetupOptions {
  telegramToken?: string | undefined;
  yes: boolean;
  help?: boolean;
  /** Start the bot at login (default yes). */
  autostart?: "yes" | "no" | undefined;
  /** Called as soon as a step needs the person, before the engine waits. */
  emit?: (r: StepResult) => void;
}

export const SETUP_HELP = `Set up auto-connect on this computer. Agents: the owner only needs to say "Set up auto-connect for me."

Usage: npm run setup -- [options]
  --telegram-token <token>  Bot token from @BotFather (otherwise setup asks for it)
  --yes                     Do not ask questions; stop with NEED_HUMAN where a person is needed
  --autostart yes|no        Start the bot at login and now (default yes; asked when you run setup by hand)
  --help                    Show this text

Output is one line per step: OK <step>, NEED_HUMAN <step>: <instruction>, FAIL <step>: <fix>.
Safe to run again: steps already done are skipped.`;

export function parseSetupArgs(argv: string[]): SetupOptions {
  const o: SetupOptions = { yes: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--yes") o.yes = true;
    else if (a === "--help") o.help = true;
    else if (a === "--telegram-token") o.telegramToken = argv[++i];
    else if (a === "--autostart") {
      const v = argv[++i];
      if (v === "yes" || v === "no") o.autostart = v;
    }
  }
  return o;
}

const TELEGRAM_WAIT_MS = 5 * 60_000;
const LOGIN_WAIT_MS = 5 * 60_000;
const POLL_EVERY_MS = 2_000;
const PLACEHOLDER = /^change-me/;

function parseEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m?.[1]) out[m[1]] = (m[2] ?? "").trim();
  }
  return out;
}

function setVar(content: string, key: string, value: string): string {
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(content)) return content.replace(re, () => `${key}=${value}`);
  return `${content}${content === "" || content.endsWith("\n") ? "" : "\n"}${key}=${value}\n`;
}

const tg = (token: string, method: string): string => `https://api.telegram.org/bot${token}/${method}`;

interface TelegramUpdate {
  update_id: number;
  message?: { chat?: { id?: number; type?: string } };
}

function privateChat(json: unknown): { updateId: number; chatId: number } | null {
  const result = (json as { result?: TelegramUpdate[] } | undefined)?.result;
  for (const u of result ?? []) {
    if (u.message?.chat?.type === "private" && typeof u.message.chat.id === "number") return { updateId: u.update_id, chatId: u.message.chat.id };
  }
  return null;
}

async function pollOwnerChat(deps: SetupDeps, token: string): Promise<number | null> {
  const deadline = deps.now().getTime() + TELEGRAM_WAIT_MS;
  while (deps.now().getTime() < deadline) {
    try {
      const res = await deps.http(`${tg(token, "getUpdates")}?timeout=0`);
      const found = privateChat(res.json);
      if (found) {
        // Mark the update as read so the bot does not treat it as a request later.
        await deps.http(`${tg(token, "getUpdates")}?offset=${String(found.updateId + 1)}&timeout=0`).catch(() => undefined);
        return found.chatId;
      }
    } catch {
      // Network blip: keep waiting until the deadline.
    }
    await deps.sleep(POLL_EVERY_MS);
  }
  return null;
}

/**
 * One command from a fresh clone to a working bot. Every step checks first and skips when already done.
 * Stops at the first FAIL or NEED_HUMAN that cannot be resolved here; never sends a request, searches or clicks on LinkedIn.
 */
export async function runSetup(deps: SetupDeps, opts: SetupOptions): Promise<StepResult[]> {
  const results: StepResult[] = [];
  const stop = (r: StepResult): StepResult[] => [...results, r];
  const emit = (r: StepResult): void => opts.emit?.(r);

  for (const step of [await nodeStep(deps), await gitStep(deps), await claudeCliStep(deps), billingStep(deps), await claudePlanStep(deps)]) {
    if (step.status !== "OK") return stop(step);
    results.push(step);
  }

  const envPath = inRepo(deps, ".env");
  const existing = await deps.fs.read(envPath);
  let envText = existing ?? (await deps.fs.read(inRepo(deps, ".env.example"))) ?? "";
  const saved = parseEnv(envText);

  // Telegram token.
  let token = opts.telegramToken ?? (saved.TELEGRAM_BOT_TOKEN || deps.env.TELEGRAM_BOT_TOKEN);
  if (!token && !opts.yes) token = (await deps.ask("Paste your Telegram bot token (from @BotFather): ")).trim();
  if (!token) {
    return stop(needHuman("telegram-token", "Open Telegram, message @BotFather, send /newbot, then run setup again with --telegram-token <the token it gives you>."));
  }
  let tokenOk: boolean;
  try {
    tokenOk = (await deps.http(tg(token, "getMe"))).ok;
  } catch {
    tokenOk = false;
  }
  if (!tokenOk) {
    return stop(fail("telegram-token", "Telegram did not accept that token. Copy it again from @BotFather (or send /token there), check your internet connection, then run setup again."));
  }
  results.push(ok("telegram-token"));

  // .env: token, random AUTH_TOKEN, safe caps. Never asked about.
  envText = setVar(envText, "TELEGRAM_BOT_TOKEN", token);
  const auth = parseEnv(envText).AUTH_TOKEN;
  if (!auth || PLACEHOLDER.test(auth)) envText = setVar(envText, "AUTH_TOKEN", deps.randomToken());
  const have = parseEnv(envText);
  if (!have.DAILY_CAP) envText = setVar(envText, "DAILY_CAP", String(DEFAULT_DAILY_CAP));
  if (!have.SEARCH_CAP) envText = setVar(envText, "SEARCH_CAP", String(DEFAULT_SEARCH_CAP));
  if (!have.MESSAGE_CAP) envText = setVar(envText, "MESSAGE_CAP", String(DEFAULT_MESSAGE_CAP));
  if (envText !== existing) await deps.fs.write(envPath, envText);

  // Owner chat id.
  let chatId = parseEnv(envText).TELEGRAM_OWNER_CHAT_ID || deps.env.TELEGRAM_OWNER_CHAT_ID;
  if (!chatId) {
    emit(needHuman("telegram-message", "Send any message to your bot in Telegram now (open the bot and type hi). Waiting for it."));
    const found = await pollOwnerChat(deps, token);
    if (found === null) {
      return stop(needHuman("telegram-message", "No message arrived in 5 minutes. Open your bot in Telegram, send it hi, then run setup again."));
    }
    chatId = String(found);
    envText = setVar(envText, "TELEGRAM_OWNER_CHAT_ID", chatId);
    await deps.fs.write(envPath, envText);
  }
  results.push(ok("telegram-message"));

  // LinkedIn login: probe is a feed page load only; the window waits for the feed.
  if ((await deps.linkedinProbe()) === "logged_in") {
    results.push(ok("linkedin-login"));
  } else {
    emit(
      needHuman(
        "linkedin-login",
        "A browser window is opening: log in to LinkedIn there and finish any 2FA, verification code or 'unusual login' check until your feed shows. Waiting up to 5 minutes.",
      ),
    );
    const login = await deps.linkedinLogin(LOGIN_WAIT_MS);
    if (login === "no_chrome") {
      return stop(fail("linkedin-login", "Google Chrome is needed for the LinkedIn window. Install Google Chrome from https://www.google.com/chrome and run setup again."));
    }
    if (login !== "logged_in") {
      return stop(needHuman("linkedin-login", "LinkedIn did not reach your feed in time. Finish the login or verification in the window (do not click anything else), then run setup again."));
    }
    results.push(ok("linkedin-login"));
  }

  // Auto-start at login (default yes), then start the bot now so the final doctor pass can check healthz.
  // With --autostart no setup leaves the bot stopped, so healthz is left out of the final pass.
  let wantAutostart = opts.autostart;
  if (wantAutostart === undefined && !opts.yes) {
    const answer = (await deps.ask("Start auto-connect automatically when you log in? (Y/n) ")).trim().toLowerCase();
    wantAutostart = answer === "n" || answer === "no" ? "no" : "yes";
  }
  const autostart = wantAutostart !== "no";
  if (autostart) {
    for (const step of [await registerAutostart(deps), await startBot(deps)]) {
      if (step.status !== "OK") return stop(step);
      results.push(step);
    }
  }

  // Final doctor checks against the new .env.
  const env = { ...deps.env, ...parseEnv(envText) };
  const done = new Set(results.map((r) => r.step));
  const doctor = (await runDoctor({ ...deps, env })).filter((r) => (autostart || r.step !== "healthz") && !(done.has(r.step) && r.status === "OK"));
  const bad = doctor.find((r) => r.status !== "OK");
  results.push(...doctor);
  if (bad) return results;

  try {
    const sent = await deps.http(tg(token, "sendMessage"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: "✅ auto-connect is ready" }),
    });
    if (!sent.ok) throw new Error("not ok");
  } catch {
    return [...results, fail("ready", "Everything checks out but Telegram would not take the ready message. Run doctor to see why.")];
  }
  return [...results, ok("ready")];
}
