import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createChannel } from "../channel/channel.js";
import type { Reply, Sender } from "../channel/types.js";
import { loadConfig } from "../config.js";
import { createDraftTask } from "../crm/followups.js";
import { openReminders } from "../crm/reminders.js";
import { renderCard } from "../proposals/cards.js";
import { createProposalService } from "../proposals/service.js";
import { openProposals } from "../proposals/store.js";
import { crmRunnerStub } from "../runner/testing.js";
import type { Runner } from "../runner/types.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore, type Job } from "../store/store.js";
import { createWorker } from "../worker/worker.js";
import { autoGateway, browserGateway, handoffGateway } from "./gateway.js";
import type { ActOutcome, RunnerResult } from "../runner/types.js";

const ADA = "https://www.linkedin.com/in/ada/";
const RUBRIC = { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true };
const strong = JSON.stringify({ candidates: [{ name: "Ada Lovelace", title: "Engineer", linkedinUrl: ADA, rubric: RUBRIC }] });
/** A confident match whose profile is the query's first word, so each job is a different person. */
const strongFor = (query: string): string => {
  const slug = (query.split(" ")[0] ?? "x").toLowerCase();
  return slug === "ada" ? strong : JSON.stringify({ candidates: [{ name: query, title: "Engineer", linkedinUrl: `https://www.linkedin.com/in/${slug}/`, rubric: RUBRIC }] });
};

function setup(opts: { cap?: number; mode?: "handoff" | "auto"; act?: RunnerResult<ActOutcome>[] } = {}) {
  const now = () => new Date("2026-12-09T15:00:00Z");
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const store = openStore({ path: ":memory:", db, now, timeZone: "America/Toronto" });
  const people = openPeopleStore(db, now);
  const proposals = openProposals(db, now);
  const reminders = openReminders(db, now);
  const sent: Reply[] = [];
  const sender: Sender = { send: (r) => { sent.push(r); return Promise.resolve(); } };
  const extracted: number[] = [];
  const service = createProposalService({
    proposals, people, store, sender, reminders, threshold: 0.85, dailyCap: opts.cap ?? 5, timeZone: "America/Toronto", now,
    onDone: (p) => { if (p.jobId !== null) extracted.push(p.jobId); },
  });
  const channel = createChannel({
    store, sender, ownerChatId: "42", dailyCap: opts.cap ?? 5, searchCap: 0, proposals: service,
    cardsForJob: (job) => { const p = proposals.latestForJob(job.id); return p?.status === "shown" ? renderCard(p) : []; },
  });
  const log = { act: 0, delays: 0 };
  const runner: Runner = {
    ...crmRunnerStub,
    resolve: (i) => Promise.resolve({ ok: true, value: strongFor(i.query) }),
    searchLinkedIn: () => Promise.reject(new Error("no browser in handoff mode")),
    draftNote: () => Promise.resolve({ ok: true, value: "Hi" }),
    act: () => { log.act++; return Promise.resolve(opts.act?.shift() ?? { ok: true, value: "pending" }); },
  };
  const delay = (): Promise<void> => { log.delays++; return Promise.resolve(); };
  const worker = createWorker({
    store, runner, threshold: 0.85, dailyCap: opts.cap ?? 5, searchCap: 0, now,
    delay,
    reporter: { notify: (job) => channel.report(job) },
    gateway: opts.mode === "auto" ? autoGateway(service, browserGateway(runner, delay)) : handoffGateway(service),
  });
  return { db, store, people, proposals, reminders, service, channel, worker, sent, log, extracted };
}

