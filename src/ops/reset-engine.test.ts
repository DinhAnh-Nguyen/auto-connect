import { describe, expect, it } from "vitest";
import { formatStep, type CommandResult } from "./engine.js";
import { parseResetArgs, runReset, type ResetDeps } from "./reset-engine.js";

const REPO = "/Users/me/repo";
const ALL_FILES = {
  [`${REPO}/.browser-profile`]: "profile",
  [`${REPO}/data/auto-connect.db`]: "db",
  [`${REPO}/data/auto-connect.db-wal`]: "wal",
  [`${REPO}/data/auto-connect.db-shm`]: "shm",
  [`${REPO}/.env`]: "env",
  [`${REPO}/auto-connect.log`]: "log",
  [`${REPO}/docs/spec.md`]: "keep",
};

function fake(o: { answer?: string; registered?: boolean } = {}) {
  const s = { files: { ...ALL_FILES } as Record<string, string>, cmds: [] as string[], asked: [] as string[], said: [] as string[], registered: o.registered ?? true };
  const res = (code = 0): Promise<CommandResult> => Promise.resolve({ code, stdout: "", stderr: "" });
  const deps: ResetDeps = {
    env: {},
    platform: "darwin",
    repoDir: REPO,
    homeDir: "/Users/me",
    run: (cmd, args) => {
      s.cmds.push(`${cmd} ${args.join(" ")}`);
      if (cmd === "launchctl" && args[0] === "list") return res(s.registered ? 0 : 1);
      if (cmd === "launchctl" && args[0] === "unload") s.registered = false;
      return res();
    },
    http: () => Promise.reject(new Error("ECONNREFUSED")),
    linkedinProbe: () => Promise.resolve("logged_in"),
    now: () => new Date(0),
    sleep: () => Promise.resolve(),
    ask: (q) => {
      s.asked.push(q);
      return Promise.resolve(o.answer ?? "y");
    },
    fs: {
      read: (p) => Promise.resolve(s.files[p] ?? null),
      write: (p, c) => {
        s.files[p] = c;
        return Promise.resolve();
      },
      remove: (p) => {
        for (const k of Object.keys(s.files)) if (k === p || k.startsWith(`${p}/`)) Reflect.deleteProperty(s.files, k);
        return Promise.resolve();
      },
    },
    spawnDetached: () => Promise.resolve(1),
  };
  return { s, deps };
}

const run = (f: ReturnType<typeof fake>, flags: string[]) => runReset(f.deps, { ...parseResetArgs(flags), say: (l) => f.s.said.push(l) });

describe("reset", () => {
  it("--linkedin wipes only the browser profile", async () => {
    const f = fake();
    const out = await run(f, ["--linkedin", "--yes"]);
    expect(Object.keys(f.s.files).sort()).toEqual(Object.keys(ALL_FILES).filter((k) => !k.endsWith(".browser-profile")).sort());
    expect(out.every((r) => r.status === "OK")).toBe(true);
    expect(f.s.registered).toBe(true);
  });

  it("--data wipes the database (which holds the met log) and nothing else", async () => {
    const f = fake();
    await run(f, ["--data", "--yes"]);
    expect(Object.keys(f.s.files).sort()).toEqual([`${REPO}/.browser-profile`, `${REPO}/.env`, `${REPO}/auto-connect.log`, `${REPO}/docs/spec.md`].sort());
  });

  it("--all wipes profile, data and .env, and removes auto-start", async () => {
    const f = fake();
    await run(f, ["--all", "--yes"]);
    expect(Object.keys(f.s.files).sort()).toEqual([`${REPO}/auto-connect.log`, `${REPO}/docs/spec.md`].sort());
    expect(f.s.registered).toBe(false);
  });

  it("stops the bot before deleting anything", async () => {
    const f = fake();
    await run(f, ["--data", "--yes"]);
    expect(f.s.cmds.some((c) => c.startsWith("launchctl stop"))).toBe(true);
  });

  it("asks first, lists targets, and deletes nothing when the answer is no", async () => {
    const f = fake({ answer: "n" });
    const out = await run(f, ["--all"]);
    expect(f.s.asked).toHaveLength(1);
    expect(f.s.said.join("\n")).toMatch(/\.env/);
    expect(f.s.said.join("\n")).toMatch(/\.browser-profile/);
    expect(f.s.files).toEqual(ALL_FILES);
    expect(formatStep(out[0] ?? { status: "OK", step: "none" })).toMatch(/^FAIL reset-confirm: /);
  });

  it("--yes does not ask, and points to Claude's own /logout", async () => {
    const f = fake();
    await run(f, ["--all", "--yes"]);
    expect(f.s.asked).toHaveLength(0);
    expect(f.s.said.join("\n")).toContain("/logout");
  });

  it("without an option it deletes nothing and says which to use", async () => {
    const f = fake();
    const out = await run(f, ["--yes"]);
    expect(f.s.files).toEqual(ALL_FILES);
    expect(formatStep(out[0] ?? { status: "OK", step: "none" })).toMatch(/^FAIL reset: .*--linkedin/);
  });
});
