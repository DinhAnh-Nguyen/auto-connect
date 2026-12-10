/**
 * The three flows end to end, through the real channel, worker and store, with a fake runner and clock:
 * not connected -> invite; connected -> follow-up message or profile summary; End session or 5 idle minutes.
 */
import { describe, expect, it } from "vitest";
import { createChannel } from "../channel/channel.js";
import type { Reply } from "../channel/types.js";
import { loadConfig } from "../config.js";
import { confirmJob } from "../jobs/confirm.js";
import type { ProfileOutcome, Runner, RunnerResult, SendOutcome } from "../runner/types.js";
import { openStore } from "../store/store.js";
import { createWorker } from "../worker/worker.js";

const JANE = "https://www.linkedin.com/in/jane/";
const RUBRIC = { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true };
const found = (slug: string): string =>
  JSON.stringify({ candidates: [{ name: slug === "jane" ? "Jane Doe" : slug, title: "PM at Shopify", linkedinUrl: `https://www.linkedin.com/in/${slug}/`, rubric: RUBRIC }] });

interface Opts {
  relation?: "connected" | "pending" | "none";
  profile?: RunnerResult<ProfileOutcome>;
  send?: RunnerResult<SendOutcome>;
  cap?: number;
  messageCap?: number;
  searchCap?: number;
  /** Summaries returned by successive profile reads (default: always the same one). */
  summaries?: string[];
}

