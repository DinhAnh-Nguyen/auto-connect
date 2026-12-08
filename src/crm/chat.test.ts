import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createChannel } from "../channel/channel.js";
import type { Reply } from "../channel/types.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore } from "../store/store.js";
import { CALLBACK_MAX, createCrmChat, parseNote } from "./chat.js";

function setup(lang: "en" | "fr" = "en") {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const now = () => new Date("2026-12-08T15:00:00Z");
  const store = openStore({ path: ":memory:", db, now });
  const people = openPeopleStore(db, now);
  const sent: Reply[] = [];
  const sender = { send: (r: Reply) => { sent.push(r); return Promise.resolve(); } };
  const crm = createCrmChat({ db, store, people, sender, timeZone: "America/Toronto", now });
  const channel = createChannel({ store, sender, ownerChatId: "42", dailyCap: 5, searchCap: 15, crm, now });
  let id = 0;
  const say = (text: string) => channel.handleMessage({ chatId: "42", text, messageId: String(++id) });
  const tap = (data: string) => channel.handleTap({ chatId: "42", data });
  if (lang === "fr") store.enqueue({ query: "x", lang: "fr" }); // the last request's language sets command replies
  const raj = people.upsertPerson({ linkedinUrl: "linkedin.com/in/raj-patel", name: "Raj Patel", company: "Shopify", title: "PM", source: "bot" });
  const ev = people.findOrCreateEvent("Toronto JS", "2026-12-03");
  const enc = people.addEncounter({ personId: raj.id, eventId: ev.id, metOn: "2026-12-03" });
  people.addNote({ personId: raj.id, encounterId: enc, kind: "talk", body: "Rust compilers" });
  people.addNote({ personId: raj.id, encounterId: enc, kind: "promise", body: "send him my repo" });
  const connectJobs = () => (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'connect' AND query <> 'x'").get() as { n: number }).n;
  return { db, store, people, sent, say, tap, raj, connectJobs, last: () => sent.at(-1) };
}

const RAJ_CARD = [
  "Raj Patel (PM, Shopify): not invited",
  "https://www.linkedin.com/in/raj-patel/",
  "Met: Toronto JS, 2026-12-03",
  "Talked about: Rust compilers",
  "Promised: send him my repo",
].join("\n");

describe("recall (C8)", () => {
  it("answers 'what did I talk about with Raj?' with a template card and queues nothing", async () => {
    const s = setup();
    await s.say("What did I talk about with Raj?");
    expect(s.last()?.text).toBe(RAJ_CARD);
    expect(s.connectJobs()).toBe(0);
  });

  it("/who finds by topic in the notes, and by company", async () => {
    const s = setup();
    await s.say("/who rust");
    expect(s.last()?.text).toBe(RAJ_CARD);
    await s.say("/who shopify");
    expect(s.last()?.text).toBe(RAJ_CARD);
  });

  it("/met and an event question list who I met there", async () => {
    const s = setup();
    await s.say("/met toronto js");
    expect(s.last()?.text).toBe("At Toronto JS (2026-12-03) you met: Raj Patel.");
    await s.say("who did I meet at Toronto JS?");
    expect(s.last()?.text).toBe("At Toronto JS (2026-12-03) you met: Raj Patel.");
  });

  it("no match says so and offers to remember someone new", async () => {
    const s = setup();
    await s.say("/who Zelda");
    expect(s.last()).toEqual({ text: 'I don\'t have anyone matching "zelda" yet.', urgent: false, buttons: [{ label: "Remember someone new", data: "crm:new" }] });
  });

  it("two or three matches get one button each, with ids not names", async () => {
    const s = setup();
    const raja = s.people.upsertPerson({ name: "Raja Singh", company: "Stripe", source: "manual" });
    await s.say("/who raj");
    expect(s.last()?.text).toBe("A few people match. Which one?");
    expect(s.last()?.buttons).toEqual([
      { label: "Raj Patel - Shopify", data: `who:${String(s.raj.id)}` },
      { label: "Raja Singh - Stripe", data: `who:${String(raja.id)}` },
    ]);
    await s.tap(`who:${String(s.raj.id)}`);
    expect(s.last()?.text).toBe(RAJ_CARD);
  });

  it("more than three matches asks for a detail", async () => {
    const s = setup();
    for (const n of ["Raj A", "Raj B", "Raj C"]) s.people.upsertPerson({ name: n, source: "manual" });
    await s.say("/who raj");
    expect(s.last()?.text).toMatch(/^Lots of people match/);
  });

  it("answers in French", async () => {
    const s = setup("fr");
    await s.say("qu'est-ce que j'ai dit à Raj ?");
    expect(s.last()?.text).toBe(
      ["Raj Patel (PM, Shopify): pas invité", "https://www.linkedin.com/in/raj-patel/", "Rencontre: Toronto JS, 2026-12-03", "Sujets: Rust compilers", "Promis: send him my repo"].join("\n"),
    );
  });
});

describe("notes (C8)", () => {
  it("/note Name: text adds a fact to a known person", async () => {
    const s = setup();
    await s.say("/note Raj: moving to Berlin in March");
    expect(s.last()?.text).toBe("Noted for Raj Patel.");
    expect(s.people.notesFor(s.raj.id)[0]).toMatchObject({ kind: "fact", body: "moving to Berlin in March" });
  });

  it("free text 'remember that Raj ...' finds Raj by the first words", async () => {
    const s = setup();
    await s.say("remember that Raj is moving to Berlin");
    expect(s.last()?.text).toBe("Noted for Raj Patel.");
  });

  it("an unknown name becomes a new manual contact", async () => {
    const s = setup();
    await s.say("note for Jane Doe: loves climbing");
    expect(s.last()?.text).toBe("Noted. Jane Doe is new to me, so I added them.");
    expect(s.people.findByName("jane")[0]).toMatchObject({ source: "manual", linkedinUrl: null });
  });

  it("several matches: asks with buttons, then saves to the one tapped", async () => {
    const s = setup();
    const raja = s.people.upsertPerson({ name: "Raja Singh", source: "manual" });
    await s.say("/note raj: likes chess");
    expect(s.last()?.buttons.map((b) => b.data)).toEqual([`noteto:${String(s.raj.id)}`, `noteto:${String(raja.id)}`]);
    await s.tap(`noteto:${String(raja.id)}`);
    expect(s.people.notesFor(raja.id).map((n) => n.body)).toEqual(["likes chess"]);
    await s.tap(`noteto:${String(raja.id)}`); // the pending note is used once
    expect(s.people.notesFor(raja.id)).toHaveLength(1);
  });

  it("a note with no name asks how to write it", async () => {
    const s = setup();
    await s.say("add a note for Jane");
    expect(s.last()?.text).toBe("Tell me who it's about, like: /note Jane Doe: loves Rust");
  });

  it("parses who and what", () => {
    expect(parseNote("note for Jane: loves Rust")).toEqual({ name: "Jane", body: "loves Rust" });
    expect(parseNote("save a note about david chen - hiring backend devs")).toEqual({ name: "david chen", body: "hiring backend devs" });
    expect(parseNote("note pour Marie : aime le vélo")).toEqual({ name: "Marie", body: "aime le vélo" });
    expect(parseNote("retiens que Paul cherche un stage")).toEqual({ name: null, body: "Paul cherche un stage" });
  });
});

describe("/event and Undo", () => {
  it("/event sets the current event", async () => {
    const s = setup();
    await s.say("/event DevFest Toronto");
    expect(s.last()?.text).toBe("Got it: people you add in the next 12 hours were met at DevFest Toronto.");
    expect(JSON.parse(s.store.getMeta("crm.current_event") ?? "{}")).toMatchObject({ name: "DevFest Toronto", heldOn: "2026-12-08" });
  });

  it("Undo on nothing says so", async () => {
    const s = setup();
    await s.tap("undo:999");
    expect(s.last()?.text).toBe("There was nothing left to undo.");
  });

  it("every CRM button fits Telegram's 64-byte callback limit", async () => {
    const s = setup();
    s.people.upsertPerson({ name: "Raja Singh", source: "manual" });
    await s.say("/who raj");
    for (const b of s.sent.flatMap((r) => r.buttons)) expect(Buffer.byteLength(b.data)).toBeLessThanOrEqual(CALLBACK_MAX);
  });
});
