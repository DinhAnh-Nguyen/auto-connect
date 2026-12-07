import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("uses spec defaults", () => {
    expect(loadConfig({})).toEqual({ dailyCap: 5, confidenceThreshold: 0.85 });
  });
  it("reads overrides", () => {
    expect(loadConfig({ DAILY_CAP: "3", CONFIDENCE_THRESHOLD: "0.9" })).toEqual({
      dailyCap: 3,
      confidenceThreshold: 0.9,
    });
  });
  it("rejects invalid values", () => {
    expect(() => loadConfig({ DAILY_CAP: "-1" })).toThrow();
    expect(() => loadConfig({ CONFIDENCE_THRESHOLD: "1.5" })).toThrow();
  });
});
