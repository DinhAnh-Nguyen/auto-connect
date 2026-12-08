import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Reply } from "../channel/types.js";
import { parseSentReply, PROBE_TOOLS } from "../runner/claude.js";
import { crmRunnerStub } from "../runner/testing.js";
import type { LinkedInReader, RunnerResult, SentInvitationsOutcome } from "../runner/types.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore } from "../store/store.js";
import { createWorker } from "../worker/worker.js";
import { applySentPage, createSyncTask, staleChore, syncChore } from "./sync.js";

const url = (slug: string): string => `https://www.linkedin.com/in/${slug}/`;

function setup(read: RunnerResult<SentInvitationsOutcome>[] = [], syncCap = 1) {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  let now = new Date("2026-12-20T15:00:00Z");
  const clock = () => now;
  const store = openStore({ path: ":memory:", db, now: clock, timeZone: "America/Toronto" });
  const people = openPeopleStore(db, clock);
  const sent: Reply[] = [];
  const sender = { send: (r: Reply) => { sent.push(r); return Promise.resolve(); } };
  let reads = 0;
  let delays = 0;
  const queue = [...read];
  const reader: LinkedInReader = { sentInvitations: () => { reads++; return Promise.resolve(queue.shift() ?? { ok: true, value: { kind: "page", profileUrls: [] } }); } };
  const task = createSyncTask({ store, people, reader, sender, syncCap, delay: () => { delays++; return Promise.resolve(); }, timeZone: "America/Toronto", now: clock });
  /** A person the bot invited on `day` (ISO date). */
  const invited = (slug: string, day: string) => {
    const p = people.upsertPerson({ linkedinUrl: url(slug), name: slug, source: "bot" });
    people.applySignal(p.id, "invite_sent", `${day}T12:00:00.000Z`);
    return p;
  };
  const state = (slug: string) => people.findByUrl(url(slug))?.connectionState;
  return { db, store, people, sent, task, reader, invited, state, reads: () => reads, delays: () => delays, setNow: (iso: string) => { now = new Date(iso); }, clock };
}

const page = (...slugs: string[]): RunnerResult<SentInvitationsOutcome> => ({ ok: true, value: { kind: "page", profileUrls: slugs.map((s) => `linkedin.com/in/${s}?trk=x`) } });

describe("watermark rule (C12)", () => {
  it("a newer invite missing from the page was accepted; an older one is left alone", () => {
    const s = setup();
    s.invited("old", "2026-12-01");
    s.invited("mid", "2026-12-10");
    s.invited("new", "2026-12-15");
    // The page shows only "mid": the watermark is Dec 10. "new" is newer and missing -> accepted. "old" may be below the fold.
    const r = applySentPage(s.people, [url("mid")], "2026-12-20T15:00:00.000Z");
    expect(r.kind === "applied" && r.accepted.map((p) => p.name)).toEqual(["new"]);
    expect([s.state("old"), s.state("mid"), s.state("new")]).toEqual(["invited", "invited", "connected"]);
  });

  it("an empty read while invites are pending changes nothing", () => {
    const s = setup();
    s.invited("a", "2026-12-10");
    expect(applySentPage(s.people, [], "x")).toEqual({ kind: "empty_read" });
    expect(applySentPage(s.people, ["https://www.linkedin.com/company/acme/"], "x")).toEqual({ kind: "empty_read" });
    expect(s.state("a")).toBe("invited");
  });

  it("a page that shows none of our invites gives no watermark and changes nothing", () => {
    const s = setup();
    s.invited("a", "2026-12-10");
    expect(applySentPage(s.people, [url("stranger")], "x")).toEqual({ kind: "no_watermark" });
    expect(s.state("a")).toBe("invited");
  });
});

