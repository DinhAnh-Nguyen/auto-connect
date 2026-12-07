import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.js";
import { enqueueConnect } from "./enqueue.js";

describe("enqueueConnect", () => {
  it("queues a trimmed query", () => {
    const store = openStore({ path: ":memory:" });
    const r = enqueueConnect(store, { query: "  Jane Doe, Shopify  " });
    expect(r).toMatchObject({ ok: true, job: { query: "Jane Doe, Shopify", status: "queued" } });
  });

  it("rejects an empty query", () => {
    const store = openStore({ path: ":memory:" });
    expect(enqueueConnect(store, { query: "   " }).ok).toBe(false);
  });

  it("is idempotent on the key", () => {
    const store = openStore({ path: ":memory:" });
    const a = enqueueConnect(store, { query: "Jane", idempotencyKey: "k1" });
    const b = enqueueConnect(store, { query: "Jane", idempotencyKey: "k1" });
    expect(a.ok && b.ok && a.job.id === b.job.id).toBe(true);
  });
});
