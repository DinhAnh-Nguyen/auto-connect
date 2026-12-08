import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Reply } from "../channel/types.js";
import type { RunnerResult } from "../runner/types.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore, type Job } from "../store/store.js";
import { undoExtraction } from "./extract.js";
import { createExtractTask, currentEvent, queueExtract, setCurrentEvent } from "./memory.js";

const JANE = "https://www.linkedin.com/in/jane-doe/";
const GOOD = JSON.stringify({
  event: { name: "Toronto JS" },
  talkedAbout: ["Rust compilers", "hiring"],
  promises: [{ text: "send her my repo", dueHint: "Friday" }],
});

function setup(replies: RunnerResult<string>[] = [{ ok: true, value: GOOD }]) {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  let now = new Date("2026-12-08T23:00:00Z");
  const clock = () => now;
  const store = openStore({ path: ":memory:", db, now: clock, timeZone: "America/Toronto" });
  const people = openPeopleStore(db, clock);
  const sent: Reply[] = [];
  const queue = [...replies];
  const task = createExtractTask({
    db,
    store,
    people,
    runner: { extractMemory: () => Promise.resolve(queue.shift() ?? { ok: true, value: "{}" }) },
    sender: { send: (r) => { sent.push(r); return Promise.resolve(); } },
    timeZone: "America/Toronto",
    now: clock,
  });
  /** A connect job that reached Jane, plus its queued extract job. */
  const connected = (query = "connect me with Jane Doe, PM at Shopify, met at Toronto JS"): { parent: Job; extract: Job } => {
    const parent = store.enqueue({ query });
    store.setStatus(parent.id, "connected", { linkedinUrl: JANE });
    queueExtract(store, store.getJob(parent.id) as Job);
    const row = db.prepare("SELECT id FROM jobs WHERE kind = 'extract' AND parent_job_id = ?").get(parent.id) as { id: number };
    const extract = store.getJob(row.id) as Job;
    return { parent: store.getJob(parent.id) as Job, extract };
  };
  const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { db, store, people, sent, task, connected, count, setNow: (iso: string) => { now = new Date(iso); } };
}

const extracts = (db: DatabaseSync): number => (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'extract'").get() as { n: number }).n;

describe("memory extraction (C7)", () => {
  it("saves the event, topics and promises, and says so with an Undo button", async () => {
    const s = setup();
    const { extract } = s.connected();
    expect(await s.task(extract)).toEqual({ ok: true });
    const jane = s.people.findByUrl(JANE);
    expect(jane?.name).toBe("Jane Doe");
    const notes = s.people.notesFor(jane?.id ?? 0).map((n) => `${n.kind}:${n.body}`);
    expect(notes.sort()).toEqual(["promise:send her my repo", "talk:Rust compilers", "talk:hiring"]);
    // 23:00 UTC is still Dec 8 in Toronto.
    expect(s.db.prepare("SELECT met_on FROM encounters").get()).toEqual({ met_on: "2026-12-08" });
    expect(s.sent.at(-1)?.text).toBe("Saved Jane Doe: met at Toronto JS; talked about Rust compilers, hiring; promised: send her my repo");
    expect(s.sent.at(-1)?.buttons).toEqual([{ label: "Undo", data: `undo:${String(extract.id)}` }]);
  });

  it("malformed output saves nothing and leaves the invite alone", async () => {
    const s = setup([{ ok: true, value: "Sure! Jane seems great." }]);
    const { parent, extract } = s.connected();
    expect(await s.task(extract)).toEqual({ ok: false, failure: "error" });
    expect(s.count("notes") + s.count("encounters") + s.count("events")).toBe(0);
    expect(s.store.getJob(parent.id)?.status).toBe("connected");
    expect(s.sent).toEqual([]);
  });

  it("rejects a runaway list outright (no partial save)", async () => {
    const s = setup([{ ok: true, value: JSON.stringify({ event: null, talkedAbout: ["a", "b", "c", "d", "e", "f"], promises: [], sql: "DROP TABLE people" }) }]);
    const { extract } = s.connected();
    expect(await s.task(extract)).toEqual({ ok: false, failure: "error" });
  });

  it("passes a Claude failure through so the worker can retry it", async () => {
    const s = setup([{ ok: false, failure: "rate_limit" }]);
    const { extract } = s.connected();
    expect(await s.task(extract)).toEqual({ ok: false, failure: "rate_limit" });
  });

  it("running the same job twice doesn't double the rows", async () => {
    const s = setup([{ ok: true, value: GOOD }, { ok: true, value: GOOD }]);
    const { extract } = s.connected();
    await s.task(extract);
    await s.task(extract);
    expect([s.count("encounters"), s.count("notes"), s.count("events")]).toEqual([1, 3, 1]);
  });

  it("Undo removes exactly that job's rows", async () => {
    const s = setup([{ ok: true, value: GOOD }, { ok: true, value: JSON.stringify({ talkedAbout: ["climbing"] }) }]);
    const first = s.connected();
    await s.task(first.extract);
    const second = s.connected("connect me with Jane again, we talked climbing");
    await s.task(second.extract);
    expect(undoExtraction(s.db, first.extract.id)).toBe(true);
    const jane = s.people.findByUrl(JANE);
    expect(s.people.notesFor(jane?.id ?? 0).map((n) => n.body)).toEqual(["climbing"]);
    expect(s.count("events")).toBe(0);
    expect(undoExtraction(s.db, first.extract.id)).toBe(false);
  });

  it("the same event name within 3 days is one event", async () => {
    const s = setup([{ ok: true, value: GOOD }, { ok: true, value: GOOD }]);
    await s.task(s.connected().extract);
    s.setNow("2026-12-10T15:00:00Z");
    await s.task(s.connected("connect me with Jane Doe, toronto js").extract);
    expect(s.count("events")).toBe(1);
  });

  it("uses /event when the message names none, for 12 hours", async () => {
    const s = setup([{ ok: true, value: "{}" }, { ok: true, value: "{}" }]);
    setCurrentEvent(s.store, "DevFest", new Date("2026-12-08T22:00:00Z"), "America/Toronto");
    await s.task(s.connected().extract);
    expect(s.sent.at(-1)?.text).toBe("Saved Jane Doe: met at DevFest");
    s.setNow("2026-12-09T11:00:00Z");
    expect(currentEvent(s.store, new Date("2026-12-09T11:00:00Z"))).toBeUndefined();
  });

  it("says nothing when there is nothing to save", async () => {
    const s = setup([{ ok: true, value: "{}" }]);
    expect(await s.task(s.connected().extract)).toEqual({ ok: true });
    expect(s.sent).toEqual([]);
  });

  it("queues extraction once per connect job, and only for jobs that reached someone", () => {
    const s = setup();
    const job = s.store.enqueue({ query: "connect me with Jane" });
    queueExtract(s.store, job);
    expect(extracts(s.db)).toBe(0);
    s.store.setStatus(job.id, "pending", { linkedinUrl: JANE });
    queueExtract(s.store, s.store.getJob(job.id) as Job);
    queueExtract(s.store, s.store.getJob(job.id) as Job);
    expect(extracts(s.db)).toBe(1);
  });
});

describe("parseExtraction", () => {
  it("ignores keys outside the schema and a malformed date", async () => {
    const { parseExtraction } = await import("./extract.js");
    expect(parseExtraction('```json\n{"event":{"name":"DevFest","date":"soon"},"talkedAbout":["k8s"],"sql":"DROP TABLE x"}\n```')).toEqual({
      event: { name: "DevFest" },
      talkedAbout: ["k8s"],
      promises: [],
    });
  });
});