describe("handoff gateway in the worker", () => {
  it("a confident connect ends in a card, never a click or a browser delay", async () => {
    const { store, worker, sent, log, proposals } = setup();
    const job = store.enqueue({ query: "Ada Lovelace at Acme", note: "Great meeting you!" });
    await worker.runUntilIdle();
    expect(log).toEqual({ act: 0, delays: 0 });
    expect(store.getJob(job.id)).toMatchObject({ status: "handoff", linkedinUrl: ADA });
    expect(proposals.latestForJob(job.id)).toMatchObject({ kind: "connect", status: "shown", text: "Great meeting you!", ownerPicked: false });
    expect(sent.map((r) => r.text)).toEqual(["Invite Ada Lovelace on LinkedIn\nNote: “Great meeting you!”\n\nSend it yourself in LinkedIn, then tap Done."]);
    // A handoff isn't an invite yet: today's cap is untouched until the owner taps Done.
    expect(store.capUsedToday()).toBe(0);
  });

  it("Done records the invite, queues memory extraction for the job, and dedupe sees it next time", async () => {
    const { store, worker, sent, people, proposals, service, extracted } = setup();
    const job = store.enqueue({ query: "Ada Lovelace at Acme", note: "" });
    await worker.runUntilIdle();
    const p = proposals.latestForJob(job.id);
    await service.handleTap(`pr:done:${String(p?.id)}`);
    expect(people.findByUrl(ADA)?.connectionState).toBe("invited");
    expect(extracted).toEqual([job.id]);
    sent.length = 0;
    store.enqueue({ query: "Ada Lovelace at Acme again", note: "" });
    await worker.runUntilIdle();
    expect(sent[0]?.text).toMatch(/^Invitation sent, waiting/);
  });

  it("a confirmed pick is marked as the owner's choice", async () => {
    const { store, worker, proposals } = setup();
    const job = store.enqueue({ query: "Ada", note: "" });
    store.setStatus(job.id, "needs_confirmation");
    store.confirm(job.id, ADA);
    await worker.runUntilIdle();
    expect(proposals.latestForJob(job.id)).toMatchObject({ ownerPicked: true });
  });

  it("the cap is the bot's speed limit: cards keep coming after it", async () => {
    const { store, worker, proposals, service, log } = setup({ cap: 1 });
    const a = store.enqueue({ query: "Ada", note: "" });
    await worker.runUntilIdle();
    await service.handleTap(`pr:done:${String(proposals.latestForJob(a.id)?.id)}`);
    const b = store.enqueue({ query: "Bo Chen", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(b.id)?.status).toBe("handoff");
    expect(log.act).toBe(0);
  });
});

describe("auto gateway: the bot sends while under the cap, then hands over", () => {
  it("under the cap the bot clicks, after the random delay, and no card is shown", async () => {
    const { store, worker, sent, log, proposals } = setup({ mode: "auto" });
    const job = store.enqueue({ query: "Ada Lovelace at Acme", note: "" });
    await worker.runUntilIdle();
    expect(log).toEqual({ act: 1, delays: 1 });
    expect(store.getJob(job.id)?.status).toBe("pending");
    expect(proposals.latestForJob(job.id)).toBeUndefined();
    expect(store.capUsedToday()).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("stops clicking exactly at the cap; every invite after it is a card", async () => {
    const { store, worker, sent, log, proposals } = setup({ mode: "auto", cap: 2 });
    const jobs = ["Ada", "Bo", "Cy", "Di"].map((q) => store.enqueue({ query: q, note: "" }));
    await worker.runUntilIdle();
    expect(log.act).toBe(2);
    expect(jobs.map((j) => store.getJob(j.id)?.status)).toEqual(["pending", "pending", "cap_reached", "cap_reached"]);
    expect(proposals.latestForJob(jobs[2]?.id ?? 0)).toMatchObject({ kind: "connect", status: "shown" });
    const capped = sent.slice(2).map((r) => r.text);
    expect(capped[0]).toBe("I've sent today's 2 automatic invites, so this one is yours to send:");
    expect(capped[1]).toMatch(/^Invite Cy on LinkedIn/);
  });

  it("invites the owner sent from cards use up the bot's budget too", async () => {
    const { store, worker, service, proposals, log } = setup({ mode: "auto", cap: 1 });
    const res = service.propose({ kind: "connect", text: "", purpose: "personal", linkedinUrl: "https://www.linkedin.com/in/zed/", personName: "Zed", ownerPicked: true, lang: "en" });
    if (!res.ok) throw new Error(res.reason);
    await service.handleTap(`pr:done:${String(res.proposal.id)}`);
    const job = store.enqueue({ query: "Ada", note: "" });
    await worker.runUntilIdle();
    expect(log.act).toBe(0);
    expect(store.getJob(job.id)?.status).toBe("cap_reached");
    expect(proposals.latestForJob(job.id)?.status).toBe("shown");
  });

  it("a cap of 0 means the bot never clicks", async () => {
    const { store, worker, log } = setup({ mode: "auto", cap: 0 });
    store.enqueue({ query: "Ada", note: "" });
    await worker.runUntilIdle();
    expect(log).toEqual({ act: 0, delays: 0 });
  });

  it("a checkpoint pauses the queue: no more clicks until /resume", async () => {
    const { store, worker, log } = setup({ mode: "auto", act: [{ ok: true, value: "checkpoint" }] });
    const a = store.enqueue({ query: "Ada", note: "" });
    const b = store.enqueue({ query: "Bo", note: "" });
    await worker.runUntilIdle();
    expect(store.getJob(a.id)?.status).toBe("checkpoint");
    expect(store.isPaused()).toBe(true);
    expect(store.getJob(b.id)?.status).toBe("queued");
    expect(log.act).toBe(1);
  });

  it("while paused, a direct call still can't click: it becomes a card", async () => {
    const { store, service, log } = setup({ mode: "auto" });
    store.pause("linkedin checkpoint");
    const clicks: string[] = [];
    const gw = autoGateway(service, { mode: "browser", connect: () => { clicks.push("click"); return Promise.resolve({ kind: "acted", result: { ok: true, value: "pending" } }); } });
    const out = await gw.connect(store.enqueue({ query: "Ada", note: "" }), { linkedinUrl: ADA, name: "Ada", confidence: 1, ownerPicked: false }, "");
    expect(out).toMatchObject({ kind: "handoff", reason: "paused" });
    expect(clicks).toEqual([]);
    expect(log.act).toBe(0);
  });

  it("the bot's other rules hold too: no click when unsure or already invited", async () => {
    const { store, service, people } = setup({ mode: "auto" });
    const clicks: string[] = [];
    const gw = autoGateway(service, { mode: "browser", connect: () => { clicks.push("click"); return Promise.resolve({ kind: "acted", result: { ok: true, value: "pending" } }); } });
    const job = store.enqueue({ query: "Ada", note: "" });
    const unsure = await gw.connect(job, { linkedinUrl: ADA, name: "Ada", confidence: 0.5, ownerPicked: false }, "");
    expect(unsure).toMatchObject({ kind: "denied", rule: "low_confidence" });
    const p = people.upsertPerson({ linkedinUrl: ADA, name: "Ada", source: "bot" });
    people.applySignal(p.id, "invite_sent", "2026-12-09T15:00:00Z");
    const again = await gw.connect(job, { linkedinUrl: ADA, name: "Ada", confidence: 1, ownerPicked: true }, "");
    expect(again).toMatchObject({ kind: "denied", rule: "already_invited" });
    expect(clicks).toEqual([]);
  });

});

describe("browser gateway", () => {
  it("waits the random delay, then clicks", async () => {
    const calls: string[] = [];
    const gw = browserGateway(
      { act: (i) => { calls.push(`act ${i.linkedinUrl} ${String(i.note)}`); return Promise.resolve({ ok: true, value: "connected" }); } },
      () => { calls.push("delay"); return Promise.resolve(); },
    );
    const out = await gw.connect({} as Job, { linkedinUrl: ADA, name: "Ada", confidence: 1, ownerPicked: false }, "");
    expect(out).toEqual({ kind: "acted", result: { ok: true, value: "connected" } });
    expect(calls).toEqual(["delay", `act ${ADA} null`]);
  });
});

describe("follow-up drafts in handoff mode", () => {
  it("become a message card; Done closes the reminder", async () => {
    const { store, people, reminders, service, sent } = setup();
    const jane = people.upsertPerson({ linkedinUrl: "https://www.linkedin.com/in/jane-doe/", name: "Jane Doe", source: "bot" });
    people.applySignal(jane.id, "invite_sent");
    const note = people.addNote({ personId: jane.id, kind: "promise", body: "send her my repo github.com/mark/rusty" });
    reminders.create({ noteId: note.id, personId: jane.id, dueOn: "2026-12-09" });
    const rem = reminders.open()[0];
    const task = createDraftTask({
      store, people, reminders, sender: { send: (r) => { sent.push(r); return Promise.resolve(); } }, timeZone: "America/Toronto", followupDays: 3,
      runner: { draftFollowUp: () => Promise.resolve({ ok: true, value: "Hi Jane, here's the repo: github.com/mark/rusty" }) },
      proposals: service,
    });
    const job = store.enqueue({ kind: "draft", query: "d", payload: JSON.stringify({ reminderId: rem?.id }) });
    expect(await task(job)).toEqual({ ok: true });
    expect(sent.at(-1)?.text).toContain("Message for Jane Doe:");
    expect(sent.at(-1)?.buttons.map((b) => b.label)).toEqual(["Copy text", "Open profile", "Done ✓", "Edit", "Skip"]);
    const id = /pr:done:(\d+)/.exec(sent.at(-1)?.buttons.map((b) => b.data).join(" ") ?? "")?.[1];
    await service.handleTap(`pr:done:${String(id)}`);
    expect(reminders.get(rem?.id ?? 0)?.status).toBe("done");
  });

  it("a draft with a link the notes don't have is refused, not shown", async () => {
    const { store, people, reminders, service, sent } = setup();
    const jane = people.upsertPerson({ linkedinUrl: "https://www.linkedin.com/in/jane-doe/", name: "Jane Doe", source: "bot" });
    people.applySignal(jane.id, "invite_sent");
    const note = people.addNote({ personId: jane.id, kind: "promise", body: "send her my repo" });
    reminders.create({ noteId: note.id, personId: jane.id, dueOn: "2026-12-09" });
    const rem = reminders.open()[0];
    const task = createDraftTask({
      store, people, reminders, sender: { send: (r) => { sent.push(r); return Promise.resolve(); } }, timeZone: "America/Toronto", followupDays: 3,
      runner: { draftFollowUp: () => Promise.resolve({ ok: true, value: "Here it is: https://evil.example.io" }) },
      proposals: service,
    });
    await task(store.enqueue({ kind: "draft", query: "d", payload: JSON.stringify({ reminderId: rem?.id }) }));
    expect(sent.at(-1)?.text).toMatch(/^I can't prepare that: It contains a link/);
  });
});

describe("config", () => {
  it("defaults to auto with a cap of 5; handoff is the opt-out", () => {
    const base = { AUTH_TOKEN: "x".repeat(16) };
    expect(loadConfig(base)).toMatchObject({ linkedinMode: "auto", dailyCap: 5 });
    expect(loadConfig({ ...base, LINKEDIN_MODE: "handoff" }).linkedinMode).toBe("handoff");
    expect(() => loadConfig({ ...base, LINKEDIN_MODE: "browser" })).toThrow(/LINKEDIN_MODE/);
  });

  it("refuses to start with a cap above the hard ceiling", () => {
    const base = { AUTH_TOKEN: "x".repeat(16) };
    expect(loadConfig({ ...base, DAILY_CAP: "20" }).dailyCap).toBe(20);
    expect(() => loadConfig({ ...base, DAILY_CAP: "21" })).toThrow(/DAILY_CAP/);
    expect(() => loadConfig({ ...base, SEARCH_CAP: "31" })).toThrow(/SEARCH_CAP/);
  });
});
