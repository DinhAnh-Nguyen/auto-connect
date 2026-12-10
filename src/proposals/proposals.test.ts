import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createChannel } from "../channel/channel.js";
import type { Reply, Sender } from "../channel/types.js";
import { openReminders } from "../crm/reminders.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore } from "../store/store.js";
import { COPY_MAX, POST_COMPOSER_URL, renderCard } from "./cards.js";
import { createProposalService, type ProposalDeps } from "./service.js";
import { CARD_TTL_MS, nextProposal, type ProposalEvent, type ProposalStatus } from "./state.js";
import { openProposals, payloadHash, type Proposal } from "./store.js";

const JANE = "https://www.linkedin.com/in/jane-doe/";

function setup(over: Partial<ProposalDeps> = {}) {
  let clock = new Date("2026-12-09T15:00:00Z");
  const now = () => clock;
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const store = openStore({ path: ":memory:", db, now, timeZone: "America/Toronto" });
  const people = openPeopleStore(db, now);
  const proposals = openProposals(db, now);
  const reminders = openReminders(db, now);
  const sent: Reply[] = [];
  const sender: Sender = { send: (r) => { sent.push(r); return Promise.resolve(); } };
  const done: Proposal[] = [];
  const svc = createProposalService({
    proposals, people, store, sender, reminders,
    threshold: 0.85, dailyCap: 5, timeZone: "America/Toronto", now,
    onDone: (p) => done.push(p),
    ...over,
  });
  const advance = (ms: number) => { clock = new Date(clock.getTime() + ms); };
  return { db, store, people, proposals, reminders, sent, svc, done, advance };
}

const invite = { kind: "connect" as const, text: "Great chatting at Toronto JS!", purpose: "personal" as const, linkedinUrl: "linkedin.com/in/Jane-Doe", personName: "Jane Doe", confidence: 0.92, lang: "en" as const };
const texts = (sent: Reply[]) => sent.map((r) => r.text);

describe("proposal state machine", () => {
  const ALL: ProposalStatus[] = ["shown", "approved", "executing", "done", "failed", "unknown", "skipped", "expired", "superseded"];
  const EVENTS: ProposalEvent[] = ["done", "skip", "supersede", "expire", "approve", "start", "fail", "crash"];

  it("allows exactly the documented moves", () => {
    const allowed = ALL.flatMap((s) => EVENTS.filter((e) => nextProposal(s, e)).map((e) => `${s}+${e}=${String(nextProposal(s, e))}`));
    expect(allowed).toEqual([
      "shown+done=done", "shown+skip=skipped", "shown+supersede=superseded", "shown+expire=expired", "shown+approve=approved",
      "approved+skip=skipped", "approved+start=executing",
      "executing+done=done", "executing+fail=failed", "executing+crash=unknown",
      "unknown+done=done",
    ]);
  });

  it("never retries after a crash: unknown can't go back to executing", () => {
    expect(nextProposal("unknown", "start")).toBeNull();
    expect(nextProposal("unknown", "approve")).toBeNull();
  });
});

describe("proposal store", () => {
  it("stores only canonical profile URLs and a hash of what the card shows", () => {
    const { svc } = setup();
    const r = svc.propose(invite);
    expect(r.ok && r.proposal).toMatchObject({ status: "shown", linkedinUrl: JANE, payloadHash: payloadHash({ ...invite, linkedinUrl: JANE }) });
  });

  it("compare-and-set: two Done taps, one wins", () => {
    const { proposals, svc } = setup();
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    expect(proposals.apply(r.proposal.id, "done", { day: "2026-12-09" }).ok).toBe(true);
    expect(proposals.apply(r.proposal.id, "done", { day: "2026-12-09" })).toMatchObject({ ok: false, current: { status: "done" } });
  });

  it("refuses when the text changed since the card was shown", () => {
    const { db, proposals, svc } = setup();
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    db.prepare("UPDATE proposals SET text = 'tampered', payload_hash = 'x' WHERE id = ?").run(r.proposal.id);
    expect(proposals.apply(r.proposal.id, "done", { expectHash: r.proposal.payloadHash }).ok).toBe(false);
  });

  it("an edit supersedes the old proposal in the same transaction", () => {
    const { proposals, svc } = setup();
    const a = svc.propose(invite);
    if (!a.ok) throw new Error("denied");
    const b = svc.propose({ ...invite, text: "Shorter!", replacesId: a.proposal.id });
    expect(b.ok).toBe(true);
    expect(proposals.get(a.proposal.id)?.status).toBe("superseded");
  });
});

