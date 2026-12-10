/**
 * Proposals as a service (ADR-0018, A3): propose (policy first), show the card, and handle the card's
 * buttons. Every external action, from the agent or from a fixed flow, goes through `propose`.
 */
import type { Lang, Reply, Sender } from "../channel/types.js";
import type { Reminders } from "../crm/reminders.js";
import { localDate } from "../crm/time.js";
import { canonicalUrl } from "../crm/url.js";
import { decide, type Actor, type Decision, type PolicyFacts, type Rule } from "../policy/policy.js";
import type { PeopleStore, Person } from "../store/people.js";
import type { Store } from "../store/store.js";
import { CARD_TEXT, renderCard } from "./cards.js";
import type { NewProposal, Proposal, ProposalStore } from "./store.js";

export interface ProposalDeps {
  proposals: ProposalStore;
  people: PeopleStore;
  store: Store;
  sender: Sender;
  reminders?: Reminders;
  threshold: number;
  dailyCap: number;
  timeZone: string;
  now?: () => Date;
  /** Runs after a proposal is marked done and the CRM is updated (A4 wires the connect job and memory). */
  onDone?: (p: Proposal) => void;
}

export interface ProposeInput extends NewProposal {
  /** Text the owner wrote that this draft may quote (links, emails). The person's notes are added automatically. */
  ownerText?: string;
}

export type ProposeResult = { ok: true; proposal: Proposal } | { ok: false; rule: Rule; reason: string };

export interface ProposalService {
  /** Checks policy and records the proposal. Does not send the card: the caller decides when. */
  propose(input: ProposeInput): ProposeResult;
  /** Proposes and, when allowed, shows the card; when denied, says why. */
  proposeAndShow(input: ProposeInput): Promise<ProposeResult>;
  cards(p: Proposal): Reply[];
  /** The facts the policy sees for this draft, for a card (owner) or a bot click (bot). */
  facts(input: ProposeInput, actor?: Actor): PolicyFacts;
  /**
   * The same rules for a click the bot would do itself (auto mode). Records nothing: the caller acts, and the
   * job's own row then counts against the cap.
   */
  checkBot(input: ProposeInput): Decision;
  /** A pr:* button. False when the data isn't ours. */
  handleTap(data: string): Promise<boolean>;
  /** The owner's reply after tapping Edit. False when no edit is waiting. */
  takeEdit(text: string, lang: Lang): Promise<boolean>;
}

const EDIT_KEY = "proposals.editing";
const EDIT_WINDOW_MS = 30 * 60_000;
const NO_NOTE = /^\W*(?:no note|without (?:a )?note|sans note)\W*$/i;