function setup(o: Opts = {}) {
  let now = new Date("2026-12-10T15:00:00Z");
  const clock = (): Date => now;
  const store = openStore({ path: ":memory:", now: clock });
  const sent: Reply[] = [];
  const log = { act: 0, read: 0, send: 0, drafts: [] as (string | undefined)[] };
  const runner: Runner = {
    // The first word of the request is the person, so each request is someone else.
    resolve: ({ query }) => Promise.resolve({ ok: true, value: found(/with (\w+)/i.exec(query)?.[1]?.toLowerCase() ?? "jane") }),
    searchLinkedIn: () => Promise.resolve({ ok: true, value: { kind: "results", json: '{"candidates":[]}' } }),
    draftNote: () => Promise.resolve({ ok: true, value: "Hi!" }),
    act: () => { log.act++; return Promise.resolve({ ok: true, value: "connected" }); },
    readProfile: () => {
      log.read++;
      const summary = o.summaries?.shift() ?? "PM at Shopify\nToronto";
      return Promise.resolve(o.profile ?? { ok: true, value: { kind: "profile", relation: o.relation ?? "none", summary } });
    },
    draftMessage: ({ instruction }) => { log.drafts.push(instruction); return Promise.resolve({ ok: true, value: instruction ? "Short hi!" : "Great to see you at the meetup!" }); },
    sendMessage: () => { log.send++; return Promise.resolve(o.send ?? { ok: true, value: "sent" }); },
  };
  const channel = createChannel({
    store,
    sender: { send: (r) => { sent.push(r); return Promise.resolve(); } },
    ownerChatId: "42",
    dailyCap: o.cap ?? 5,
    messageCap: o.messageCap ?? 5,
    searchCap: o.searchCap ?? 15,
    now: clock,
    draftMessage: async (job, previous, instruction) => {
      const res = await runner.draftMessage({ query: job.query, name: "Jane Doe", title: null, summary: job.result, ...(instruction !== undefined && { instruction, previous }) });
      return res.ok ? res.value : null;
    },
  });
  channel.onConfirm = (id, url) => { confirmJob(store, id, url); };
  const worker = createWorker({
    store, runner, threshold: 0.85, dailyCap: o.cap ?? 5, messageCap: o.messageCap ?? 5, searchCap: o.searchCap ?? 15, now: clock,
    delay: () => Promise.resolve(),
    reporter: { notify: (job) => channel.report(job), notice: (kind, job) => channel.notice(kind, job) },
  });
  let id = 0;
  const say = (text: string) => channel.handleMessage({ chatId: "42", text, messageId: String(++id) });
  const tap = (data: string) => channel.handleTap({ chatId: "42", data });
  const last = (): Reply => sent.at(-1) as Reply;
  const data = (r: Reply = last()) => r.buttons.map((b) => b.data || b.url || `copy:${b.copy ?? ""}`);
  return { store, sent, log, channel, worker, say, tap, last, data, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

describe("not connected: invite with an optional note", () => {
  it("checks the profile, asks about a note, then the bot sends the invite", async () => {
    const s = setup();
    await s.say("connect me with Jane from Shopify");
    expect(s.data()).toEqual(["end:1"]);
    await s.worker.runUntilIdle();
    expect(s.log.read).toBe(1);
    expect(s.last().text).toContain("Found Jane Doe (PM at Shopify)");
    expect(s.data()).toEqual(["draft:1", "nonote:1", "end:1"]);
    await s.tap("nonote:1");
    await s.worker.runUntilIdle();
    expect(s.log.act).toBe(1);
    expect(s.last().text).toBe(`Done! Invitation sent to Jane Doe (PM at Shopify): ${JANE}`);
    expect(s.data()).toEqual(["end:1"]);
  });

  it("past the daily cap the bot stops clicking and hands over the invite", async () => {
    const s = setup({ cap: 1 });
    for (const who of ["jane", "kevin"]) {
      await s.say(`connect me with ${who} from Shopify`);
      await s.worker.runUntilIdle();
      const job = s.store.lastJob();
      await s.tap(`nonote:${String(job?.id)}`);
      await s.worker.runUntilIdle();
      if (who === "jane") await s.tap(`end:${String(s.store.currentSession()?.id)}`);
    }
    expect(s.log.act).toBe(1);
    expect(s.last().text).toMatch(/^I've sent today's automatic invites, so this one is yours to send\. Invite kevin/);
    expect(s.data()).toEqual(["https://www.linkedin.com/in/kevin/", "end:2"]);
  });

  it("a cap of 0 means the bot never clicks", async () => {
    const s = setup({ cap: 0 });
    await s.say("connect me with Jane from Shopify");
    await s.worker.runUntilIdle();
    await s.tap("nonote:1");
    await s.worker.runUntilIdle();
    expect(s.log.act).toBe(0);
    expect(s.store.getJob(1)?.status).toBe("cap_reached");
  });

  it("a checkpoint during the profile check pauses everything", async () => {
    const s = setup({ profile: { ok: true, value: { kind: "checkpoint" } } });
    await s.say("connect me with Jane from Shopify");
    await s.worker.runUntilIdle();
    expect(s.store.isPaused()).toBe(true);
    expect(s.store.getJob(1)?.status).toBe("checkpoint");
    expect(s.last().urgent).toBe(true);
  });
});

describe("already connected: follow-up message or profile summary", () => {
  async function connected(o: Opts = {}) {
    const s = setup({ relation: "connected", ...o });
    await s.say("connect me with Jane from Shopify");
    await s.worker.runUntilIdle();
    return s;
  }

  it("says so and offers the two options, without clicking anything", async () => {
    const s = await connected();
    expect(s.last().text).toBe(`You're already connected with Jane Doe (PM at Shopify): ${JANE}\nWhat next?`);
    expect(s.data()).toEqual(["fu:1", "sum:1", "end:1"]);
    expect(s.log.act).toBe(0);
  });

  it("Summarize profile answers from the check it already did: no second LinkedIn read", async () => {
    const s = await connected();
    await s.tap("sum:1");
    expect(s.last().text).toBe("Jane Doe (PM at Shopify):\nPM at Shopify\nToronto");
    expect(s.log.read).toBe(1);
  });

  it("without a kept summary it reads the profile once more, within the read cap", async () => {
    const s = await connected({ summaries: [""] });
    await s.tap("sum:1");
    expect(s.last().text).toBe("Reading Jane Doe's profile, about a minute.");
    await s.tap("sum:1"); // a second tap doesn't queue a second read
    await s.worker.runUntilIdle();
    expect(s.log.read).toBe(2);
    expect(s.last().text).toBe("Jane Doe:\nPM at Shopify\nToronto");
    // One people search plus two profile reads.
    expect(s.store.linkedinReadsToday()).toBe(3);
  });

  it("no summary read once today's LinkedIn read cap is used", async () => {
    const s = await connected({ summaries: [""], searchCap: 2 });
    await s.tap("sum:1");
    await s.worker.runUntilIdle();
    expect(s.log.read).toBe(1);
    expect(s.last().text).toBe("I've read today's limit of LinkedIn pages. Try again tomorrow.");
  });

  it("drafts a follow-up, redrafts on a change request, and sends once on Send", async () => {
    const s = await connected();
    await s.tap("fu:1");
    expect(s.last().text).toContain("Great to see you at the meetup!");
    expect(s.data()).toEqual(["msend:1", "mdraft:1", "end:1"]);
    await s.say("make it shorter");
    expect(s.log.drafts).toEqual([undefined, "make it shorter"]);
    expect(s.last().text).toContain("Short hi!");
    await s.tap("msend:1");
    await s.tap("msend:1"); // a double tap finds no draft
    await s.worker.runUntilIdle();
    expect(s.log.send).toBe(1);
    expect(s.last().text).toBe("Sent your message to Jane Doe.");
    expect(s.store.messagesToday()).toBe(1);
  });

  it("a typed message is shown back and only sent after Send", async () => {
    const s = await connected();
    await s.tap("fu:1");
    await s.say("Hey Jane, here's the repo: github.com/me/x");
    expect(s.last().text).toContain("I'll send this (42/600)");
    expect(s.log.send).toBe(0);
  });

  it("past the message cap the bot hands the message over with a copy button", async () => {
    const s = await connected({ messageCap: 0 });
    await s.tap("fu:1");
    await s.tap("msend:1");
    await s.worker.runUntilIdle();
    expect(s.log.send).toBe(0);
    expect(s.data()).toEqual([JANE, "copy:Great to see you at the meetup!", "end:1"]);
  });

  it("a send that times out is never retried: the owner is told to check", async () => {
    const s = await connected({ send: { ok: false, failure: "timeout" } });
    await s.tap("fu:1");
    await s.tap("msend:1");
    await s.worker.runUntilIdle();
    s.advance(24 * 60 * 60_000);
    await s.worker.runUntilIdle();
    expect(s.log.send).toBe(1);
    expect(s.store.lastJob()?.status).toBe("unknown");
    expect(s.last().text).toContain("I'm not sure the message to Jane Doe went out");
  });

  it("a crash mid-send leaves the message unknown, never queued again", async () => {
    const s = await connected();
    const job = s.store.enqueue({ query: "Jane Doe", kind: "message", note: "hi", linkedinUrl: JANE });
    s.store.setStatus(job.id, "running");
    expect(s.store.recoverRunning().map((j) => j.id)).toEqual([job.id]);
    expect(s.store.getJob(job.id)?.status).toBe("unknown");
  });
});

describe("sessions", () => {
  it("End session ends it; its old buttons then do nothing", async () => {
    const s = setup({ relation: "connected" });
    await s.say("connect me with Jane from Shopify");
    await s.worker.runUntilIdle();
    await s.tap("end:1");
    expect(s.last()).toEqual({ text: "Session with Jane Doe ended.", urgent: false, buttons: [] });
    const count = s.sent.length;
    await s.tap("fu:1");
    await s.tap("end:1");
    expect(s.sent).toHaveLength(count);
  });

  it("ending a session cancels a question still waiting on the owner", async () => {
    const s = setup();
    await s.say("connect me with Jane from Shopify");
    await s.worker.runUntilIdle();
    await s.tap("end:1");
    expect(s.store.getJob(1)?.status).toBe("cancelled");
    await s.tap("nonote:1");
    await s.worker.runUntilIdle();
    expect(s.log.act).toBe(0);
  });

  it("ends after 5 minutes without activity, with a notice; activity restarts the timer", async () => {
    const s = setup({ relation: "connected" });
    await s.say("connect me with Jane from Shopify");
    await s.worker.runUntilIdle();
    s.advance(4 * 60_000);
    await s.channel.sweepSessions();
    await s.tap("sum:1");
    s.advance(4 * 60_000);
    await s.channel.sweepSessions();
    expect(s.store.currentSession()?.id).toBe(1);
    s.advance(61_000);
    await s.channel.sweepSessions();
    expect(s.store.currentSession()).toBeUndefined();
    expect(s.last().text).toBe("Session with Jane Doe ended after 5 minutes of no activity.");
  });

  it("never times out while the bot is still working", async () => {
    const s = setup();
    await s.say("connect me with Jane from Shopify");
    s.advance(10 * 60_000);
    await s.channel.sweepSessions();
    expect(s.store.currentSession()?.id).toBe(1);
  });

  it("the next request after a session starts a new one", async () => {
    const s = setup();
    await s.say("connect me with Jane from Shopify");
    await s.tap("end:1");
    await s.say("connect me with Kevin from Shopify");
    expect(s.store.currentSession()?.jobId).toBe(2);
  });
});

describe("caps can't be raised past the hard ceilings", () => {
  it("refuses to start above them", () => {
    const base = { AUTH_TOKEN: "x".repeat(16) };
    expect(loadConfig(base)).toMatchObject({ dailyCap: 5, messageCap: 5, searchCap: 15 });
    expect(() => loadConfig({ ...base, DAILY_CAP: "21" })).toThrow(/DAILY_CAP/);
    expect(() => loadConfig({ ...base, MESSAGE_CAP: "21" })).toThrow(/MESSAGE_CAP/);
    expect(() => loadConfig({ ...base, SEARCH_CAP: "31" })).toThrow(/SEARCH_CAP/);
  });
});