describe("sync job (C12)", () => {
  it("SYNC_CAP=0 never calls the reader", async () => {
    const s = setup([page()], 0);
    s.invited("a", "2026-12-10");
    expect(await s.task(s.store.enqueue({ kind: "sync", query: "sync" }))).toEqual({ ok: true });
    expect(s.reads()).toBe(0);
    await syncChore({ store: s.store, people: s.people, syncCap: 0, timeZone: "America/Toronto" }).run(s.clock());
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'sync'").get()).toEqual({ n: 1 });
  });

  it("reads at most once a day, after the random delay, and reports acceptances", async () => {
    const s = setup([page("mid"), page("mid")]);
    s.invited("mid", "2026-12-10");
    s.invited("new", "2026-12-15");
    await s.task(s.store.enqueue({ kind: "sync", query: "sync" }));
    await s.task(s.store.enqueue({ kind: "sync", query: "sync again" }));
    expect([s.reads(), s.delays()]).toEqual([1, 1]);
    expect(s.sent.map((r) => r.text)).toEqual(["Accepted your invite: new."]);
  });

  it("does nothing when no invite is pending", async () => {
    const s = setup([page()]);
    await s.task(s.store.enqueue({ kind: "sync", query: "sync" }));
    expect(s.reads()).toBe(0);
  });

  it("an empty read tells the owner once", async () => {
    const s = setup([page(), page()]);
    s.invited("a", "2026-12-10");
    await s.task(s.store.enqueue({ kind: "sync", query: "sync" }));
    s.setNow("2026-12-21T15:00:00Z");
    await s.task(s.store.enqueue({ kind: "sync", query: "sync" }));
    expect(s.reads()).toBe(2);
    expect(s.sent).toHaveLength(1);
    expect(s.state("a")).toBe("invited");
  });

  it("a checkpoint pauses the whole queue", async () => {
    const s = setup([{ ok: true, value: { kind: "checkpoint" } }]);
    s.invited("a", "2026-12-10");
    const worker = createWorker({
      store: s.store,
      runner: { ...crmRunnerStub, resolve: () => Promise.reject(new Error("no")), searchLinkedIn: () => Promise.reject(new Error("no")), draftNote: () => Promise.reject(new Error("no")), act: () => Promise.reject(new Error("no")) },
      reporter: { notify: () => Promise.resolve() },
      delay: () => Promise.resolve(),
      threshold: 0.85,
      dailyCap: 5,
      tasks: { sync: s.task },
    });
    const job = s.store.enqueue({ kind: "sync", query: "sync" });
    const next = s.store.enqueue({ query: "connect me with Jane Doe" });
    await worker.runUntilIdle();
    expect(s.store.isPaused()).toBe(true);
    expect(s.store.getJob(job.id)?.status).toBe("checkpoint");
    expect(s.store.getJob(next.id)?.status).toBe("queued");
  });

  it("the sync chore queues one job a day, and only with a cap and a pending invite", async () => {
    const s = setup();
    const chore = syncChore({ store: s.store, people: s.people, syncCap: 1, timeZone: "America/Toronto" });
    await chore.run(s.clock());
    s.invited("a", "2026-12-10");
    await chore.run(s.clock());
    await chore.run(s.clock());
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'sync'").get()).toEqual({ n: 1 });
  });
});

describe("stale invites (C12)", () => {
  it("21 days pending becomes stale, the owner hears once, and nothing is withdrawn", async () => {
    const s = setup();
    s.invited("old", "2026-11-25");
    s.invited("recent", "2026-12-15");
    const chore = staleChore({ store: s.store, people: s.people, sender: { send: (r) => { s.sent.push(r); return Promise.resolve(); } } });
    await chore.run(s.clock());
    await chore.run(s.clock());
    expect([s.state("old"), s.state("recent")]).toEqual(["stale", "invited"]);
    expect(s.sent.map((r) => r.text)).toEqual(["Still pending after 21 days: old. If you want, withdraw them by hand on LinkedIn; I never withdraw invites."]);
  });
});

describe("reader rails (C12)", () => {
  it("the sync reader's tool list is exactly navigate and snapshot", () => {
    expect(PROBE_TOOLS.split(",").sort()).toEqual(["mcp__playwright__browser_navigate", "mcp__playwright__browser_snapshot"]);
  });

  it("parses the reply; anything unreadable is not a page", () => {
    expect(parseSentReply('Here you go: {"profileUrls": ["https://www.linkedin.com/in/a/"]}')).toEqual({ kind: "page", profileUrls: ["https://www.linkedin.com/in/a/"] });
    expect(parseSentReply("CHECKPOINT")).toEqual({ kind: "checkpoint" });
    expect(parseSentReply('{"profileUrls": "nope"}')).toBeNull();
    expect(parseSentReply("I clicked withdraw for you")).toBeNull();
  });
});
