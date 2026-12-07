import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("applies defaults and coerces numbers", () => {
    const c = loadConfig({ AUTH_TOKEN: "x".repeat(20), PORT: "9000" });
    expect(c).toMatchObject({ port: 9000, dailyCap: 5, threshold: 0.85, dbPath: "data/auto-connect.db" });
  });

  it("rejects a missing or short token", () => {
    expect(() => loadConfig({})).toThrow(/AUTH_TOKEN/);
    expect(() => loadConfig({ AUTH_TOKEN: "short" })).toThrow(/AUTH_TOKEN/);
  });
});
