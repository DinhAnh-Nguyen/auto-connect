/**
 * The policy engine (ADR-0018, A2): one pure function that allows or denies an external action.
 *
 * Analogy: the health inspector. Written rules, checked the same way every time, that nobody can talk
 * their way around. That is why this is code and not a second LLM: an LLM guard can be argued with by
 * the same injected text that fooled the first model. Claude may *label* things (the draft's purpose);
 * code decides.
 *
 * No I/O in this file (enforced by a lint rule): the caller gathers the facts, so every rule is a row in
 * a table test.
 */
import { canonicalUrl } from "../crm/url.js";
import type { ConnectionState } from "../crm/state.js";

export type ProposalKind = "connect" | "message" | "post";
/** What a draft is for. `commercial` means it asks the reader to buy, hire or try something (CASL). */
export type Purpose = "personal" | "professional_followup" | "commercial";
/**
 * Who touches LinkedIn by default. `auto` (the default): the bot sends invites itself while today's cap has
 * room, then hands the rest to the owner as cards. `handoff`: the bot never touches LinkedIn.
 */
export type LinkedInMode = "handoff" | "auto";
/** Who does the click this decision is about: the owner from a card, or the bot's browser. */
export type Actor = "owner" | "bot";

export interface ProposalDraft {
  kind: ProposalKind;
  /** connect: the invite note ("" = no note). message and post: the text. */
  text: string;
  purpose: Purpose;
  /** connect only: the profile to invite. */
  linkedinUrl?: string | null;
  /** connect only: rubric confidence (ADR-0004), or null when the owner picked the person. */
  confidence?: number | null;
  /** The owner chose this person themselves (tap or pasted link): skips the confidence rule. */
  ownerPicked?: boolean;
}

export interface PolicyFacts {
  actor: Actor;
  paused: boolean;
  threshold: number;
  dailyCap: number;
  /**
   * Invites sent today, by the bot or by the owner from a card. Both count, so the bot never pushes the
   * day's total past the cap. The cap itself only stops the bot: it is the robot's speed limit, not the owner's.
   */
  connectsToday: number;
  postsToday: number;
  /** The CRM row for the target, when there is one. */
  person: { connectionState: ConnectionState; lastMessageAt: string | null } | null;
  now: Date;
  /** Everything the owner wrote or saved that this draft may quote: a link or email must come from here. */
  ownerText: string;
}

export type Rule =
  | "paused"
  | "commercial"
  | "empty"
  | "too_long"
  | "foreign_link"
  | "bad_target"
  | "already_connected"
  | "already_invited"
  | "low_confidence"
  | "cap"
  | "not_connected"
  | "recent_message"
  | "post_cap";

export type Decision = { ok: true } | { ok: false; rule: Rule; reason: string };

/** LinkedIn's invite-note limit on free accounts, and our own limits for messages and posts. */
export const LIMITS: Record<ProposalKind, number> = { connect: 200, message: 1000, post: 3000 };
/** At most one drafted message per person per week (ADR-0017). */
export const MESSAGE_GAP_DAYS = 7;
export const POSTS_PER_DAY = 1;
const DAY_MS = 24 * 60 * 60_000;

const deny = (rule: Rule, reason: string): Decision => ({ ok: false, rule, reason });

/** Links, bare domains and email addresses in a text, lower-cased, without trailing punctuation. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"]+|www\.[^\s<>"]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|ca|io|dev|org|net|app|ai|co|me|gg|xyz|ly)\b(?:\/[^\s<>"]*)?/gi) ?? [];
  return found.map((l) => l.toLowerCase().replace(/[).,;:!?'"\]]+$/, ""));
}

/** Allow or deny one proposal. Rules run cheapest and most general first; the first failure wins. */
export function decide(d: ProposalDraft, f: PolicyFacts): Decision {
  // A checkpoint pause only stops the bot: on a card the owner is the one touching LinkedIn.
  if (f.paused && f.actor === "bot") return deny("paused", "The queue is paused after a LinkedIn checkpoint. Run /resume first.");
  if (d.purpose === "commercial") {
    return deny(
      "commercial",
      "This reads like a commercial message. Canada's anti-spam law (CASL) needs consent, sender details and an unsubscribe option for those, so I don't draft them. Rewrite it as a personal follow-up.",
    );
  }
  const text = d.text.trim();
  if (d.kind !== "connect" && text === "") return deny("empty", "There's no text to send.");
  if (text.length > LIMITS[d.kind]) return deny("too_long", `Too long: ${String(text.length)} characters, the limit is ${String(LIMITS[d.kind])}.`);

  const owner = f.ownerText.toLowerCase();
  const foreign = linksIn(text).filter((l) => !owner.includes(l));
  if (foreign.length) return deny("foreign_link", `It contains a link or address the owner never gave: ${foreign.join(", ")}. Remove it.`);

  switch (d.kind) {
    case "connect": {
      if (!d.linkedinUrl || !canonicalUrl(d.linkedinUrl)) return deny("bad_target", "That is not a linkedin.com/in/ profile link.");
      if (f.person?.connectionState === "connected") return deny("already_connected", "Already connected.");
      if (f.person?.connectionState === "invited" || f.person?.connectionState === "stale") return deny("already_invited", "An invite is already pending.");
      if (!d.ownerPicked && (d.confidence ?? 0) < f.threshold) {
        return deny("low_confidence", "Not sure this is the right person. Ask the owner to confirm, or for a detail like their company.");
      }
      if (f.actor === "bot" && f.connectsToday >= f.dailyCap) return deny("cap", `Today's automatic invite cap (${String(f.dailyCap)}) is used up.`);
      return { ok: true };
    }
    case "message": {
      // The bot only learns an invite was accepted from an import or the (off by default) sync, so an invited
      // person may well be connected: the owner will see in LinkedIn. The bot itself must be sure.
      const state = f.person?.connectionState ?? "none";
      const reachable = f.actor === "bot" ? state === "connected" : state === "connected" || state === "invited" || state === "stale";
      if (!f.person || !reachable) return deny("not_connected", "There's no connection or invite with them yet. Invite them first.");
      const last = f.person.lastMessageAt ? Date.parse(f.person.lastMessageAt) : NaN;
      if (!Number.isNaN(last) && f.now.getTime() - last < MESSAGE_GAP_DAYS * DAY_MS) {
        return deny("recent_message", `A message to them went out less than ${String(MESSAGE_GAP_DAYS)} days ago.`);
      }
      return { ok: true };
    }
    case "post":
      if (f.postsToday >= POSTS_PER_DAY) return deny("post_cap", "One post a day is plenty. Try again tomorrow.");
      return { ok: true };
  }
}
