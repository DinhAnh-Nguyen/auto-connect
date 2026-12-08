import { describe, expect, it } from "vitest";
import { formatStep, type CommandResult } from "./engine.js";
import { launchdPlist, needsShell, windowsTaskCommand, registerAutostart, removeAutostart, runStart, runStop, runUpdate, type ServiceDeps } from "./service.js";

interface Opts {
  platform: string;
  registered?: boolean;
  botUp?: boolean;
  failCmd?: string;
  files?: Record<string, string>;
}

function fake(o: Opts) {
  const s = { cmds: [] as string[], files: { ...o.files } as Record<string, string>, registered: o.registered ?? false, botUp: o.botUp ?? false, clock: 0, spawned: [] as string[] };
  const res = (code = 0): Promise<CommandResult> => Promise.resolve({ code, stdout: "", stderr: "" });
  const deps: ServiceDeps = {
    env: {},
    platform: o.platform,
    repoDir: o.platform === "win32" ? "C:\\repo" : "/Users/me/repo",
    homeDir: o.platform === "win32" ? "C:\\Users\\me" : "/Users/me",
    run: (cmd, args) => {
      const line = `${cmd} ${args.join(" ")}`;
      s.cmds.push(line);
      if (o.failCmd && line.startsWith(o.failCmd)) return res(1);
      if (cmd === "schtasks") {
        if (args[0] === "/Query") return res(s.registered ? 0 : 1);
        if (args[0] === "/Create") s.registered = true;
        if (args[0] === "/Delete") s.registered = false;
        if (args[0] === "/Run") s.botUp = true;
        if (args[0] === "/End") s.botUp = false;
      }
      if (cmd === "launchctl") {
        if (args[0] === "list") return res(s.registered ? 0 : 1);
        if (args[0] === "load") s.registered = true;
        if (args[0] === "unload") s.registered = false;
        if (args[0] === "start") s.botUp = true;
        if (args[0] === "stop") s.botUp = false;
      }
      if (cmd === "taskkill" || cmd === "kill") s.botUp = false;
      return res();
    },
    http: () => (s.botUp ? Promise.resolve({ ok: true }) : Promise.reject(new Error("ECONNREFUSED"))),
    linkedinProbe: () => Promise.resolve("logged_in"),
    now: () => new Date(Date.UTC(2026, 0, 1) + s.clock),
    sleep: (ms) => {
      s.clock += ms;
      return Promise.resolve();
    },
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
    spawnDetached: (cmd, args) => {
      s.spawned.push(`${cmd} ${args.join(" ")}`);
      s.botUp = true;
      return Promise.resolve(4321);
    },
  };
  return { s, deps };
}

describe("auto-start registration", () => {
  it("Windows: creates a per-user logon task that runs the bot from the repo and logs to a file", async () => {
    const { s, deps } = fake({ platform: "win32" });
    expect(formatStep(await registerAutostart(deps))).toBe("OK autostart");
    const create = s.cmds.find((c) => c.startsWith("schtasks /Create")) ?? "";
    expect(create).toContain("/SC ONLOGON");
    expect(create).toContain("/RL LIMITED");
    expect(create).toContain('cd /d "C:\\repo"');
    expect(create).toContain("npm run serve >> auto-connect.log");
  });

  it("Mac: writes a per-user launchd agent that runs from the repo, logs to a file, and loads it", async () => {
    const { s, deps } = fake({ platform: "darwin" });
    expect(formatStep(await registerAutostart(deps))).toBe("OK autostart");
    const plist = s.files["/Users/me/Library/LaunchAgents/com.auto-connect.plist"] ?? "";
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(plist).toContain("/Users/me/repo/auto-connect.log");
    expect(plist).toContain("npm run serve");
    expect(s.cmds).toContain("launchctl load -w /Users/me/Library/LaunchAgents/com.auto-connect.plist");
  });

  it("is safe to re-run on both systems: nothing is created twice", async () => {
    for (const platform of ["win32", "darwin"]) {
      const { s, deps } = fake({ platform });
      await registerAutostart(deps);
      await registerAutostart(deps);
      expect(s.cmds.filter((c) => /\/Create|launchctl load/.test(c))).toHaveLength(1);
    }
  });

  it("fails with a fix when the OS refuses", async () => {
    const { deps } = fake({ platform: "win32", failCmd: "schtasks /Create" });
    expect(formatStep(await registerAutostart(deps))).toMatch(/^FAIL autostart: /);
  });

  it("removal deletes the task or agent and nothing else, and is fine when none exists", async () => {
    const win = fake({ platform: "win32", registered: true });
    await removeAutostart(win.deps);
    expect(win.s.cmds).toContain("schtasks /Delete /TN auto-connect /F");
    const mac = fake({ platform: "darwin", registered: true, files: { "/Users/me/Library/LaunchAgents/com.auto-connect.plist": "x" } });
    await removeAutostart(mac.deps);
    expect(mac.s.files).toEqual({});
    expect(mac.s.cmds).toContain("launchctl unload -w /Users/me/Library/LaunchAgents/com.auto-connect.plist");
    const none = fake({ platform: "win32" });
    expect(formatStep(await removeAutostart(none.deps))).toBe("OK autostart-removed");
    expect(none.s.cmds.some((c) => c.includes("/Delete"))).toBe(false);
  });

  it("launchd plist has no KeepAlive so stop really stops", () => {
    expect(launchdPlist("/r")).not.toContain("KeepAlive");
  });
});

