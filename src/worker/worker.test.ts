import { crmRunnerStub } from "../runner/testing.js";
import { describe, expect, it } from "vitest";
import type { ActOutcome, Reporter, Runner, RunnerResult, SearchOutcome } from "../runner/types.js";
import { openStore, type Job } from "../store/store.js";
import { createWorker, timed } from "./worker.js";

const URL_A = "https://www.linkedin.com/in/ada";
const cand = (url: string, strong: boolean) => ({
  name: "Ada",
  linkedinUrl: url,
  rubric: strong
    ? { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true }
    : { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false },
});
const strong = JSON.stringify({ candidates: [cand(URL_A, true)] });
const weak = JSON.stringify({ candidates: [cand(URL_A, false)] });

function setup(opts: { resolve?: RunnerResult<string>[]; act?: RunnerResult<ActOutcome>[]; cap?: number; search?: RunnerResult<SearchOutcome>[]; searchCap?: number } = {}) {
  let now = new Date("2026-03-10T15:00:00Z");
  const store = openStore({ path: ":memory:", now: () => now });
  const resolves = [...(opts.resolve ?? [{ ok: true as const, value: strong }])];
  const acts = [...(opts.act ?? [{ ok: true as const, value: "connected" as const }])];
  const searches = [...(opts.search ?? [])];
  const log = { resolve: 0, act: 0, search: 0, delays: 0, notified: [] as Job[], notices: [] as { kind: string; jobId: number }[] };
  const runner: Runner = {
    ...crmRunnerStub, resolve: () => {
      log.resolve++;
      return Promise.resolve(resolves.shift() ?? { ok: true, value: strong });
    },
    searchLinkedIn: () => {
      log.search++;
      return Promise.resolve(searches.shift() ?? { ok: true, value: { kind: "results", json: JSON.stringify({ candidates: [] }) } });
    },
    draftNote: () => Promise.resolve({ ok: true as const, value: "Hi" }),
    act: () => {
      log.act++;
      return Promise.resolve(acts.shift() ?? { ok: true, value: "connected" });
    },
  };
  const reporter: Reporter = {
    notify: (job) => {
      log.notified.push(job);
      return Promise.resolve();
    },
    notice: (kind, job) => {
      log.notices.push({ kind, jobId: job.id });
      return Promise.resolve();
    },
  };
  const worker = createWorker({
    store,
    runner,
    reporter,
    delay: () => {
      log.delays++;
      return Promise.resolve();
    },
    threshold: 0.85,
    dailyCap: opts.cap ?? 5,
    searchCap: opts.searchCap ?? 0,
    now: () => now,
  });
  return { store, worker, log, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

describe("worker outcomes", () => {
  it("connects a confident match after the injected delay, and logs it as met", async () => {
    const { store, worker, log } = setup();
    const j = store.enqueue({ query: "Ada at Acme", note: "" });
    await worker.runUntilIdle();
    const done = store.getJob(j.id);
    expect(done?.status).toBe("connected");
    expect(done?.linkedinUrl).toBe(URL_A);
    expect(done?.confidence).toBe(1);
    expect(done?.startedAt).not.toBeNull();
    expect(done?.pushedAt).not.toBeNull();
    expect(log.delays).toBe(1);
    expect(store.findMet(URL_A)?.status).toBe("connected");
    expect(log.notified.map((n) => n.status)).toEqual(["connected"]);
  });

  it.each([["pending"], ["already_connected"]] as const)("maps act outcome %s", async (outcome) => {
    const { store, worker } = setup({ act: [{ ok: true, value: outcome }] });
    const j = store.enqueue({ query: "Ada", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(j.id)?.status).toBe(outcome);
  });

  it("returns needs_confirmation with candidates and never acts on a weak match", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: true, value: weak }] });
    const j = store.enqueue({ query: "Ada", note: "" });
    await worker.runUntilIdle();
    const done = store.getJob(j.id);
    expect(done?.status).toBe("needs_confirmation");
    expect(done?.candidates).toHaveLength(1);
    expect(log.act).toBe(0);
  });

  it("errors on malformed output; no candidates becomes needs_confirmation", async () => {
    const { store, worker } = setup({
      resolve: [
        { ok: true, value: "not json" },
        { ok: true, value: JSON.stringify({ candidates: [] }) },
      ],
    });
    const a = store.enqueue({ query: "A", note: "" });
    const b = store.enqueue({ query: "B", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.status).toBe("error");
    expect(store.getJob(b.id)?.status).toBe("needs_confirmation");
  });

  it("skips Act for someone already in the met log and does not count against the cap", async () => {
    const { store, worker, log } = setup();
    const first = store.enqueue({ query: "Ada", note: "" });
    store.recordMet({ linkedinUrl: URL_A, name: "Ada", jobId: first.id, status: "pending" });
    store.setStatus(first.id, "pending");
    const j = store.enqueue({ query: "Ada again", note: "" });
    store.setStatus(first.id, "error"); // keep first out of the queue and the cap
    await worker.runUntilIdle();
    expect(store.getJob(j.id)?.status).toBe("pending");
    expect(log.act).toBe(0);
    expect(log.delays).toBe(0);
  });
});