describe("cards", () => {
  const base: Proposal = {
    id: 7, kind: "connect", status: "shown", personId: 1, personName: "Jane Doe", linkedinUrl: JANE, text: "Hi Jane!", purpose: "personal",
    payloadHash: "h", confidence: 0.9, ownerPicked: false, lang: "en", turnId: null, jobId: null, reminderId: null, replacesId: null,
    createdAt: "2026-12-09T15:00:00Z", decidedAt: null,
  };

  it("an invite card: note, copy, open profile, done, edit, skip", () => {
    const [card] = renderCard(base);
    expect(card?.text).toBe("Invite Jane Doe on LinkedIn\nNote: “Hi Jane!”\n\nSend it yourself in LinkedIn, then tap Done.");
    expect(card?.buttons).toEqual([
      { label: "Copy note", data: "", copy: "Hi Jane!" },
      { label: "Open profile", data: "", url: JANE },
      { label: "Done ✓", data: "pr:done:7" },
      { label: "Edit", data: "pr:edit:7" },
      { label: "Skip", data: "pr:skip:7" },
    ]);
  });

  it("an invite without a note has no copy button", () => {
    const [card] = renderCard({ ...base, text: "" });
    expect(card?.text).toContain("No note.");
    expect(card?.buttons.some((b) => b.copy !== undefined)).toBe(false);
  });

  it("text over the copy limit is sent as its own message first", () => {
    const long = "x".repeat(COPY_MAX + 1);
    const cards = renderCard({ ...base, kind: "message", text: long });
    expect(cards).toHaveLength(2);
    expect(cards[0]?.text).toBe(long);
    expect(cards[1]?.text).toContain("Long-press the message above");
    expect(cards[1]?.buttons.some((b) => b.copy !== undefined)).toBe(false);
  });

  it("a post opens the composer; nothing else but a canonical profile is ever linked", () => {
    expect(renderCard({ ...base, kind: "post", linkedinUrl: null })[0]?.buttons).toContainEqual({ label: "Open LinkedIn", data: "", url: POST_COMPOSER_URL });
    const evil = renderCard({ ...base, linkedinUrl: "https://evil.example/in/x" })[0];
    expect(evil?.buttons.some((b) => b.url !== undefined)).toBe(false);
  });

  it("French", () => {
    expect(renderCard({ ...base, lang: "fr" })[0]?.text).toContain("Inviter Jane Doe sur LinkedIn");
  });
});

