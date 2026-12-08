import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Reply } from "../channel/types.js";
import type { RunnerResult } from "../runner/types.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore, type Job } from "../store/store.js";
import { undoExtraction } from "./extract.js";
import { createDraftTask, createFollowupChat, digestChore, reminderHook } from "./followups.js";
import { dueDate, openReminders } from "./reminders.js";

function setup(draft: RunnerResult<string> = { ok: true, value: "Hi Jane, here's the repo I mentioned: ..." }) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  let now = new Date("2026-12-11T14:30:00Z"); // 09:30 in Toronto
  const clock = () => now;
  const store = openStore({ path: ":memory:", db, now: clock, timeZone: "America/Toronto" });
  const people = openPeopleStore(db, clock);
  const reminders = openReminders(db, clock);
  const sent: Reply[] = [];
  const sender = { send: (r: Reply) => { sent.push(r); return Promise.resolve(); } };
  const deps = { store, people, reminders, sender, timeZone: "America/Toronto", followupDays: 3, now: clock };
  const chat = createFollowupChat(deps);
  const digest = digestChore(deps);
  const drafts: { name: string; notes: string[] }[] = [];
  const draftTask = createDraftTask({ ...deps, runner: { draftFollowUp: (i) => { drafts.push(i); return Promise.resolve(draft); } } });
  const hook = reminderHook(reminders, 3);

  /** Jane, met at Toronto JS on Dec 8, promised to send her the repo (job 7 wrote it). */
  const jane = people.upsertPerson({ linkedinUrl: "https://www.linkedin.com/in/jane-doe/", name: "Jane Doe", source: "bot" });
  const ev = people.findOrCreateEvent("Toronto JS", "2026-12-08");
  const enc = people.addEncounter({ personId: jane.id, eventId: ev.id, metOn: "2026-12-08", jobId: 7 });
  people.addNote({ personId: jane.id, encounterId: enc, kind: "talk", body: "Rust compilers", jobId: 7 });
  const promise = people.addNote({ personId: jane.id, encounterId: enc, kind: "promise", body: "send her my repo", jobId: 7 });
  hook(jane, [{ noteId: promise.id, text: promise.body, dueHint: null, metOn: "2026-12-08" }]);
  const [rem] = reminders.open();
  if (!rem) throw new Error("no reminder");
  const queuedDrafts = (): Job[] =>
    (db.prepare("SELECT id FROM jobs WHERE kind = 'draft'").all() as { id: number }[]).map((r) => store.getJob(r.id) as Job);
  return { db, store, people, reminders, sent, chat, digest, draftTask, drafts, hook, jane, promise, rem, queuedDrafts, setNow: (iso: string) => { now = new Date(iso); }, clock };
}

describe("due dates", () => {
  it.each([
    [null, "2026-12-11"],
    ["", "2026-12-11"],
    ["tomorrow", "2026-12-09"],
    ["demain", "2026-12-09"],
    ["next week", "2026-12-15"],
    ["la semaine prochaine", "2026-12-15"],
    ["in 5 days", "2026-12-13"],
    ["Friday", "2026-12-11"], // Dec 8 2026 is a Tuesday
    ["vendredi", "2026-12-11"],
    ["Tuesday", "2026-12-15"], // the same weekday means next week, never the day we met
    ["2026-12-20", "2026-12-20"],
    ["2026-01-01", "2026-12-11"], // in the past: ignored
    ["whenever", "2026-12-11"],
  ])("met 2026-12-08, hint %s -> %s", (hint, expected) => {
    expect(dueDate("2026-12-08", hint, 3)).toBe(expected);
  });
});

