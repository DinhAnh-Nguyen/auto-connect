import type { Runner } from "./types.js";

/**
 * Test defaults for the session steps, so older tests only spell out the steps they care about.
 * The profile check says "not connected" with no summary; drafting and sending succeed.
 */
export const runnerStub: Pick<Runner, "readProfile" | "draftMessage" | "sendMessage"> = {
  readProfile: () => Promise.resolve({ ok: true, value: { kind: "profile", relation: "none", summary: "" } }),
  draftMessage: () => Promise.resolve({ ok: true, value: "Great to see you again!" }),
  sendMessage: () => Promise.resolve({ ok: true, value: "sent" }),
};
