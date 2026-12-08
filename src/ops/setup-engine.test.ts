import { describe, expect, it } from "vitest";
import { formatStep, type CommandResult, type StepResult } from "./engine.js";
import { DEFAULT_DAILY_CAP, DEFAULT_SEARCH_CAP } from "../config.js";
import { parseSetupArgs, runSetup, SETUP_HELP, type SetupDeps } from "./setup-engine.js";

const ENV = "C:/repo\\.env";
const ENV_EXAMPLE = "C:/repo\\.env.example";
const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });
const EXAMPLE = "AUTH_TOKEN=change-me-long-random-string\nDAILY_CAP=5\nSEARCH_CAP=15\nTELEGRAM_BOT_TOKEN=\nTELEGRAM_OWNER_CHAT_ID=\n";

interface Opts {
  files?: Record<string, string>;
  env?: Record<string, string | undefined>;
  noBinaries?: boolean;
  messageAfterPolls?: number;
  loggedIn?: boolean;
  loginSucceeds?: boolean;
  noChrome?: boolean;
  answers?: string[];
  /** What `claude auth status` reports. */
  claudeAuth?: Record<string, unknown>;
}

function fake(o: Opts = {}) {
  const s = {
    files: { [ENV_EXAMPLE]: EXAMPLE, ...o.files } as Record<string, string>,
    http: [] as string[],
    sent: [] as string[],
    emitted: [] as string[],
    polls: 0,
    loginCalls: 0,
    asked: 0,
    loggedIn: o.loggedIn ?? false,
    clock: 0,
    botUp: false,
    registered: false,
    cmds: [] as string[],
  };
  const deps: SetupDeps = {
    env: o.env ?? {},
    run: (cmd, args) => {
      s.cmds.push(`${cmd} ${args.join(" ")}`);
      if (cmd === "schtasks") {
        if (args[0] === "/Create") s.registered = true;
        if (args[0] === "/Run") s.botUp = true;
        return Promise.resolve({ code: args[0] === "/Query" && !s.registered ? 1 : 0, stdout: "", stderr: "" });
      }
      if (o.noBinaries) return Promise.reject(new Error("ENOENT"));
      if (cmd === "node") return Promise.resolve(ok("v22.3.0"));
      if (cmd === "git") return Promise.resolve(ok("git version 2.45"));
      if (args[0] === "auth") return Promise.resolve(ok(JSON.stringify(o.claudeAuth ?? { loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })));
      return Promise.resolve(args[0] === "--version" ? ok("2.1.0") : ok("pong"));
    },
    http: (url, init) => {
      s.http.push(url);
      if (url.includes("/healthz")) return s.botUp ? Promise.resolve({ ok: true }) : Promise.reject(new Error("ECONNREFUSED"));
      if (url.includes("/getMe")) return Promise.resolve({ ok: url.includes("good:token") });
      if (url.includes("/getUpdates")) {
        s.polls++;
        const ready = s.polls > (o.messageAfterPolls ?? 1);
        const result = ready
          ? [
              { update_id: 7, message: { chat: { id: 555, type: "group" } } },
              { update_id: 8, message: { chat: { id: 42, type: "private" } } },
            ]
          : [];
        return Promise.resolve({ ok: true, json: { ok: true, result } });
      }
      if (url.includes("/sendMessage")) s.sent.push(init?.body ?? "");
      return Promise.resolve({ ok: true });
    },
    linkedinProbe: () => Promise.resolve(s.loggedIn ? "logged_in" : "logged_out"),
    now: () => new Date(Date.UTC(2026, 0, 1) + s.clock),
    fs: {
      read: (p) => Promise.resolve(s.files[p] ?? null),
      write: (p, c) => {
        s.files[p] = c;
        return Promise.resolve();
      },
      remove: (p) => {
        Reflect.deleteProperty(s.files, p);
        return Promise.resolve();
      },
    },
    platform: "win32",
    repoDir: "C:/repo",
    homeDir: "C:/Users/me",
    spawnDetached: () => {
      s.botUp = true;
      return Promise.resolve(99);
    },
    ask: () => Promise.resolve(o.answers?.[s.asked++] ?? ""),
    sleep: (ms) => {
      s.clock += ms;
      return Promise.resolve();
    },
    randomToken: () => "random-token-abc",
    linkedinLogin: () => {
      s.loginCalls++;
      if (o.noChrome) return Promise.resolve("no_chrome");
      if (o.loginSucceeds !== false) s.loggedIn = true;
      return Promise.resolve(o.loginSucceeds !== false ? "logged_in" : "logged_out");
    },
  };
  const run = (args: Partial<Parameters<typeof runSetup>[1]> = {}) =>
    runSetup(deps, { telegramToken: "good:token", yes: true, emit: (r) => s.emitted.push(formatStep(r)), ...args });
  return { s, deps, run };
}

