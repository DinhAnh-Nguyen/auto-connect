/**
 * The LinkedIn gateway (ADR-0018, A4): the one socket every LinkedIn action plugs into.
 *
 * Hexagonal architecture: the worker talks to this port; adapters are the plugs. The default adapter,
 * **handoff**, never touches LinkedIn: it turns the action into a proposal card and the owner does the
 * click. The **browser** adapter is today's Playwright Act, kept for owners who opt in with
 * LINKEDIN_MODE=browser (ADR-0002's accepted risk). Switching is a config change, not a rewrite.
 */
import type { LinkedInMode } from "../policy/policy.js";
import type { ProposalService } from "../proposals/service.js";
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
  /** Handoff: a card is waiting for the owner. */
  | { kind: "handoff"; proposalId: number }
  /** Handoff: policy refused (the worker's own dedupe and cap checks normally catch these first). */
  | { kind: "denied"; rule: string; reason: string };

export interface LinkedInGateway {
  readonly mode: LinkedInMode;
  /** Runs after Resolve, dedupe, the cap and the note question. `note` "" means no note. */
  connect(job: Job, target: ConnectTarget, note: string): Promise<ConnectOutcome>;
}

/** Handoff: the action becomes a card. No delay is needed: nothing automated happens on LinkedIn. */
export function handoffGateway(proposals: Pick<ProposalService, "propose">): LinkedInGateway {
  return {
    mode: "handoff",
    connect(job, target, note) {
      const res = proposals.propose({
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
      });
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
