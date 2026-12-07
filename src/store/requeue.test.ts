import { describe, expect, it } from "vitest";
import { openStore } from "./store.js";

describe("requeue with backoff", () => {
  it("hides a requeued job until runAfter and counts attempts", () => {
    let now = new Date("2026-03-10T15:00:00Z");
    const store = openStore({ path: ":memory:", now: () => now });
    const j = store.enqueue({ query: "Ada" });
    expect(j.attempts).toBe(0);
    store.setStatus(j.id, "running");
    store.requeue(j.id, new Date("2026-03-10T15:15:00Z"));
    const after = store.getJob(j.id);
    expect(after?.status).toBe("queued");
    expect(after?.attempts).toBe(1);
    expect(store.nextJob()).toBeUndefined();
    now = new Date("2026-03-10T15:15:00Z");
    expect(store.nextJob()?.id).toBe(j.id);
  });
});
