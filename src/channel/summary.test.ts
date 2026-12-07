import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.js";
import { computeWeeklySummary, renderSummary } from "./summary.js";

function seed() {
  let t = new Date("2026-03-02T10:00:00Z");
  const store = openStore({ path: ":memory:", now: () => t });
  const at = (iso: string) => {
    t = new Date(iso);
  };
  return { store, at };
}

describe("weekly summary", () => {
  it("computes p95 latency, confirmation rate, errors and cap use", () => {
    const { store, at } = seed();
    // 20 jobs, latencies 1..20 minutes; job 1 needs confirmation, job 2 errors, job 3 connected.
    for (let i = 1; i <= 20; i++) {
      at("2026-03-02T10:00:00Z");
      const j = store.enqueue({ query: `p${String(i)}` });
      at(new Date(Date.parse("2026-03-02T10:00:00Z") + i * 60_000).toISOString());
      if (i === 1) store.setStatus(j.id, "needs_confirmation", { candidates: [{ name: "a", linkedinUrl: "https://l/a", rubric: { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false }, confidence: 0.5 }] });
      else if (i === 2) store.setStatus(j.id, "error");
      else if (i === 3) store.setStatus(j.id, "connected", { linkedinUrl: "u3" });
      else store.setStatus(j.id, "already_connected");
      store.markPushed(j.id);
    }
    at("2026-03-05T10:00:00Z");
    const s = computeWeeklySummary(store, { now: new Date("2026-03-05T10:00:00Z"), dailyCap: 5 });
    expect(s).toEqual({
      jobs: 20,
      p95LatencyMin: 19,
      confirmationRate: 0.05,
      errors: 1,
      capUsedToday: 0,
      dailyCap: 5,
    });
  });

  it("ignores jobs older than 7 days and handles an empty week", () => {
    const { store } = seed();
    store.enqueue({ query: "old" });
    const s = computeWeeklySummary(store, { now: new Date("2026-03-20T00:00:00Z"), dailyCap: 5 });
    expect(s.jobs).toBe(0);
    expect(s.p95LatencyMin).toBeNull();
  });

  it("renders EN and FR", () => {
    const s = { jobs: 20, p95LatencyMin: 4.5, confirmationRate: 0.05, errors: 1, capUsedToday: 2, dailyCap: 5 };
    expect(renderSummary(s, "en")).toMatchInlineSnapshot(`
      "Weekly summary
      Requests: 20
      p95 latency: 4.5 min (target 5 min)
      Confirmation rate: 5%
      Errors: 1
      Daily cap used today: 2/5"
    `);
    expect(renderSummary(s, "fr")).toMatchInlineSnapshot(`
      "Résumé de la semaine
      Demandes : 20
      Latence p95 : 4.5 min (objectif 5 min)
      Taux de confirmation : 5%
      Erreurs : 1
      Limite quotidienne utilisée aujourd'hui : 2/5"
    `);
  });
});
