import type { ScoredCandidate } from "../resolve/index.js";
import { describe, expect, it } from "vitest";
import { openStore } from "./store.js";

function setup(startIso = "2026-03-10T15:00:00Z", timeZone = "UTC") {
  let now = new Date(startIso);
  const store = openStore({ path: ":memory:", now: () => now, timeZone });
  return {
    store,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
  };
}

describe("queue", () => {
  it("enqueues a queued job and serves jobs oldest first", () => {
    const { store, setNow } = setup();
    const a = store.enqueue({ query: "Ada at Acme" });
    setNow("2026-03-10T15:01:00Z");
    const b = store.enqueue({ query: "Bob", note: "met at X" });
    expect(a.status).toBe("queued");
    expect(b.note).toBe("met at X");
    expect(store.nextJob()?.id).toBe(a.id);
    store.setStatus(a.id, "running");
    expect(store.nextJob()?.id).toBe(b.id);
  });

  it("returns the original job for a repeated idempotency key", () => {
    const { store } = setup();
    const a = store.enqueue({ query: "Ada", idempotencyKey: "k1" });
    const b = store.enqueue({ query: "Ada again", idempotencyKey: "k1" });
    expect(b.id).toBe(a.id);
  });

  it("records timings and confidence", () => {
    const { store, setNow } = setup();
    const j = store.enqueue({ query: "Ada" });
    setNow("2026-03-10T15:00:10Z");
    store.setStatus(j.id, "running");
    setNow("2026-03-10T15:01:00Z");
    store.setStatus(j.id, "connected", { confidence: 0.92, linkedinUrl: "https://linkedin.com/in/ada" });
    setNow("2026-03-10T15:01:05Z");
    store.markPushed(j.id);
    expect(store.getJob(j.id)).toMatchObject({
      status: "connected",
      confidence: 0.92,
      linkedinUrl: "https://linkedin.com/in/ada",
      createdAt: "2026-03-10T15:00:00.000Z",
      startedAt: "2026-03-10T15:00:10.000Z",
      pushedAt: "2026-03-10T15:01:05.000Z",
    });
  });

  it("stores candidates for needs_confirmation", () => {
    const { store } = setup();
    const j = store.enqueue({ query: "Ada" });
    store.setStatus(j.id, "needs_confirmation", { candidates: [cand("u1"), cand("u2")] });
    expect(store.getJob(j.id)?.candidates).toEqual([cand("u1"), cand("u2")]);
  });
});

describe("capUsedToday", () => {
  it("counts only connect actions made today in the configured timezone", () => {
    // 23:30 on Mar 10 in Los Angeles (UTC-7) is 06:30 UTC on Mar 11.
    const { store, setNow } = setup("2026-03-11T06:30:00Z", "America/Los_Angeles");
    const a = store.enqueue({ query: "A" });
    const b = store.enqueue({ query: "B" });
    store.setStatus(a.id, "connected");
    expect(store.capUsedToday()).toBe(1);
    setNow("2026-03-11T08:00:00Z"); // 01:00 local on Mar 11: a new day
    expect(store.capUsedToday()).toBe(0);
    store.setStatus(b.id, "pending");
    expect(store.capUsedToday()).toBe(1);
  });

  it("does not count deduped, unconfirmed or failed jobs", () => {
    const { store } = setup();
    for (const s of ["already_connected", "needs_confirmation", "error", "cap_reached"] as const) {
      store.setStatus(store.enqueue({ query: s }).id, s);
    }
    expect(store.capUsedToday()).toBe(0);
  });
});

describe("met log dedupe", () => {
  it("finds a met person by URL with last known status", () => {
    const { store } = setup();
    const j = store.enqueue({ query: "Ada" });
    const url = "https://linkedin.com/in/ada";
    expect(store.findMet(url)).toBeUndefined();
    store.recordMet({ linkedinUrl: url, name: "Ada", jobId: j.id, status: "pending" });
    expect(store.findMet(url)).toMatchObject({ name: "Ada", status: "pending", jobId: j.id });
    store.recordMet({ linkedinUrl: url, name: "Ada", jobId: j.id, status: "connected" });
    expect(store.findMet(url)?.status).toBe("connected");
  });
});

describe("pause/resume", () => {
  it("starts unpaused, holds the queue while paused, and resumes", () => {
    const { store } = setup();
    const j = store.enqueue({ query: "Ada" });
    expect(store.isPaused()).toBe(false);
    store.pause("checkpoint");
    expect(store.isPaused()).toBe(true);
    expect(store.pauseReason()).toBe("checkpoint");
    expect(store.nextJob()).toBeUndefined();
    expect(store.enqueue({ query: "Bob" }).status).toBe("queued");
    store.resume();
    expect(store.isPaused()).toBe(false);
    expect(store.nextJob()?.id).toBe(j.id);
  });
});

const cand = (linkedinUrl: string): ScoredCandidate => ({
  name: "n",
  linkedinUrl,
  rubric: { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false },
  confidence: 0.5,
});

describe("job language", () => {
  it("defaults to en and persists the given lang", () => {
    const { store } = setup();
    expect(store.enqueue({ query: "a" }).lang).toBe("en");
    expect(store.getJob(store.enqueue({ query: "b", lang: "fr" }).id)?.lang).toBe("fr");
  });
});
