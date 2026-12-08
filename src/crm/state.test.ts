import { describe, expect, it } from "vitest";
import { nextState, type ConnectionState, type StateSignal } from "./state.js";

const ALL_STATES: ConnectionState[] = ["none", "invited", "connected", "stale", "withdrawn"];
const ALL_SIGNALS: StateSignal[] = ["invite_sent", "seen_connected", "missing_from_sent", "aged_out", "withdrawn"];

/** The full table: [state, signal, next] for allowed moves. Everything not listed must be refused. */
const ALLOWED: [ConnectionState, StateSignal, ConnectionState][] = [
  ["none", "invite_sent", "invited"],
  ["none", "seen_connected", "connected"],
  ["invited", "invite_sent", "invited"],
  ["invited", "seen_connected", "connected"],
  ["invited", "missing_from_sent", "connected"],
  ["invited", "aged_out", "stale"],
  ["invited", "withdrawn", "withdrawn"],
  ["stale", "invite_sent", "invited"],
  ["stale", "seen_connected", "connected"],
  ["stale", "missing_from_sent", "connected"],
  ["stale", "aged_out", "stale"],
  ["stale", "withdrawn", "withdrawn"],
  ["withdrawn", "invite_sent", "invited"],
  ["withdrawn", "seen_connected", "connected"],
  ["connected", "seen_connected", "connected"],
];

describe("nextState", () => {
  for (const state of ALL_STATES) {
    for (const signal of ALL_SIGNALS) {
      const allowed = ALLOWED.find(([s, g]) => s === state && g === signal);
      it(`${state} + ${signal} -> ${allowed ? allowed[2] : "refused"}`, () => {
        expect(nextState(state, signal)).toEqual(allowed ? { ok: true, state: allowed[2] } : { ok: false, state });
      });
    }
  }

  it("never downgrades a connection", () => {
    for (const signal of ALL_SIGNALS) expect(nextState("connected", signal).state).toBe("connected");
  });
});