describe("safety rails", () => {
  it("stops at the daily cap with cap_reached, without delay or act", async () => {
    const other = JSON.stringify({ candidates: [cand("https://www.linkedin.com/in/bob", true)] });
    const { store, worker, log } = setup({ cap: 1, resolve: [{ ok: true, value: strong }, { ok: true, value: other }] });
    const a = store.enqueue({ query: "A", note: "" });
    const b = store.enqueue({ query: "B", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.status).toBe("connected");
    expect(store.getJob(b.id)?.status).toBe("cap_reached");
    expect(log.act).toBe(1);
  });

  it("pauses on checkpoint, notifies, and runs no further jobs until resume", async () => {
    const { store, worker, log } = setup({ act: [{ ok: true, value: "checkpoint" }] });
    const a = store.enqueue({ query: "A", note: "" });
    const b = store.enqueue({ query: "B", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.status).toBe("checkpoint");
    expect(store.isPaused()).toBe(true);
    expect(store.getJob(b.id)?.status).toBe("queued");
    expect(log.notified.map((n) => n.status)).toEqual(["checkpoint"]);
    store.resume();
    await worker.runUntilIdle();
    expect(store.getJob(b.id)?.status).toBe("connected");
  });

  it("pauses when auth has expired", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: false, failure: "auth_expired" }] });
    const a = store.enqueue({ query: "A", note: "" });
    const b = store.enqueue({ query: "B", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.status).toBe("queued");
    expect(store.isPaused()).toBe(true);
    expect(store.getJob(b.id)?.status).toBe("queued");
    expect(log.notified).toEqual([]);
  });

  it("tells the reporter when Claude is logged out", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: false, failure: "auth_expired" }] });
    const a = store.enqueue({ query: "A", note: "" });
    await worker.runUntilIdle();
    expect(log.notices).toEqual([{ kind: "claude_logged_out", jobId: a.id }]);
  });

  it("tells the reporter once when the usage limit is reached, and keeps retrying", async () => {
    const fail = { ok: false, failure: "rate_limit" } as const;
    const { store, worker, log, advance } = setup({ resolve: [fail, fail] });
    const a = store.enqueue({ query: "A", note: "" });
    await worker.runUntilIdle();
    advance(15 * 60_000);
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.attempts).toBe(2);
    expect(log.notices).toEqual([{ kind: "usage_limit", jobId: a.id }]);
  });

  it("does not send a notice for a plain timeout", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: false, failure: "timeout" }] });
    store.enqueue({ query: "A", note: "" });
    await worker.runUntilIdle();
    expect(log.notices).toEqual([]);
  });

  it("runs the requeued job after resume when auth had expired", async () => {
    const { store, worker } = setup({ resolve: [{ ok: false, failure: "auth_expired" }] });
    const a = store.enqueue({ query: "A", note: "" });
    await worker.runUntilIdle();
    expect(store.isPaused()).toBe(true);
    store.resume();
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.status).toBe("connected");
  });

  it("errors without retrying on an unclassified failure", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: false, failure: "error" }] });
    const a = store.enqueue({ query: "A", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.status).toBe("error");
    expect(log.resolve).toBe(1);
    expect(log.act).toBe(0);
  });
});