describe("reminders (C11)", () => {
  it("one promise note makes one reminder, even if extraction runs again", () => {
    const s = setup();
    s.hook(s.jane, [{ noteId: s.promise.id, text: "send her my repo", dueHint: "tomorrow", metOn: "2026-12-08" }]);
    expect(s.reminders.open()).toHaveLength(1);
    expect(s.rem).toMatchObject({ dueOn: "2026-12-11", eventName: "Toronto JS", personName: "Jane Doe", status: "open" });
  });

  it("Undo of the extraction removes its reminder too", () => {
    const s = setup();
    undoExtraction(s.db, 7);
    expect(s.reminders.open()).toEqual([]);
  });

  it("the digest lists what's due, grouped by event, with one button per line", async () => {
    const s = setup();
    await s.digest.run(s.clock());
    expect(s.sent.at(-1)).toEqual({
      text: "Follow-ups due (1):\n\nToronto JS\n1. Jane Doe: send her my repo",
      urgent: false,
      buttons: [{ label: "1. Jane Doe", data: `rem:${String(s.rem.id)}` }],
    });
  });

  it("nothing due, nothing sent", async () => {
    const s = setup();
    s.setNow("2026-12-09T14:30:00Z");
    await s.digest.run(s.clock());
    expect(s.sent).toEqual([]);
  });

  it("after days away, one 'while you were away' digest, in French too", async () => {
    const s = setup();
    s.store.enqueue({ query: "connecte-moi avec Marie", lang: "fr" });
    s.setNow("2026-12-16T14:30:00Z");
    await s.digest.run(s.clock());
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]?.text).toBe("Pendant votre absence, 1 suivi est arrivé à échéance :\n\nToronto JS\n1. Jane Doe: send her my repo");
  });

  it("/followups off silences the digest, on brings it back", async () => {
    const s = setup();
    await s.chat.handleCommand("followups", "off", "en");
    expect(s.sent.at(-1)?.text).toMatch(/^Follow-up messages are off/);
    await s.digest.run(s.clock());
    expect(s.sent).toHaveLength(1);
    await s.chat.handleCommand("followups", "on", "en");
    await s.digest.run(s.clock());
    expect(s.sent.at(-1)?.text).toMatch(/^Follow-ups due/);
  });

  it("/followups lists open reminders now", async () => {
    const s = setup();
    await s.chat.handleCommand("followups", "", "en");
    expect(s.sent.at(-1)?.text).toBe("Open follow-ups (1):\n1. Jane Doe: send her my repo (due 2026-12-11)");
  });

  it("a line's button opens the card; Done, Snooze and Dismiss change its state", async () => {
    const s = setup();
    const id = String(s.rem.id);
    await s.chat.handleTap(`rem:${id}`);
    expect(s.sent.at(-1)?.buttons.map((b) => b.data)).toEqual([`rem:draft:${id}`, `rem:done:${id}`, `rem:snooze:${id}`, `rem:dismiss:${id}`]);
    await s.chat.handleTap(`rem:snooze:${id}`);
    expect(s.reminders.get(s.rem.id)?.dueOn).toBe("2026-12-14");
    expect(s.sent.at(-1)?.text).toBe("Snoozed until 2026-12-14.");
    await s.chat.handleTap(`rem:done:${id}`);
    expect(s.reminders.get(s.rem.id)?.status).toBe("done");
    await s.chat.handleTap(`rem:dismiss:${id}`);
    expect(s.reminders.get(s.rem.id)?.status).toBe("done");
    expect(s.sent.at(-1)?.text).toBe("That follow-up is already closed.");
  });

  it("Draft queues a draft job (never a connect), then shows the text and a profile link; nothing is sent to Jane", async () => {
    const s = setup();
    await s.chat.handleTap(`rem:draft:${String(s.rem.id)}`);
    const [job] = s.queuedDrafts();
    expect(job).toMatchObject({ kind: "draft", status: "queued" });
    expect(s.store.capUsedToday()).toBe(0);
    if (!job) throw new Error("no draft job");
    expect(await s.draftTask(job)).toEqual({ ok: true });
    expect(s.drafts).toEqual([{ name: "Jane Doe", notes: ["send her my repo", "Rust compilers"], lang: "en" }]);
    expect(s.sent.at(-1)).toEqual({
      text: "Here's a message for Jane Doe. Copy it and send it yourself:\n\nHi Jane, here's the repo I mentioned: ...",
      urgent: false,
      buttons: [{ label: "Open profile", data: "", url: "https://www.linkedin.com/in/jane-doe/" }],
    });
  });

  it("a failed draft says so once and isn't retried", async () => {
    const s = setup({ ok: false, failure: "timeout" });
    await s.chat.handleTap(`rem:draft:${String(s.rem.id)}`);
    const [job] = s.queuedDrafts();
    if (!job) throw new Error("no draft job");
    expect(await s.draftTask(job)).toEqual({ ok: true });
    expect(s.sent.at(-1)?.text).toBe("I couldn't draft a message right now. Try again later.");
  });

  it("a draft job with a bad payload writes and sends nothing", async () => {
    const s = setup();
    const job = s.store.enqueue({ kind: "draft", query: "x", payload: '{"reminderId":"1; DROP TABLE"}' });
    expect(await s.draftTask(job)).toEqual({ ok: false, failure: "error" });
    expect(s.sent).toEqual([]);
  });
});