export function createProposalService(deps: ProposalDeps): ProposalService {
  const { proposals, people, store, sender } = deps;
  const now = deps.now ?? (() => new Date());
  const today = (): string => localDate(now(), deps.timeZone);
  const say = (text: string): Promise<void> => sender.send({ text, urgent: false, buttons: [] });

  const personOf = (input: Pick<ProposeInput, "personId" | "linkedinUrl">): Person | undefined => {
    if (input.personId != null) return people.getPerson(input.personId);
    return input.linkedinUrl ? people.findByUrl(input.linkedinUrl) : undefined;
  };

  const facts = (input: ProposeInput, actor: Actor = "owner"): PolicyFacts => {
    const person = personOf(input);
    const day = today();
    const notes = person ? people.notesFor(person.id).map((n) => n.body) : [];
    return {
      actor,
      paused: store.isPaused(),
      threshold: deps.threshold,
      dailyCap: deps.dailyCap,
      // The bot's own invites plus the ones the owner sent from a card.
      connectsToday: store.capUsedToday() + proposals.doneOn("connect", day),
      postsToday: proposals.doneOn("post", day),
      person: person ? { connectionState: person.connectionState, lastMessageAt: proposals.lastMessageAt(person.id) } : null,
      now: now(),
      ownerText: [input.ownerText ?? "", ...notes].join("\n"),
    };
  };

  const urlFor = (input: ProposeInput): string | null => input.linkedinUrl ?? personOf(input)?.linkedinUrl ?? null;

  const checkBot = (input: ProposeInput): Decision => decide({ ...input, linkedinUrl: urlFor(input) }, facts(input, "bot"));

  const propose = (input: ProposeInput): ProposeResult => {
    const person = personOf(input);
    const url = urlFor(input);
    const decision = decide({ ...input, linkedinUrl: url }, facts(input));
    if (!decision.ok) return decision;
    const proposal = proposals.create({
      kind: input.kind,
      text: input.text,
      purpose: input.purpose,
      confidence: input.confidence ?? null,
      ownerPicked: input.ownerPicked ?? false,
      lang: input.lang,
      turnId: input.turnId ?? null,
      jobId: input.jobId ?? null,
      reminderId: input.reminderId ?? null,
      replacesId: input.replacesId ?? null,
      personId: person?.id ?? input.personId ?? null,
      personName: input.personName ?? person?.name ?? null,
      // Only a canonical profile URL is ever stored, so the card's button can't point anywhere else.
      linkedinUrl: url ? canonicalUrl(url) : null,
    });
    return { ok: true, proposal };
  };

  /** CRM effects of a done proposal. The owner already acted in LinkedIn, so this never refuses. */
  const recordDone = (p: Proposal): void => {
    if (p.kind === "connect" && p.linkedinUrl) {
      const person = people.upsertPerson({ linkedinUrl: p.linkedinUrl, name: p.personName ?? "", source: "bot" });
      people.applySignal(person.id, "invite_sent", now().toISOString());
    }
    if (p.kind === "message" && p.reminderId !== null) deps.reminders?.close(p.reminderId, "done");
    deps.onDone?.(p);
  };

  /** Why a card no longer works, in the owner's words. */
  const goneText = (p: Proposal | undefined, lang: Lang): string => {
    const t = CARD_TEXT[lang];
    switch (p?.status) {
      case "done":
        return t.already;
      case "superseded":
        return t.replaced;
      case "expired":
        return t.expired;
      default:
        return t.gone;
    }
  };

  const service: ProposalService = {
    propose,
    checkBot,
    async proposeAndShow(input) {
      const res = propose(input);
      if (!res.ok) {
        await say(CARD_TEXT[input.lang].denied(res.reason));
        return res;
      }
      for (const card of renderCard(res.proposal)) await sender.send(card);
      return res;
    },
    cards: (p) => renderCard(p),
    facts,

    async handleTap(data) {
      const m = /^pr:(done|edit|skip):(\d{1,12})$/.exec(data);
      if (!m) return false;
      const id = Number(m[2]);
      let p = proposals.get(id);
      const lang = p?.lang ?? "en";
      const t = CARD_TEXT[lang];
      if (p && proposals.isExpired(p)) {
        proposals.apply(id, "expire");
        p = proposals.get(id);
      }
      if (p?.status !== "shown") {
        await say(goneText(p, lang));
        return true;
      }
      switch (m[1]) {
        case "done": {
          const res = proposals.apply(id, "done", { day: today() });
          if (!res.ok) {
            await say(goneText(res.current, lang));
            return true;
          }
          recordDone(res.proposal);
          const name = res.proposal.personName ?? "?";
          await say(res.proposal.kind === "post" ? t.recorded.post : t.recorded[res.proposal.kind](name));
          return true;
        }
        case "skip": {
          const res = proposals.apply(id, "skip");
          await say(res.ok ? t.skipped : goneText(res.current, lang));
          return true;
        }
        default: {
          store.setMeta(EDIT_KEY, JSON.stringify({ id, at: now().toISOString() }));
          await say(t.editHow);
          return true;
        }
      }
    },

    async takeEdit(text, lang) {
      const raw = store.getMeta(EDIT_KEY);
      if (raw === undefined) return false;
      store.setMeta(EDIT_KEY, undefined);
      let pending: { id: number; at: string };
      try {
        pending = JSON.parse(raw) as { id: number; at: string };
      } catch {
        return false;
      }
      if (now().getTime() - Date.parse(pending.at) > EDIT_WINDOW_MS) return false;
      const old = proposals.get(pending.id);
      if (old?.status !== "shown" || proposals.isExpired(old)) {
        await say(goneText(old, lang));
        return true;
      }
      const newText = old.kind === "connect" && NO_NOTE.test(text) ? "" : text.trim();
      await service.proposeAndShow({
        kind: old.kind,
        text: newText,
        purpose: old.purpose,
        personId: old.personId,
        personName: old.personName,
        linkedinUrl: old.linkedinUrl,
        confidence: old.confidence,
        ownerPicked: old.ownerPicked,
        lang: old.lang,
        turnId: old.turnId,
        jobId: old.jobId,
        reminderId: old.reminderId,
        replacesId: old.id,
        // The owner typed this text, so its links are theirs.
        ownerText: newText,
      });
      return true;
    },
  };
  return service;
}
