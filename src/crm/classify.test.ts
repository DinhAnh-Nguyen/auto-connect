import { describe, expect, it } from "vitest";
import { classify } from "./classify.js";
import { INTENT_FIXTURES } from "./classify.fixtures.js";

describe("classify", () => {
  it.each(INTENT_FIXTURES.map((f) => [f.text, f.intent] as const))("%s -> %s", (text, intent) => {
    expect(classify(text)).toBe(intent);
  });

  it("never sends a recall- or note-shaped fixture to connect (the rule that protects the LinkedIn budget)", () => {
    const leaks = INTENT_FIXTURES.filter((f) => f.intent !== "connect" && classify(f.text) === "connect");
    expect(leaks).toEqual([]);
  });

  it("covers both languages and every intent", () => {
    for (const intent of ["connect", "recall", "note", "unknown"] as const) {
      for (const lang of ["en", "fr"] as const) {
        expect(INTENT_FIXTURES.filter((f) => f.intent === intent && f.lang === lang).length).toBeGreaterThanOrEqual(4);
      }
    }
  });
});
