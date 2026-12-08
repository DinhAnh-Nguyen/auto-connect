import { describe, expect, it } from "vitest";
import { claudeBin, claudeEnv, claudeModel, cleanNote, NOTE_MAX, classifyFailure, parseSearchReply, failureFromOutput, parseActReply, claudeArgs, ACT_TOOLS, PROBE_TOOLS, RESOLVE_TOOLS, MCP_CONFIG_PATH } from "./claude.js";

describe("parseActReply", () => {
  it.each([
    ["CONNECTED", "connected"],
    ["PENDING", "pending"],
    ["ALREADY_CONNECTED", "already_connected"],
    ["CHECKPOINT", "checkpoint"],
    ["Sent. Result: Pending", "pending"],
    ["something unexpected", "checkpoint"],
  ] as const)("%s -> %s", (text, expected) => {
    expect(parseActReply(text)).toBe(expected);
  });
});

describe("classifyFailure", () => {
  it("recognises rate limits and expired auth", () => {
    expect(classifyFailure("Claude usage limit reached")).toBe("rate_limit");
    expect(classifyFailure("Not logged in. Please run /login")).toBe("auth_expired");
    expect(classifyFailure("boom")).toBeUndefined();
  });
});

describe("failureFromOutput", () => {
  it("maps unclassified output to a non-retried error", () => {
    expect(failureFromOutput("boom")).toBe("error");
    expect(failureFromOutput("Claude usage limit reached")).toBe("rate_limit");
  });
});

describe("claudeBin", () => {
  it("prefers CLAUDE_BIN", () => {
    expect(claudeBin({ CLAUDE_BIN: "/opt/claude" }, "win32")).toBe("/opt/claude");
  });
  it("uses plain claude off Windows", () => {
    expect(claudeBin({}, "linux")).toBe("claude");
  });
});

describe("parseSearchReply", () => {
  it("JSON that mentions checkpoint is still results", () => {
    expect(parseSearchReply('No checkpoint shown. {"candidates":[]}').kind).toBe("results");
  });
  it("a bare CHECKPOINT reply is a checkpoint", () => {
    expect(parseSearchReply(" CHECKPOINT. ").kind).toBe("checkpoint");
  });
});

describe("claudeModel", () => {
  it("defaults to sonnet and honours CLAUDE_MODEL", () => {
    expect(claudeModel({})).toBe("sonnet");
    expect(claudeModel({ CLAUDE_MODEL: " haiku " })).toBe("haiku");
  });
});

describe("claudeEnv", () => {
  it("drops API billing vars so claude -p uses the Pro login", () => {
    const env = claudeEnv({ ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", PATH: "/bin" });
    expect(env).toEqual({ PATH: "/bin" });
  });
});

describe("cleanNote", () => {
  it("strips wrapping quotes and keeps short notes as they are", () => {
    expect(cleanNote('"Hi Jane, great meeting you!"')).toBe("Hi Jane, great meeting you!");
  });
  it("cuts long notes to 200 characters at a word boundary", () => {
    const note = cleanNote("word ".repeat(80));
    expect(note.length).toBeLessThanOrEqual(NOTE_MAX);
    expect(note.endsWith("word")).toBe(true);
  });
});

describe("claudeArgs", () => {
  it("gives browser steps the repo MCP config and strict mode", () => {
    const args = claudeArgs("go", ACT_TOOLS);
    const i = args.indexOf("--mcp-config");
    expect(args[i + 1]).toBe(MCP_CONFIG_PATH);
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--allowedTools");
  });

  it("the login probe may only navigate and read: no wildcard, no click or type tools", () => {
    const args = claudeArgs("go", PROBE_TOOLS);
    const allowed = (args[args.indexOf("--allowedTools") + 1] ?? "").split(",");
    expect(allowed).toEqual(["mcp__playwright__browser_navigate", "mcp__playwright__browser_snapshot"]);
    expect(PROBE_TOOLS).not.toMatch(/\*|click|type|fill|evaluate|press|run_code/);
    expect(args).toContain("--strict-mcp-config");
  });

  it("leaves non-browser steps without MCP flags", () => {
    expect(claudeArgs("go", RESOLVE_TOOLS)).not.toContain("--mcp-config");
    expect(claudeArgs("go", "")).not.toContain("--strict-mcp-config");
  });
});