describe("retry backoff", () => {
  it.each(["timeout", "rate_limit"] as const)("requeues on %s at 15m, 1h, 4h, then errors", async (failure) => {
    const fail = { ok: false, failure } as const;
    const { store, worker, log, advance } = setup({ resolve: [fail, fail, fail, fail] });
    const j = store.enqueue({ query: "A", note: "" });
    for (const [waitMs, attempts] of [
      [15 * 60_000, 1],
      [60 * 60_000, 2],
      [4 * 60 * 60_000, 3],
    ] as const) {
      await worker.runUntilIdle();
      expect(store.getJob(j.id)?.status).toBe("queued");
      expect(store.getJob(j.id)?.attempts).toBe(attempts);
      advance(waitMs - 1);
      await worker.runUntilIdle();
      expect(store.getJob(j.id)?.attempts).toBe(attempts); // not yet due
      advance(1);
    }
    await worker.runUntilIdle();
    expect(store.getJob(j.id)?.status).toBe("error");
    expect(log.resolve).toBe(4);
    expect(log.notified.map((n) => n.status)).toEqual(["error"]);
  });
});

describe("LinkedIn search alongside Resolve (ADR-0012, ADR-0013)", () => {
  it("not confident on web: one LinkedIn search finds a confident match and connects", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: true, value: weak }], search: [{ ok: true, value: { kind: "results", json: strong } }], searchCap: 15 });
    const job = store.enqueue({ query: "Jane, SAIT student", note: "" });
    await worker.runUntilIdle();
    expect(log.search).toBe(1);
    expect(store.getJob(job.id)?.status).toBe("connected");
    expect(store.searchesToday()).toBe(1);
  });

  it("searches alongside web Resolve even when the web match is confident", async () => {
    const { worker, store, log } = setup({ searchCap: 15 });
    const job = store.enqueue({ query: "Jane", note: "" });
    await worker.runUntilIdle();
    expect(log.search).toBe(1);
    expect(log.delays).toBe(2);
    expect(store.getJob(job.id)?.status).toBe("connected");
  });

  it("a failed web Resolve still connects when the LinkedIn search is confident", async () => {
    const { store, worker } = setup({ resolve: [{ ok: false, failure: "timeout" }], search: [{ ok: true, value: { kind: "results", json: strong } }], searchCap: 15 });
    const job = store.enqueue({ query: "Jane", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(job.id)?.status).toBe("connected");
  });

  it("respects the daily search cap", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: true, value: weak }], searchCap: 0 });
    const job = store.enqueue({ query: "Jane", note: "" });
    await worker.runUntilIdle();
    expect(log.search).toBe(0);
    expect(store.getJob(job.id)?.status).toBe("needs_confirmation");
  });

  it("checkpoint during search pauses the queue and never acts", async () => {
    const { store, worker, log } = setup({ resolve: [{ ok: true, value: weak }], search: [{ ok: true, value: { kind: "checkpoint" } }], searchCap: 15 });
    const job = store.enqueue({ query: "Jane", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(job.id)?.status).toBe("checkpoint");
    expect(store.isPaused()).toBe(true);
    expect(log.act).toBe(0);
  });

  it("a failed search falls back to the web-search answer", async () => {
    const { store, worker } = setup({ resolve: [{ ok: true, value: weak }], search: [{ ok: false, failure: "timeout" }], searchCap: 15 });
    const job = store.enqueue({ query: "Jane", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(job.id)?.status).toBe("needs_confirmation");
  });
});

describe("timed", () => {
  it("logs the step and its duration, even when the step throws", async () => {
    const lines: string[] = [];
    expect(await timed(7, "resolve", () => Promise.resolve(1), (l) => lines.push(l))).toBe(1);
    await expect(timed(7, "act", () => Promise.reject(new Error("x")), (l) => lines.push(l))).rejects.toThrow("x");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^job 7 resolve \d+\.\ds$/);
    expect(lines[1]).toMatch(/^job 7 act \d+\.\ds$/);
  });
});

describe("note question", () => {
  it("asks for a note before acting when none was decided, then acts after setNote", async () => {
    const { store, worker, log } = setup();
    const job = store.enqueue({ query: "Ada" });
    await worker.runUntilIdle();
    expect(store.getJob(job.id)).toMatchObject({ status: "needs_note", linkedinUrl: URL_A });
    expect(log.act).toBe(0);
    store.setNote(job.id, "Hi Ada");
    await worker.runUntilIdle();
    expect(log.resolve).toBe(1);
    expect(store.getJob(job.id)?.status).toBe("connected");
  });
});

