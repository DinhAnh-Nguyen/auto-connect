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
import { browserGateway, handoffGateway } from "./gateway.js";

const ADA = "https://www.linkedin.com/in/ada/";
const strong = JSON.stringify({
  candidates: [{ name: "Ada Lovelace", title: "Engineer", linkedinUrl: ADA, rubric: { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true } }],
});

function setup(opts: { cap?: number } = {}) {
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
    proposals, people, store, sender, reminders, mode: "handoff", threshold: 0.85, dailyCap: opts.cap ?? 5, timeZone: "America/Toronto", now,
    onDone: (p) => { if (p.jobId !== null) extracted.push(p.jobId); },
  });
  const channel = createChannel({
    store, sender, ownerChatId: "42", dailyCap: opts.cap ?? 5, searchCap: 0, proposals: service,
    cardsForJob: (job) => { const p = proposals.latestForJob(job.id); return p?.status === "shown" ? renderCard(p) : []; },
  });
  const log = { act: 0, delays: 0 };
  const runner: Runner = {
    ...crmRunnerStub,
    resolve: () => Promise.resolve({ ok: true, value: strong }),
    searchLinkedIn: () => Promise.reject(new Error("no browser in handoff mode")),
    draftNote: () => Promise.resolve({ ok: true, value: "Hi" }),
    act: () => { log.act++; return Promise.resolve({ ok: true, value: "connected" }); },
  };
  const worker = createWorker({
    store, runner, threshold: 0.85, dailyCap: opts.cap ?? 5, searchCap: 0, now,
    delay: () => { log.delays++; return Promise.resolve(); },
    reporter: { notify: (job) => channel.report(job) },
    gateway: handoffGateway(service),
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

  it("the cap counts invites sent from cards", async () => {
    const { store, worker, proposals, service } = setup({ cap: 1 });
    const a = store.enqueue({ query: "Ada", note: "" });
    await worker.runUntilIdle();
    await service.handleTap(`pr:done:${String(proposals.latestForJob(a.id)?.id)}`);
    const handoff = handoffGateway(service);
    const out = await handoff.connect(store.enqueue({ query: "Bo", note: "" }), { linkedinUrl: "https://www.linkedin.com/in/bo/", name: "Bo", confidence: 1, ownerPicked: false }, "");
    expect(out).toMatchObject({ kind: "denied", rule: "cap" });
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
  it("defaults to handoff; browser is an explicit opt-in", () => {
    const base = { AUTH_TOKEN: "x".repeat(16) };
    expect(loadConfig(base).linkedinMode).toBe("handoff");
    expect(loadConfig({ ...base, LINKEDIN_MODE: "browser" }).linkedinMode).toBe("browser");
    expect(() => loadConfig({ ...base, LINKEDIN_MODE: "auto" })).toThrow(/LINKEDIN_MODE/);
  });
});
