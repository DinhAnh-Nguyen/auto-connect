import { crmRunnerStub } from "../runner/testing.js";
import { describe, expect, it } from "vitest";
import type { ActOutcome, Runner } from "../runner/types.js";
import { openStore } from "../store/store.js";
import { createWorker } from "../worker/worker.js";
import { confirmJob } from "./confirm.js";

const URL_A = "https://www.linkedin.com/in/ada";
const weak = JSON.stringify({
  candidates: [
    {
      name: "Ada",
      linkedinUrl: URL_A,
      rubric: { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false },
    },
  ],
});

function setup(opts: { cap?: number; act?: ActOutcome } = {}) {
  const store = openStore({ path: ":memory:" });
  const log = { resolve: 0, act: 0, delays: 0 };
  const runner: Runner = {
    ...crmRunnerStub, resolve: () => {
      log.resolve++;
      return Promise.resolve({ ok: true, value: weak });
    },
    searchLinkedIn: () => Promise.resolve({ ok: true, value: { kind: "results", json: JSON.stringify({ candidates: [] }) } }),
    draftNote: () => Promise.resolve({ ok: true as const, value: "Hi" }),
    act: () => {
      log.act++;
      return Promise.resolve({ ok: true, value: opts.act ?? "connected" });
    },
  };
  const worker = createWorker({
    store,
    runner,
    reporter: { notify: () => Promise.resolve() },
    delay: () => {
      log.delays++;
      return Promise.resolve();
    },
    threshold: 0.85,
    dailyCap: opts.cap ?? 5,
  });
  return { store, worker, log };
}

async function needsConfirmation(s: ReturnType<typeof setup>) {
  const j = s.store.enqueue({ query: "Ada", note: "" });
  await s.worker.runUntilIdle();
  expect(s.store.getJob(j.id)?.status).toBe("needs_confirmation");
  return j.id;
}

describe("confirmJob", () => {
  it("skips resolve but still delays and acts, then logs the person as met", async () => {
    const s = setup();
    const id = await needsConfirmation(s);
    const res = confirmJob(s.store, id, URL_A);
    expect(res).toMatchObject({ ok: true, job: { id, status: "queued" } });
    await s.worker.runUntilIdle();
    expect(s.log).toEqual({ resolve: 1, act: 1, delays: 1 });
    expect(s.store.getJob(id)?.status).toBe("connected");
    expect(s.store.findMet(URL_A)?.name).toBe("Ada");
  });

  it("is idempotent for the same url while queued", async () => {
    const s = setup();
    const id = await needsConfirmation(s);
    confirmJob(s.store, id, URL_A);
    expect(confirmJob(s.store, id, URL_A)).toMatchObject({ ok: true, job: { id } });
  });

  it("rejects unknown jobs, bad urls, and jobs not awaiting confirmation", async () => {
    const s = setup();
    expect(confirmJob(s.store, 99, URL_A)).toEqual({ ok: false, error: "not_found" });
    const id = await needsConfirmation(s);
    expect(confirmJob(s.store, id, "not a url")).toEqual({ ok: false, error: "invalid_url" });
    confirmJob(s.store, id, URL_A);
    expect(confirmJob(s.store, id, "https://www.linkedin.com/in/other")).toEqual({ ok: false, error: "conflict" });
  });

  it("keeps dedupe: an already-met person is not contacted again", async () => {
    const s = setup();
    const id = await needsConfirmation(s);
    s.store.recordMet({ linkedinUrl: URL_A, name: "Ada", jobId: 0, status: "connected" });
    confirmJob(s.store, id, URL_A);
    await s.worker.runUntilIdle();
    expect(s.log.act).toBe(0);
    expect(s.store.getJob(id)?.status).toBe("connected");
  });

  it("keeps the daily cap", async () => {
    const s = setup({ cap: 0 });
    const id = await needsConfirmation(s);
    confirmJob(s.store, id, URL_A);
    await s.worker.runUntilIdle();
    expect(s.log.act).toBe(0);
    expect(s.store.getJob(id)?.status).toBe("cap_reached");
  });

  it("keeps checkpoint handling: pauses the queue", async () => {
    const s = setup({ act: "checkpoint" });
    const id = await needsConfirmation(s);
    confirmJob(s.store, id, URL_A);
    await s.worker.runUntilIdle();
    expect(s.store.getJob(id)?.status).toBe("checkpoint");
    expect(s.store.isPaused()).toBe(true);
  });
});
