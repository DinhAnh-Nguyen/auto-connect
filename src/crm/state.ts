/**
 * Where an invitation stands with one person. A parcel tracker: each signal can only move it along known steps,
 * and a signal that makes no sense for the current state is refused rather than applied.
 */
export type ConnectionState = "none" | "invited" | "connected" | "stale" | "withdrawn";

export type StateSignal =
  /** Act sent an invite (or found one already pending). */
  | "invite_sent"
  /** Proof of a connection: an import row, or Act saw a 1st-degree badge. */
  | "seen_connected"
  /** The daily sync no longer sees the invite on the Sent page, past the watermark (ADR-0016). */
  | "missing_from_sent"
  /** Still pending after the stale limit (21 days). */
  | "aged_out"
  /** The owner withdrew the invite by hand. */
  | "withdrawn";

const TRANSITIONS: Record<ConnectionState, Partial<Record<StateSignal, ConnectionState>>> = {
  none: { invite_sent: "invited", seen_connected: "connected" },
  invited: {
    invite_sent: "invited",
    seen_connected: "connected",
    missing_from_sent: "connected",
    aged_out: "stale",
    withdrawn: "withdrawn",
  },
  stale: {
    invite_sent: "invited",
    seen_connected: "connected",
    missing_from_sent: "connected",
    aged_out: "stale",
    withdrawn: "withdrawn",
  },
  withdrawn: { invite_sent: "invited", seen_connected: "connected" },
  connected: { seen_connected: "connected" },
};

export type Transition = { ok: true; state: ConnectionState } | { ok: false; state: ConnectionState };

/** Pure: the next state for a signal, or ok=false (state unchanged) when the move isn't allowed. */
export function nextState(current: ConnectionState, signal: StateSignal): Transition {
  const next = TRANSITIONS[current][signal];
  return next === undefined ? { ok: false, state: current } : { ok: true, state: next };
}

/** Days an invite may stay pending before it counts as stale. */
export const STALE_AFTER_DAYS = 21;
