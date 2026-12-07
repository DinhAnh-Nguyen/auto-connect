import { describe, expect, it } from "vitest";
import { classifyFailure, failureFromOutput, parseActReply } from "./claude.js";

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
