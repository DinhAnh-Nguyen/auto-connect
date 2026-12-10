/**
 * The LinkedIn gateway (ADR-0018, A4): the one socket every LinkedIn action plugs into.
 *
 * Hexagonal architecture: the worker talks to this port; adapters are the plugs.
 * - **auto** (the default, LINKEDIN_MODE=auto): the bot clicks while the policy allows it (under the daily
 *   cap, queue not paused), and turns the rest into a card for the owner. ADR-0002's accepted risk.
 * - **handoff** (LINKEDIN_MODE=handoff): never touches LinkedIn; every action is a card.
 * - **browser**: the raw Playwright Act with its delay. Used inside auto, and by worker tests.
 * Switching is a config change, not a rewrite.
 */
import type { Rule } from "../policy/policy.js";
import type { ProposalService, ProposeInput } from "../proposals/service.js";
import type { ActOutcome, Runner, RunnerResult } from "../runner/types.js";
import type { Job } from "../store/store.js";

export interface ConnectTarget {
  linkedinUrl: string;
  name: string | null;
  confidence: number;
  /** The owner picked this person (tapped a candidate or pasted the link). */
  ownerPicked: boolean;
}

export type ConnectOutcome =
  /** Browser: the bot clicked (or hit a checkpoint, or failed). */
  | { kind: "acted"; result: RunnerResult<ActOutcome> }
  /** A card is waiting for the owner. `cap`: auto mode handed it over because today's bot cap is used up. */
  | { kind: "handoff"; proposalId: number; reason?: "cap" | "paused" }
  /** Handoff: policy refused (the worker's own dedupe and cap checks normally catch these first). */
  | { kind: "denied"; rule: string; reason: string };

export interface LinkedInGateway {
  readonly mode: "handoff" | "auto" | "browser";
  /** Runs after Resolve, dedupe, the cap and the note question. `note` "" means no note. */
  connect(job: Job, target: ConnectTarget, note: string): Promise<ConnectOutcome>;
}

/** Handoff: the action becomes a card. No delay is needed: nothing automated happens on LinkedIn. */
/** The policy's view of a connect job: the same draft for a card and for a bot click. */
function connectDraft(job: Job, target: ConnectTarget, note: string): ProposeInput {
  return {
    kind: "connect",
    text: note,
    purpose: "personal",
    linkedinUrl: target.linkedinUrl,
    personName: target.name,
    confidence: target.confidence,
    ownerPicked: target.ownerPicked,
    lang: job.lang,
    jobId: job.id,
    // The owner wrote the request and approved the note: links in them are theirs.
    ownerText: `${job.query}\n${note}`,
  };
}

export function handoffGateway(proposals: Pick<ProposalService, "propose">): LinkedInGateway {
  return {
    mode: "handoff",
    connect(job, target, note) {
      const res = proposals.propose(connectDraft(job, target, note));
      return Promise.resolve(res.ok ? { kind: "handoff", proposalId: res.proposal.id } : { kind: "denied", rule: res.rule, reason: res.reason });
    },
  };
}

/** Browser (opt-in): today's Act, with the random delay before the click (ADR-0013). */
export function browserGateway(runner: Pick<Runner, "act">, delay: () => Promise<void>): LinkedInGateway {
  return {
    mode: "browser",
    async connect(_job, target, note) {
      await delay();
      return { kind: "acted", result: await runner.act({ linkedinUrl: target.linkedinUrl, note: note === "" ? null : note }) };
    },
  };
}

/** Bot refusals that the owner can still act on by hand: the card is the way round them. */
const HAND_OVER: ReadonlySet<Rule> = new Set<Rule>(["cap", "paused"]);

/**
 * Auto (default): ask the policy, as the bot, before every click. Allowed: the browser clicks, after its
 * random delay. Over the cap or paused: the same invite becomes a card. Anything else (already connected,
 * not confident, a foreign link in the note): refused, exactly as for a card.
 *
 * The cap is checked here, right before the click, on the serial queue: two jobs can't both see "one left".
 */
export function autoGateway(proposals: Pick<ProposalService, "propose" | "checkBot">, browser: LinkedInGateway): LinkedInGateway {
  const handoff = handoffGateway(proposals);
  return {
    mode: "auto",
    async connect(job, target, note) {
      const verdict = proposals.checkBot(connectDraft(job, target, note));
      if (verdict.ok) return browser.connect(job, target, note);
      if (!HAND_OVER.has(verdict.rule)) return { kind: "denied", rule: verdict.rule, reason: verdict.reason };
      const card = await handoff.connect(job, target, note);
      return card.kind === "handoff" ? { ...card, reason: verdict.rule === "cap" ? "cap" : "paused" } : card;
    },
  };
}
