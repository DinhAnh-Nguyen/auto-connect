import { describe, expect, it } from "vitest";
import { formatStep, runDoctor, runStatus, type CommandResult, type OpsDeps, type StepResult } from "./engine.js";

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });
/** What `claude auth status` prints (JSON). */
const authStatus = (s: Record<string, unknown>): CommandResult => ok(JSON.stringify(s));

interface Opts {
  cmds?: Record<string, CommandResult>;
  env?: OpsDeps["env"];
  health?: boolean;
  telegramOk?: boolean;
  probe?: "logged_in" | "logged_out";
  noBinaries?: boolean;
}

interface Fake {
  deps: OpsDeps;
  http: string[];
  probeCalls: number;
}

function fake(o: Opts = {}): Fake {
  const f: Fake = { deps: undefined as never, http: [], probeCalls: 0 };
  const cmds: Record<string, CommandResult> = {
    node: ok("v22.3.0"),
    git: ok("git version 2.45"),
    "claude --version": ok("2.1.0"),
    "claude auth": authStatus({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" }),
    claude: ok("pong"),
    ...o.cmds,
  };
  f.deps = {
    env: o.env ?? { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_OWNER_CHAT_ID: "42", PORT: "8787" },
    run: (cmd, args) => {
      if (o.noBinaries) return Promise.reject(new Error("ENOENT"));
      const key = cmd === "claude" && (args[0] === "--version" || args[0] === "auth") ? `claude ${args[0]}` : cmd;
      const r = cmds[key];
      return r ? Promise.resolve(r) : Promise.reject(new Error("ENOENT"));
    },
    http: (url) => {
      f.http.push(url);
      if (url.includes("/healthz")) return o.health === false ? Promise.reject(new Error("ECONNREFUSED")) : Promise.resolve({ ok: true });
      return Promise.resolve({ ok: o.telegramOk !== false });
    },
    linkedinProbe: () => {
      f.probeCalls++;
      return Promise.resolve(o.probe ?? "logged_in");
    },
    now: () => new Date("2026-01-01T00:00:00Z"),
  };
  return f;
}

const lines = (r: StepResult[]): string[] => r.map(formatStep);
const find = (out: string[], step: string): string => out.find((l) => l.includes(` ${step}`)) ?? "";

describe("doctor", () => {
  it("prints OK for every check on a healthy install", async () => {
    expect(lines(await runDoctor(fake().deps))).toEqual([
      "OK node", "OK git", "OK claude-cli", "OK billing-env", "OK claude-plan", "OK claude-answers", "OK telegram-send", "OK healthz", "OK linkedin-login",
    ]);
  });

  it("accepts every paid subscription: Max, Team, Enterprise and plans it has never seen", async () => {
    for (const subscriptionType of ["max", "team", "enterprise", "some-new-plan"]) {
      const out = lines(await runDoctor(fake({ cmds: { "claude auth": authStatus({ loggedIn: true, authMethod: "claude.ai", subscriptionType }) } }).deps));
      expect(find(out, "claude-plan")).toBe("OK claude-plan");
    }
  });

  it("asks the human to log in to Claude when logged out", async () => {
    const out = lines(await runDoctor(fake({ cmds: { "claude auth": authStatus({ loggedIn: false }) } }).deps));
    expect(find(out, "claude-plan")).toMatch(/^NEED_HUMAN claude-plan: .*\/login/);
  });

  it("fails when Claude is logged in with an API key, which bills per request", async () => {
    const out = lines(await runDoctor(fake({ cmds: { "claude auth": authStatus({ loggedIn: true, authMethod: "api_key", subscriptionType: null }) } }).deps));
    expect(find(out, "claude-plan")).toMatch(/^FAIL claude-plan: .*\/logout.*paid Claude plan/);
  });

  it("fails on the free plan or when no plan is reported, since neither runs Claude Code", async () => {
    for (const subscriptionType of ["free", null, ""]) {
      const out = lines(await runDoctor(fake({ cmds: { "claude auth": authStatus({ loggedIn: true, authMethod: "claude.ai", subscriptionType }) } }).deps));
      expect(find(out, "claude-plan")).toMatch(/^FAIL claude-plan: .*paid Claude plan.*claude\.ai\/upgrade/);
    }
  });

  it("fails with an update fix when the login status cannot be read", async () => {
    for (const stdout of ["not json", "null", "42"]) {
      const out = lines(await runDoctor(fake({ cmds: { "claude auth": ok(stdout) } }).deps));
      expect(find(out, "claude-plan")).toMatch(/^FAIL claude-plan: .*claude update/);
    }
  });

  it("fails with one plain fix when Node is too old", async () => {
    const out = lines(await runDoctor(fake({ cmds: { node: ok("v20.1.0") } }).deps));
    expect(out[0]).toBe("FAIL node: Install Node.js 22 or newer from nodejs.org, then run doctor again.");
  });

  it("fails when git or claude are missing", async () => {
    const out = lines(await runDoctor(fake({ noBinaries: true }).deps));
    expect(find(out, "git")).toMatch(/^FAIL git: /);
    expect(find(out, "claude-cli")).toMatch(/^FAIL claude-cli: /);
  });

  it("fails when an API billing variable is set, never echoing its value", async () => {
    const out = lines(await runDoctor(fake({ env: { ANTHROPIC_API_KEY: "sk-secret", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_OWNER_CHAT_ID: "1" } }).deps));
    const line = find(out, "billing-env");
    expect(line).toMatch(/^FAIL billing-env: .*ANTHROPIC_API_KEY/);
    expect(line).not.toContain("sk-secret");
  });

  it("fails when claude -p does not answer", async () => {
    const out = lines(await runDoctor(fake({ cmds: { claude: { code: 1, stdout: "", stderr: "not logged in" } } }).deps));
    expect(find(out, "claude-answers")).toMatch(/^FAIL claude-answers: .*log in/i);
  });

  it("fails when Telegram cannot send, and when no owner is known yet", async () => {
    expect(find(lines(await runDoctor(fake({ telegramOk: false }).deps)), "telegram-send")).toMatch(/^FAIL/);
    const out = lines(await runDoctor(fake({ env: { TELEGRAM_BOT_TOKEN: "t" } }).deps));
    expect(find(out, "telegram-send")).toMatch(/^FAIL telegram-send: .*setup/);
  });

  it("fails healthz and points to start when the bot is down", async () => {
    const out = lines(await runDoctor(fake({ health: false }).deps));
    expect(find(out, "healthz")).toMatch(/^FAIL healthz: .*npm run start/);
  });

  it("asks the human to log in when LinkedIn is logged out", async () => {
    const out = lines(await runDoctor(fake({ probe: "logged_out" }).deps));
    expect(find(out, "linkedin-login")).toMatch(/^NEED_HUMAN linkedin-login: /);
  });

  it("uses only the login-state probe for LinkedIn", async () => {
    const f = fake();
    await runDoctor(f.deps);
    expect(f.probeCalls).toBe(1);
    expect(f.http.some((u) => u.includes("linkedin"))).toBe(false);
  });
});

describe("status", () => {
  it("reports running via 127.0.0.1", async () => {
    const f = fake();
    expect(lines(await runStatus(f.deps))).toEqual(["OK bot-running"]);
    expect(f.http).toEqual(["http://127.0.0.1:8787/healthz"]);
  });

  it("reports not running and points to start", async () => {
    expect(lines(await runStatus(fake({ health: false }).deps))).toEqual([
      "FAIL bot-running: The bot is not running. Start it with: npm run start.",
    ]);
  });
});
