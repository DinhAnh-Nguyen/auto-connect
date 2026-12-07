import { describe, expect, it } from "vitest";
import { decide, parseResolveOutput, score, type Candidate, type Rubric } from "./index.js";

const clear: Rubric = { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true };
const namesake: Rubric = { nameMatch: "exact", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false };
const wrong: Rubric = { nameMatch: "none", companyMatch: "mismatch", titleContextMatch: "mismatch", uniqueResult: false };

const cand = (url: string, rubric: Rubric): Candidate => ({
  name: "Jane Doe",
  title: "Engineer",
  company: "Acme",
  linkedinUrl: url,
  rubric,
});

describe("score", () => {
  it("gives 1 for a perfect rubric and 0 for a wrong one", () => {
    expect(score(clear)).toBe(1);
    expect(score(wrong)).toBe(0);
  });

  it("scores an ambiguous namesake below 0.85", () => {
    expect(score(namesake)).toBeCloseTo(0.6, 5);
  });
});

describe("decide", () => {
  it("connects on a clear match at or above the threshold", () => {
    const r = decide([cand("https://linkedin.com/in/a", clear)], 0.85);
    expect(r.status).toBe("connect");
    if (r.status === "connect") expect(r.top.linkedinUrl).toBe("https://linkedin.com/in/a");
  });

  it("needs confirmation for an ambiguous namesake, with top 3 ranked", () => {
    const r = decide(
      [
        cand("https://linkedin.com/in/w", wrong),
        cand("https://linkedin.com/in/n", namesake),
        cand("https://linkedin.com/in/n2", namesake),
        cand("https://linkedin.com/in/n3", namesake),
      ],
      0.85,
    );
    expect(r.status).toBe("needs_confirmation");
    if (r.status === "needs_confirmation") {
      expect(r.candidates).toHaveLength(3);
      expect(r.candidates.map((c) => c.linkedinUrl)).not.toContain("https://linkedin.com/in/w");
    }
  });

  it("returns error when there are no candidates", () => {
    expect(decide([], 0.85)).toEqual({ status: "error", reason: "no_candidates" });
  });
});

describe("parseResolveOutput", () => {
  it("accepts valid JSON", () => {
    const json = JSON.stringify({ candidates: [cand("https://linkedin.com/in/a", clear)] });
    expect(parseResolveOutput(json).candidates).toHaveLength(1);
  });

  it("rejects malformed JSON", () => {
    expect(() => parseResolveOutput("{not json")).toThrow();
  });

  it("rejects a candidate that carries no rubric or has a bad enum", () => {
    expect(() => parseResolveOutput(JSON.stringify({ candidates: [{ name: "x" }] }))).toThrow();
    const bad = { ...cand("https://linkedin.com/in/a", clear), rubric: { ...clear, nameMatch: "maybe" } };
    expect(() => parseResolveOutput(JSON.stringify({ candidates: [bad] }))).toThrow();
  });
});