describe("proposal service", () => {
  it("shows the card when policy allows, and explains when it doesn't", async () => {
    const { svc, sent } = setup();
    expect((await svc.proposeAndShow(invite)).ok).toBe(true);
    expect(sent[0]?.text).toContain("Invite Jane Doe");
    const low = await svc.proposeAndShow({ ...invite, linkedinUrl: "linkedin.com/in/someone-else", confidence: 0.5 });
    expect(low).toMatchObject({ ok: false, rule: "low_confidence" });
    expect(sent.at(-1)?.text).toMatch(/^I can't prepare that: Not sure/);
  });

  it("Done records the invite in the CRM, counts toward today's cap and calls onDone", async () => {
    const { svc, sent, people, done } = setup();
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    await svc.handleTap(`pr:done:${String(r.proposal.id)}`);
    expect(texts(sent)).toEqual(["Recorded: invite to Jane Doe."]);
    expect(people.findByUrl(JANE)?.connectionState).toBe("invited");
    expect(svc.facts(invite).connectsToday).toBe(1);
    expect(done.map((p) => p.id)).toEqual([r.proposal.id]);
    // Now that she's invited, a second invite is refused by policy.
    expect(svc.propose(invite)).toMatchObject({ ok: false, rule: "already_invited" });
  });

  it("invites the owner marked done count against the bot's cap, but never block a card", async () => {
    const { svc } = setup({ dailyCap: 1 });
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    await svc.handleTap(`pr:done:${String(r.proposal.id)}`);
    const raj = { ...invite, linkedinUrl: "linkedin.com/in/raj" };
    expect(svc.checkBot(raj)).toMatchObject({ ok: false, rule: "cap" });
    expect(svc.propose(raj)).toMatchObject({ ok: true });
  });

  it("Done twice says already recorded; Skip records nothing", async () => {
    const { svc, sent, people } = setup();
    const a = svc.propose(invite);
    const b = svc.propose({ ...invite, linkedinUrl: "linkedin.com/in/raj", personName: "Raj" });
    if (!a.ok || !b.ok) throw new Error("denied");
    await svc.handleTap(`pr:done:${String(a.proposal.id)}`);
    await svc.handleTap(`pr:done:${String(a.proposal.id)}`);
    await svc.handleTap(`pr:skip:${String(b.proposal.id)}`);
    await svc.handleTap(`pr:done:${String(b.proposal.id)}`);
    expect(texts(sent)).toEqual(["Recorded: invite to Jane Doe.", "Already recorded.", "Skipped. Nothing was recorded.", "That card is no longer active."]);
    expect(people.findByUrl("linkedin.com/in/raj")).toBeUndefined();
  });

  it("a card expires after 48 h", async () => {
    const { svc, sent, advance, proposals } = setup();
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    advance(CARD_TTL_MS + 1);
    await svc.handleTap(`pr:done:${String(r.proposal.id)}`);
    expect(texts(sent)).toEqual(["That card expired. Ask me again if you still want it."]);
    expect(proposals.get(r.proposal.id)?.status).toBe("expired");
  });

  it("Edit: the next message becomes the new text, on a new card; the old card stops working", async () => {
    const { svc, sent, proposals } = setup();
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    await svc.handleTap(`pr:edit:${String(r.proposal.id)}`);
    expect(await svc.takeEdit("Hi Jane, loved your talk on Rust", "en")).toBe(true);
    expect(sent.at(-1)?.text).toContain("Note: “Hi Jane, loved your talk on Rust”");
    expect(proposals.get(r.proposal.id)?.status).toBe("superseded");
    await svc.handleTap(`pr:done:${String(r.proposal.id)}`);
    expect(sent.at(-1)?.text).toBe("That card was replaced by a newer one.");
    // Nothing waiting any more.
    expect(await svc.takeEdit("hello", "en")).toBe(false);
  });

  it("Edit: 'no note' drops an invite note; links the owner types are allowed", async () => {
    const { svc, sent, people } = setup();
    people.upsertPerson({ linkedinUrl: JANE, name: "Jane Doe", source: "manual" });
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    await svc.handleTap(`pr:edit:${String(r.proposal.id)}`);
    await svc.takeEdit("no note", "en");
    expect(sent.at(-1)?.text).toContain("No note.");
  });

  it("an edit that breaks a rule is refused and the old card keeps working", async () => {
    const { svc, sent, proposals } = setup();
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    await svc.handleTap(`pr:edit:${String(r.proposal.id)}`);
    await svc.takeEdit("x".repeat(201), "en");
    expect(sent.at(-1)?.text).toMatch(/^I can't prepare that: Too long/);
    expect(proposals.get(r.proposal.id)?.status).toBe("shown");
  });

  it("Done on a message closes its reminder", async () => {
    const { svc, people, reminders } = setup();
    const jane = people.upsertPerson({ linkedinUrl: JANE, name: "Jane Doe", source: "import" });
    people.applySignal(jane.id, "seen_connected");
    const note = people.addNote({ personId: jane.id, kind: "promise", body: "send repo" });
    reminders.create({ noteId: note.id, personId: jane.id, dueOn: "2026-12-09" });
    const rem = reminders.open()[0];
    const r = svc.propose({ kind: "message", text: "Here's the repo!", purpose: "professional_followup", personId: jane.id, lang: "en", reminderId: rem?.id ?? null });
    if (!r.ok) throw new Error(r.reason);
    await svc.handleTap(`pr:done:${String(r.proposal.id)}`);
    expect(reminders.get(rem?.id ?? 0)?.status).toBe("done");
    // The 7-day rule now applies to Jane.
    expect(svc.propose({ kind: "message", text: "again", purpose: "personal", personId: jane.id, lang: "en" })).toMatchObject({ ok: false, rule: "recent_message" });
  });

  it("ignores data that isn't a proposal button", async () => {
    const { svc } = setup();
    expect(await svc.handleTap("rem:done:1")).toBe(false);
    expect(await svc.handleTap("pr:launch:1")).toBe(false);
  });
});

describe("channel wiring", () => {
  it("routes pr:* taps and the edit reply to the proposal service before anything else", async () => {
    const { svc, store, sent } = setup();
    const sender: Sender = { send: (r) => { sent.push(r); return Promise.resolve(); } };
    const channel = createChannel({ store, sender, ownerChatId: "42", dailyCap: 5, searchCap: 0, proposals: svc });
    const r = svc.propose(invite);
    if (!r.ok) throw new Error("denied");
    await channel.handleTap({ chatId: "42", data: `pr:edit:${String(r.proposal.id)}` });
    // This would otherwise read as a new connect request.
    await channel.handleMessage({ chatId: "42", text: "connect me with Jane at the meetup", messageId: "9" });
    expect(store.getJob(1)).toBeUndefined();
    expect(sent.at(-1)?.text).toContain("Note: “connect me with Jane at the meetup”");
  });
});