describe("start and stop", () => {
  it("start uses the scheduler when registered, and does nothing when already running", async () => {
    const reg = fake({ platform: "win32", registered: true });
    expect((await runStart(reg.deps)).map(formatStep)).toEqual(["OK start"]);
    expect(reg.s.cmds).toContain("schtasks /Run /TN auto-connect");
    const up = fake({ platform: "darwin", botUp: true });
    await runStart(up.deps);
    expect(up.s.cmds).toEqual([]);
    expect(up.s.spawned).toEqual([]);
  });

  it("start without auto-start launches a background process and remembers its pid", async () => {
    const { s, deps } = fake({ platform: "darwin" });
    expect((await runStart(deps)).map(formatStep)).toEqual(["OK start"]);
    expect(s.spawned).toEqual(["npm run serve"]);
    expect(s.files["/Users/me/repo/auto-connect.pid"]).toBe("4321");
  });

  it("fails with a fix when the bot never answers", async () => {
    const { deps } = fake({ platform: "win32", registered: true });
    deps.http = () => Promise.reject(new Error("ECONNREFUSED"));
    const [r] = await runStart(deps);
    expect(formatStep(r ?? { status: "OK", step: "none" })).toMatch(/^FAIL start: .*auto-connect\.log/);
  });

  it("stop ends the scheduled run and the background process, per OS", async () => {
    const win = fake({ platform: "win32", registered: true, botUp: true, files: { "C:\\repo\\auto-connect.pid": "4321" } });
    expect((await runStop(win.deps)).map(formatStep)).toEqual(["OK stop"]);
    expect(win.s.cmds).toContain("schtasks /End /TN auto-connect");
    expect(win.s.cmds).toContain("taskkill /PID 4321 /T /F");
    expect(win.s.files).toEqual({});
    const mac = fake({ platform: "darwin", registered: true, botUp: true });
    await runStop(mac.deps);
    expect(mac.s.cmds).toContain("launchctl stop com.auto-connect");
  });

  it("stop is fine when nothing runs, and fails with a fix when the bot keeps answering", async () => {
    expect((await runStop(fake({ platform: "darwin" }).deps)).map(formatStep)).toEqual(["OK stop"]);
    const stuck = fake({ platform: "darwin", botUp: true });
    stuck.deps.http = () => Promise.resolve({ ok: true });
    const [r] = await runStop(stuck.deps);
    expect(formatStep(r ?? { status: "OK", step: "none" })).toMatch(/^FAIL stop: /);
  });
});

describe("update", () => {
  it("pulls, installs, then restarts, in that order", async () => {
    const { s, deps } = fake({ platform: "win32", registered: true, botUp: true });
    expect((await runUpdate(deps)).map(formatStep)).toEqual(["OK git-pull", "OK stop", "OK npm-ci", "OK start"]);
    const order = s.cmds.map((c) => c.split(" ").slice(0, 2).join(" "));
    expect(order.indexOf("git pull")).toBeLessThan(order.indexOf("schtasks /End"));
    expect(order.indexOf("schtasks /End")).toBeLessThan(order.indexOf("npm.cmd ci"));
  });

  it("stops at a failed pull and leaves the running bot alone", async () => {
    const { s, deps } = fake({ platform: "darwin", registered: true, botUp: true, failCmd: "git pull" });
    const out = (await runUpdate(deps)).map(formatStep);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^FAIL git-pull: /);
    expect(s.cmds.some((c) => c.startsWith("launchctl stop"))).toBe(false);
  });

  it("stops at a failed install before restarting", async () => {
    const { deps } = fake({ platform: "darwin", registered: true, botUp: true, failCmd: "npm ci" });
    expect((await runUpdate(deps)).map(formatStep).at(-1)).toMatch(/^FAIL npm-ci: /);
  });
});

describe("windows commands", () => {
  it("the logon task quotes a repo path that contains a space", () => {
    expect(windowsTaskCommand("C:\\Users\\Jane Doe\\auto-connect")).toBe('cmd /c "cd /d "C:\\Users\\Jane Doe\\auto-connect" && npm run serve >> auto-connect.log 2>&1"');
  });

  it("only npm and npx need a shell, and only on Windows", () => {
    expect(needsShell("npm.cmd", "win32")).toBe(true);
    expect(needsShell("npx", "win32")).toBe(true);
    expect(needsShell("git", "win32")).toBe(false);
    expect(needsShell("C:\\Program Files\\claude.exe", "win32")).toBe(false);
    expect(needsShell("npm", "darwin")).toBe(false);
  });
});
