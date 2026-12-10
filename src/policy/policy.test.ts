import { describe, expect, it } from "vitest";
import { decide, linksIn, type PolicyFacts, type ProposalDraft, type Rule } from "./policy.js";

const NOW = new Date("2026-12-09T12:00:00Z");
const JANE = "https://www.linkedin.com/in/jane-doe/";

const facts = (over: Partial<PolicyFacts> = {}): PolicyFacts => ({
  actor: "owner",
  paused: false,
  threshold: 0.85,
  dailyCap: 5,
  connectsToday: 0,
  postsToday: 0,
  person: null,
  now: NOW,
  ownerText: "my repo is github.com/mark/rusty and my email mark@example.com",
  ...over,
});
const connect = (over: Partial<ProposalDraft> = {}): ProposalDraft => ({ kind: "connect", text: "Great chatting at Toronto JS!", purpose: "personal", linkedinUrl: JANE, confidence: 0.9, ...over });
const message = (over: Partial<ProposalDraft> = {}): ProposalDraft => ({ kind: "message", text: "Here's the repo: github.com/mark/rusty", purpose: "professional_followup", ...over });
const post = (over: Partial<ProposalDraft> = {}): ProposalDraft => ({ kind: "post", text: "We won the hackathon!", purpose: "personal", ...over });
const connected = { connectionState: "connected" as const, lastMessageAt: null };

// Every rule is one row: [what happens, draft, facts, expected rule or "ok"].
const TABLE: [string, ProposalDraft, PolicyFacts, Rule | "ok"][] = [
  ["a confident connect is allowed", connect(), facts(), "ok"],
  ["a connect without a note is allowed", connect({ text: "" }), facts(), "ok"],
  ["paused stops the bot", connect(), facts({ actor: "bot", paused: true }), "paused"],
  ["paused doesn't stop the owner's card", connect(), facts({ paused: true }), "ok"],
  ["a commercial draft is denied (CASL)", message({ purpose: "commercial" }), facts({ person: connected }), "commercial"],
  ["an empty message is denied", message({ text: "  " }), facts({ person: connected }), "empty"],
  ["an invite note over 200 chars is denied", connect({ text: "x".repeat(201) }), facts(), "too_long"],
  ["a message over 1000 chars is denied", message({ text: "x".repeat(1001) }), facts({ person: connected }), "too_long"],
  ["a post over 3000 chars is denied", post({ text: "x".repeat(3001) }), facts(), "too_long"],
  ["a link the owner gave is fine", message(), facts({ person: connected }), "ok"],
  ["a link the owner never gave is denied", message({ text: "see https://evil.example.io/x" }), facts({ person: connected }), "foreign_link"],
  ["a bare domain counts as a link", message({ text: "check bit.ly/abc" }), facts({ person: connected }), "foreign_link"],
  ["an email the owner never gave is denied", message({ text: "write to jane@corp.com" }), facts({ person: connected }), "foreign_link"],
  ["the owner's own email is fine", message({ text: "mail me at mark@example.com." }), facts({ person: connected }), "ok"],
  ["a non-profile URL can't be invited", connect({ linkedinUrl: "https://www.linkedin.com/company/shopify/" }), facts(), "bad_target"],
  ["a missing URL can't be invited", connect({ linkedinUrl: null }), facts(), "bad_target"],
  ["already connected", connect(), facts({ person: connected }), "already_connected"],
  ["already invited", connect(), facts({ person: { connectionState: "invited", lastMessageAt: null } }), "already_invited"],
  ["a stale invite is still pending", connect(), facts({ person: { connectionState: "stale", lastMessageAt: null } }), "already_invited"],
  ["a withdrawn invite can be sent again", connect(), facts({ person: { connectionState: "withdrawn", lastMessageAt: null } }), "ok"],
  ["low confidence is denied", connect({ confidence: 0.6 }), facts(), "low_confidence"],
  ["no confidence is denied", connect({ confidence: null }), facts(), "low_confidence"],
  ["the owner's pick skips the confidence rule", connect({ confidence: null, ownerPicked: true }), facts(), "ok"],
  ["exactly at the threshold is allowed", connect({ confidence: 0.85 }), facts(), "ok"],
  ["the daily cap stops the bot", connect(), facts({ actor: "bot", connectsToday: 5 }), "cap"],
  ["the bot may send the last invite under the cap", connect(), facts({ actor: "bot", connectsToday: 4 }), "ok"],
  ["a cap of 0 turns the bot's invites off", connect(), facts({ actor: "bot", dailyCap: 0 }), "cap"],
  ["the cap doesn't stop the owner's card", connect(), facts({ connectsToday: 5 }), "ok"],
  ["the bot still needs confidence", connect({ confidence: 0.6 }), facts({ actor: "bot" }), "low_confidence"],
  ["the bot never re-invites", connect(), facts({ actor: "bot", person: { connectionState: "invited", lastMessageAt: null } }), "already_invited"],
  ["a message needs a connection", message(), facts(), "not_connected"],
  ["owner: an invited person may have accepted, so a message card is allowed", message(), facts({ person: { connectionState: "invited", lastMessageAt: null } }), "ok"],
  ["bot: a message needs a confirmed connection", message(), facts({ actor: "bot", person: { connectionState: "invited", lastMessageAt: null } }), "not_connected"],
  ["a message to someone never invited is denied", message(), facts({ person: { connectionState: "none", lastMessageAt: null } }), "not_connected"],
  ["a message after a withdrawn invite is denied", message(), facts({ person: { connectionState: "withdrawn", lastMessageAt: null } }), "not_connected"],
  ["a second message within 7 days is denied", message(), facts({ person: { connectionState: "connected", lastMessageAt: "2026-12-05T12:00:00Z" } }), "recent_message"],
  ["a message after 7 days is fine", message(), facts({ person: { connectionState: "connected", lastMessageAt: "2026-12-01T12:00:00Z" } }), "ok"],
  ["one post a day", post(), facts({ postsToday: 1 }), "post_cap"],
  ["a first post is fine", post(), facts(), "ok"],
];

describe("decide", () => {
  it.each(TABLE)("%s", (_name, draft, f, expected) => {
    const d = decide(draft, f);
    expect(d.ok ? "ok" : d.rule).toBe(expected);
    if (!d.ok) expect(d.reason.length).toBeGreaterThan(5);
  });

  it("checks the commercial rule before anything else the draft could fix", () => {
    const d = decide(message({ purpose: "commercial", text: "buy at https://evil.io" }), facts());
    expect(d).toMatchObject({ ok: false, rule: "commercial" });
  });
});

describe("linksIn", () => {
  it("finds URLs, bare domains and emails, without trailing punctuation", () => {
    expect(linksIn("See https://a.io/x), www.b.com. or c.dev/y! Mail d@e.co")).toEqual(["https://a.io/x", "www.b.com", "c.dev/y", "d@e.co"]);
    expect(linksIn("no links here, just Node.js... and e.g. ok")).toEqual([]);
  });
});
