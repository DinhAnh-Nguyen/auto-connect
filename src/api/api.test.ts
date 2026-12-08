import { crmRunnerStub } from "../runner/testing.js";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createChannel } from "../channel/channel.js";
import type { Reply } from "../channel/types.js";
import type { Runner } from "../runner/types.js";
import { openStore } from "../store/store.js";
import { createWorker } from "../worker/worker.js";
import { createApiHandler } from "./api.js";

const TOKEN = "s3cret-token";
const URL_A = "https://www.linkedin.com/in/ada";
const candidate = (strong: boolean) => ({
  name: "Ada",
  linkedinUrl: URL_A,
  rubric: strong
    ? { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true }
    : { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false },
});

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function setup(opts: { strong?: boolean; runner?: Runner } = {}) {
  let now = 1_000_000;
  const store = openStore({ path: ":memory:" });
  const sent: Reply[] = [];
  const channel = createChannel({
    store,
    sender: {
      send: (r) => {
        sent.push(r);
        return Promise.resolve();
      },
    },
    ownerChatId: "1",
    dailyCap: 5,
    searchCap: 15,
  });
  const runner: Runner = opts.runner ?? {
    ...crmRunnerStub, resolve: () => Promise.resolve({ ok: true, value: JSON.stringify({ candidates: [candidate(opts.strong ?? true)] }) }),
    searchLinkedIn: () => Promise.resolve({ ok: true, value: { kind: "results", json: JSON.stringify({ candidates: [] }) } }),
    draftNote: () => Promise.resolve({ ok: true as const, value: "Hi" }),
    act: () => Promise.resolve({ ok: true, value: "connected" }),
  };
  const worker = createWorker({
    store,
    runner,
    reporter: { notify: (job) => channel.report(job), notice: (kind, job) => channel.notice(kind, job) },
    delay: () => Promise.resolve(),
    threshold: 0.85,
    dailyCap: 5,
  });
  const handler = createApiHandler({ store, authToken: TOKEN, now: () => now });
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const call = async (
    method: string,
    path: string,
    o: { body?: unknown; key?: string | null; token?: string | null } = {},
  ) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (o.token !== null) headers.authorization = `Bearer ${o.token ?? TOKEN}`;
    if (o.key !== null && method === "POST") headers["idempotency-key"] = o.key ?? crypto.randomUUID();
    const res = await fetch(base + path, {
      method,
      headers,
      ...(o.body !== undefined && { body: JSON.stringify(o.body) }),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  return { store, worker, channel, sent, call, advance: (ms: number) => (now += ms) };
}

describe("auth", () => {
  it("healthz needs no token", async () => {
    const { call } = await setup();
    expect(await call("GET", "/healthz", { token: null })).toEqual({ status: 200, json: { ok: true } });
  });

  it("returns 401 for missing or wrong bearer token", async () => {
    const { call } = await setup();
    expect((await call("GET", "/v1/jobs/1", { token: null })).status).toBe(401);
    expect((await call("GET", "/v1/jobs/1", { token: "wrong-token" })).status).toBe(401);
    expect((await call("POST", "/v1/connect", { token: "x", body: { query: "Ada" } })).status).toBe(401);
  });
});

describe("POST /v1/connect", () => {
  it("responds 202 with a jobId without waiting on a runner that never resolves", async () => {
    const { call } = await setup({ runner: { ...crmRunnerStub, resolve: () => new Promise(() => undefined), searchLinkedIn: () => new Promise(() => undefined), draftNote: () => new Promise(() => undefined), act: () => new Promise(() => undefined) } });
    const t0 = Date.now();
    const res = await call("POST", "/v1/connect", { body: { query: "Ada" } });
    expect(res.status).toBe(202);
    expect(typeof res.json.jobId).toBe("number");
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("returns 202 with a jobId, then worker and channel report end to end", async () => {
    const { call, worker, sent, store } = await setup();
    const res = await call("POST", "/v1/connect", { body: { query: "Ada at Acme", note: "hi" } });
    expect(res.status).toBe(202);
    const jobId = res.json.jobId as number;
    expect(store.getJob(jobId)?.status).toBe("queued");
    await worker.runUntilIdle();
    expect((await call("GET", `/v1/jobs/${String(jobId)}`)).json).toMatchObject({
      status: "connected",
      person: { linkedinUrl: URL_A },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain(URL_A);
  });

  it("requires Idempotency-Key and returns the same jobId for a repeated key", async () => {
    const { call } = await setup();
    expect((await call("POST", "/v1/connect", { key: null, body: { query: "Ada" } })).status).toBe(400);
    const a = await call("POST", "/v1/connect", { key: "k1", body: { query: "Ada" } });
    const b = await call("POST", "/v1/connect", { key: "k1", body: { query: "Ada" } });
    const c = await call("POST", "/v1/connect", { key: "k2", body: { query: "Ada" } });
    expect(b.json.jobId).toBe(a.json.jobId);
    expect(c.json.jobId).not.toBe(a.json.jobId);
  });

  it("validates input with zod", async () => {
    const { call } = await setup();
    expect((await call("POST", "/v1/connect", { body: { query: "" } })).status).toBe(400);
    expect((await call("POST", "/v1/connect", { body: [] })).status).toBe(400);
    expect((await call("POST", "/v1/connect", { body: { note: "x" } })).status).toBe(400);
  });
});

describe("POST /v1/connect/confirm", () => {
  it("confirms a needs_confirmation job; the worker skips resolve and connects", async () => {
    const { call, worker, store } = await setup({ strong: false });
    const { json } = await call("POST", "/v1/connect", { body: { query: "Ada" } });
    const jobId = json.jobId as number;
    await worker.runUntilIdle();
    const info = await call("GET", `/v1/jobs/${String(jobId)}`);
    expect(info.json.status).toBe("needs_confirmation");
    expect(info.json.candidates).toHaveLength(1);

    const res = await call("POST", "/v1/connect/confirm", { body: { jobId, linkedinUrl: URL_A } });
    expect(res).toEqual({ status: 202, json: { jobId } });
    await worker.runUntilIdle();
    expect(store.getJob(jobId)?.status).toBe("connected");
  });

  it("404 for unknown job, 409 when not awaiting confirmation, 400 for bad body", async () => {
    const { call } = await setup();
    expect((await call("POST", "/v1/connect/confirm", { body: { jobId: 99, linkedinUrl: URL_A } })).status).toBe(404);
    const { json } = await call("POST", "/v1/connect", { body: { query: "Ada" } });
    expect((await call("POST", "/v1/connect/confirm", { body: { jobId: json.jobId, linkedinUrl: URL_A } })).status).toBe(409);
    expect((await call("POST", "/v1/connect/confirm", { body: { jobId: "x" } })).status).toBe(400);
  });
});

describe("resume and jobs", () => {
  it("POST /v1/resume clears the pause", async () => {
    const { call, store } = await setup();
    store.pause("linkedin checkpoint");
    expect(await call("POST", "/v1/resume")).toEqual({ status: 200, json: { resumed: true } });
    expect(store.isPaused()).toBe(false);
  });

  it("GET unknown job is 404; unknown route is 404", async () => {
    const { call } = await setup();
    expect((await call("GET", "/v1/jobs/42")).status).toBe(404);
    expect((await call("GET", "/v1/nope")).status).toBe(404);
  });
});

describe("rate limit", () => {
  it("allows 10 requests per minute per IP, then 429 until the window passes", async () => {
    const { call, advance } = await setup();
    for (let i = 0; i < 10; i++) expect((await call("GET", "/v1/jobs/1")).status).toBe(404);
    expect((await call("GET", "/v1/jobs/1")).status).toBe(429);
    advance(60_001);
    expect((await call("GET", "/v1/jobs/1")).status).toBe(404);
  });

  it("does not limit healthz", async () => {
    const { call } = await setup();
    for (let i = 0; i < 12; i++) expect((await call("GET", "/healthz", { token: null })).status).toBe(200);
  });
});