const lines = (r: StepResult[]): string[] => r.map(formatStep);
const find = (out: string[], step: string): string => out.find((l) => l.includes(` ${step}`)) ?? "";

describe("setup", () => {
  it("takes a fresh install to ready: saves chat id, writes .env with safe defaults and a random token", async () => {
    const f = fake();
    const out = lines(await f.run());
    expect(out.filter((l) => !l.startsWith("OK "))).toEqual([]);
    expect(f.s.emitted).toContain("NEED_HUMAN telegram-message: Send any message to your bot in Telegram now (open the bot and type hi). Waiting for it.");
    const env = f.s.files[ENV] ?? "";
    expect(env).toContain("TELEGRAM_OWNER_CHAT_ID=42");
    expect(env).toContain("TELEGRAM_BOT_TOKEN=good:token");
    expect(env).toContain("AUTH_TOKEN=random-token-abc");
    expect(env).not.toContain("change-me");
    expect(env).toContain("DAILY_CAP=5");
    expect(env).toContain("SEARCH_CAP=15");
    expect(f.s.sent.some((b) => b.includes("✅ auto-connect is ready"))).toBe(true);
    expect(out[out.length - 1]).toBe("OK ready");
  });

  it("fails with a fix when a tool is missing, and writes nothing", async () => {
    const f = fake({ noBinaries: true });
    const out = lines(await f.run());
    expect(find(out, "node")).toMatch(/^FAIL node: /);
    expect(f.s.files[ENV]).toBeUndefined();
    expect(f.s.http).toEqual([]);
  });

  it("fails when an API billing variable is set", async () => {
    const out = lines(await fake({ env: { ANTHROPIC_API_KEY: "sk-x" } }).run());
    expect(find(out, "billing-env")).toMatch(/^FAIL billing-env: .*ANTHROPIC_API_KEY/);
  });

  it("stops at claude-plan before Telegram when Claude is logged out or not on Pro or Max", async () => {
    const loggedOut = fake({ claudeAuth: { loggedIn: false } });
    expect(lines(await loggedOut.run()).at(-1)).toMatch(/^NEED_HUMAN claude-plan: .*\/login/);
    expect(loggedOut.s.http).toEqual([]);
    const apiKey = fake({ claudeAuth: { loggedIn: true, authMethod: "api_key" } });
    expect(lines(await apiKey.run()).at(-1)).toMatch(/^FAIL claude-plan: /);
    expect(apiKey.s.http).toEqual([]);
  });

  it("fails with a fix on a bad Telegram token and does not wait for a message", async () => {
    const f = fake();
    const out = lines(await f.run({ telegramToken: "bad" }));
    expect(find(out, "telegram-token")).toMatch(/^FAIL telegram-token: .*BotFather/);
    expect(f.s.polls).toBe(0);
    expect(f.s.files[ENV]).toBeUndefined();
  });

  it("with no token and --yes, asks the human to create a bot; without --yes it asks the question", async () => {
    const a = fake();
    expect(find(lines(await a.run({ telegramToken: undefined })), "telegram-token")).toMatch(/^NEED_HUMAN telegram-token: .*--telegram-token/);
    const b = fake({ answers: ["good:token"] });
    const out = lines(await b.run({ telegramToken: undefined, yes: false }));
    expect(b.s.asked).toBe(2); // the token, then the auto-start question
    expect(find(out, "telegram-token")).toBe("OK telegram-token");
  });

  it("stays NEED_HUMAN when no private message arrives before the timeout", async () => {
    const f = fake({ messageAfterPolls: 1_000_000 });
    const out = lines(await f.run());
    expect(find(out, "telegram-message")).toMatch(/^NEED_HUMAN telegram-message: .*run setup again/);
    expect(f.s.loginCalls).toBe(0);
  });

  it("opens the LinkedIn login window when logged out, with a clear instruction", async () => {
    const f = fake();
    await f.run();
    expect(f.s.loginCalls).toBe(1);
    expect(f.s.emitted.find((l) => l.startsWith("NEED_HUMAN linkedin-login"))).toMatch(/2FA|verification/i);
  });

  it("gives an instruction when the login times out or needs an unusual-login check", async () => {
    const f = fake({ loginSucceeds: false });
    const out = lines(await f.run());
    expect(find(out, "linkedin-login")).toMatch(/^NEED_HUMAN linkedin-login: .*run setup again/);
    expect(f.s.sent).toEqual([]);
  });

  it("tells the person to install Chrome instead of crashing when the login window cannot open", async () => {
    const f = fake({ noChrome: true });
    const out = lines(await f.run());
    expect(find(out, "linkedin-login")).toMatch(/^FAIL linkedin-login: .*Install Google Chrome from https:\/\/www\.google\.com\/chrome and run setup again/);
    expect(f.s.sent).toEqual([]);
  });

  it("opens the login window when the probe reports a checkpoint or logged-out page", async () => {
    const f = fake({ loggedIn: false });
    await f.run();
    expect(f.s.loginCalls).toBe(1);
  });

  it("writes the same cap defaults the config uses", async () => {
    const f = fake({ files: { [ENV_EXAMPLE]: "AUTH_TOKEN=x\n" } });
    await f.run();
    expect(f.s.files[ENV]).toContain(`DAILY_CAP=${String(DEFAULT_DAILY_CAP)}`);
    expect(f.s.files[ENV]).toContain(`SEARCH_CAP=${String(DEFAULT_SEARCH_CAP)}`);
  });

  it("asks about auto-start when run by hand, and skips the question with --yes or --autostart", async () => {
    const asked = fake({ loggedIn: true, answers: ["n"] });
    const out = lines(await asked.run({ yes: false }));
    expect(asked.s.asked).toBe(1);
    expect(out.some((l) => l.includes("autostart"))).toBe(false);
    const yes = fake({ loggedIn: true });
    await yes.run();
    expect(yes.s.asked).toBe(0);
    const flag = fake({ loggedIn: true, answers: ["y"] });
    await flag.run({ yes: false, autostart: "no" });
    expect(flag.s.asked).toBe(0);
  });

  it("is safe to re-run: done steps are skipped and the token is kept", async () => {
    const f = fake();
    await f.run();
    const polls = f.s.polls;
    const logins = f.s.loginCalls;
    const envBefore = f.s.files[ENV];
    f.deps.randomToken = () => "different";
    const out = lines(await f.run());
    expect(out.filter((l) => !l.startsWith("OK "))).toEqual([]);
    expect(f.s.polls).toBe(polls);
    expect(f.s.loginCalls).toBe(logins);
    expect(f.s.files[ENV]).toBe(envBefore);
  });

  it("registers auto-start and starts the bot by default, then healthz passes in the final doctor", async () => {
    const { s, run } = fake({ loggedIn: true });
    const out = lines(await run());
    expect(out).toContain("OK autostart");
    expect(out).toContain("OK start");
    expect(out).toContain("OK healthz");
    expect(s.cmds.filter((c) => c.startsWith("schtasks /Create"))).toHaveLength(1);
  });

  it("with --autostart no it registers nothing, starts nothing and skips healthz", async () => {
    const { s, run } = fake({ loggedIn: true });
    const out = lines(await run({ autostart: "no" }));
    expect(out.at(-1)).toBe("OK ready");
    expect(out.some((l) => /autostart|start|healthz/.test(l.split(":")[0] ?? ""))).toBe(false);
    expect(s.cmds.some((c) => c.startsWith("schtasks"))).toBe(false);
    expect(s.botUp).toBe(false);
  });

  it("re-running setup registers auto-start only once", async () => {
    const { s, run } = fake({ loggedIn: true });
    await run();
    await run();
    expect(s.cmds.filter((c) => c.startsWith("schtasks /Create"))).toHaveLength(1);
  });

  it("never talks to LinkedIn over HTTP", async () => {
    const f = fake();
    await f.run();
    expect(f.s.http.some((u) => u.includes("linkedin"))).toBe(false);
  });
});

describe("setup flags", () => {
  it("parses --telegram-token, --yes and --help", () => {
    expect(parseSetupArgs(["--telegram-token", "1:a", "--yes"])).toMatchObject({ telegramToken: "1:a", yes: true, help: false });
    expect(parseSetupArgs(["--help"]).help).toBe(true);
  });
  it("--autostart parses yes and no", () => {
    expect(parseSetupArgs(["--autostart", "yes"]).autostart).toBe("yes");
  });
  it("help mentions the agent instruction", () => {
    expect(SETUP_HELP).toContain("Set up auto-connect for me.");
  });
});
