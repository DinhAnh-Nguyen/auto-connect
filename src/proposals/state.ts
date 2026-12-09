/**
 * A proposal's lifecycle (ADR-0018, A3), as an explicit transition table, like crm/state.ts.
 *
 * Handoff (default): shown → done (owner tapped Done after sending it in LinkedIn) | skipped | expired | superseded.
 * Browser (opt-in):  shown → approved → executing → done | failed | unknown.
 *
 * An event that makes no sense for the current status is refused, not applied. `unknown` is terminal on
 * purpose: if the app crashed after the browser click, it must never retry on its own (ADR-0017).
 */
export type ProposalStatus = "shown" | "approved" | "executing" | "done" | "failed" | "unknown" | "skipped" | "expired" | "superseded";

export type ProposalEvent =
  /** The owner did it themselves and tapped Done (handoff), or the executor finished (browser). */
  | "done"
  | "skip"
  /** Edited: a newer proposal replaces this one. */
  | "supersede"
  | "expire"
  /** Browser mode: the owner tapped Send it for me. */
  | "approve"
  /** Browser mode: the executor won the compare-and-set and is opening the browser. */
  | "start"
  | "fail"
  /** Found `executing` at startup: it may or may not have gone out. */
  | "crash";

const TRANSITIONS: Record<ProposalStatus, Partial<Record<ProposalEvent, ProposalStatus>>> = {
  shown: { done: "done", skip: "skipped", supersede: "superseded", expire: "expired", approve: "approved" },
  approved: { start: "executing", skip: "skipped" },
  executing: { done: "done", fail: "failed", crash: "unknown" },
  done: {},
  failed: {},
  unknown: { done: "done" },
  skipped: {},
  expired: {},
  superseded: {},
};

/** The status after `event`, or null when the move isn't allowed. */
export function nextProposal(status: ProposalStatus, event: ProposalEvent): ProposalStatus | null {
  return TRANSITIONS[status][event] ?? null;
}

/** A card nobody tapped for this long stops working, so a week-old tap can't fire. */
export const CARD_TTL_MS = 48 * 60 * 60_000;