describe("job kinds", () => {
  it("runs a background job through its handler and marks it done without a connect reply", async () => {
    let now = new Date("2026-03-10T15:00:00Z");
    const store = openStore({ path: ":memory:", now: () => now });
    const seen: number[] = [];
    const notified: Job[] = [];
    const worker = createWorker({
      store,
      runner: { ...crmRunnerStub, resolve: () => Promise.reject(new Error("no")), searchLinkedIn: () => Promise.reject(new Error("no")), draftNote: () => Promise.reject(new Error("no")), act: () => Promise.reject(new Error("no")) },
      reporter: { notify: (j) => { notified.push(j); return Promise.resolve(); } },
      delay: () => Promise.resolve(),
      threshold: 0.85,
      dailyCap: 5,
      tasks: { extract: (j) => { seen.push(j.id); return Promise.resolve({ ok: true }); } },
      now: () => now,
    });
    const j = store.enqueue({ query: "x", kind: "extract", parentJobId: 99 });
    await worker.runUntilIdle();
    expect(seen).toEqual([j.id]);
    expect(store.getJob(j.id)).toMatchObject({ status: "done", kind: "extract", parentJobId: 99 });
    expect(notified).toEqual([]);
    now = new Date("2026-03-10T16:00:00Z");
  });

  it("errors a kind with no handler, and backs off a rate-limited task", async () => {
    let now = new Date("2026-03-10T15:00:00Z");
    const store = openStore({ path: ":memory:", now: () => now });
    const worker = createWorker({
      store,
      runner: { ...crmRunnerStub, resolve: () => Promise.reject(new Error("no")), searchLinkedIn: () => Promise.reject(new Error("no")), draftNote: () => Promise.reject(new Error("no")), act: () => Promise.reject(new Error("no")) },
      reporter: { notify: () => Promise.resolve() },
      delay: () => Promise.resolve(),
      threshold: 0.85,
      dailyCap: 5,
      tasks: { draft: () => Promise.resolve({ ok: false, failure: "rate_limit" }) },
      now: () => now,
    });
    const orphan = store.enqueue({ query: "x", kind: "sync" });
    const draft = store.enqueue({ query: "x", kind: "draft" });
    await worker.runUntilIdle();
    expect(store.getJob(orphan.id)?.status).toBe("error");
    expect(store.getJob(draft.id)).toMatchObject({ status: "queued", attempts: 1 });
    now = new Date("2026-03-10T15:16:00Z");
    expect(store.nextJob()?.id).toBe(draft.id);
  });

  it("pauses the queue when a background job hits a checkpoint", async () => {
    const store = openStore({ path: ":memory:" });
    const worker = createWorker({
      store,
      runner: { ...crmRunnerStub, resolve: () => Promise.reject(new Error("no")), searchLinkedIn: () => Promise.reject(new Error("no")), draftNote: () => Promise.reject(new Error("no")), act: () => Promise.reject(new Error("no")) },
      reporter: { notify: () => Promise.resolve() },
      delay: () => Promise.resolve(),
      threshold: 0.85,
      dailyCap: 5,
      tasks: { sync: () => Promise.resolve({ ok: false, failure: "checkpoint" }) },
    });
    const j = store.enqueue({ query: "x", kind: "sync" });
    await worker.runUntilIdle();
    expect(store.getJob(j.id)?.status).toBe("checkpoint");
    expect(store.isPaused()).toBe(true);
  });

  it("calls afterConnect for a connect that sent an invite, not for one that needs confirmation", async () => {
    const { store } = setup();
    const after: number[] = [];
    const w = createWorker({
      store,
      runner: { ...crmRunnerStub, resolve: () => Promise.resolve({ ok: true, value: after.length === 0 ? strong : weak }), searchLinkedIn: () => Promise.reject(new Error("no")), draftNote: () => Promise.reject(new Error("no")), act: () => Promise.resolve({ ok: true, value: "connected" }) },
      reporter: { notify: () => Promise.resolve() },
      delay: () => Promise.resolve(),
      threshold: 0.85,
      dailyCap: 5,
      afterConnect: (j) => after.push(j.id),
    });
    const a = store.enqueue({ query: "Ada", note: "" });
    const b = store.enqueue({ query: "Bob", note: "" });
    await w.runUntilIdle();
    expect(after).toEqual([a.id]);
    expect(store.getJob(b.id)?.status).toBe("needs_confirmation");
  });
});

describe("cap counts only connect jobs", () => {
  it("ignores background jobs that end in a cap-like status", () => {
    const store = openStore({ path: ":memory:" });
    const x = store.enqueue({ query: "x", kind: "extract" });
    store.setStatus(x.id, "connected");
    expect(store.capUsedToday()).toBe(0);
  });
});
