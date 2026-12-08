import type { Runner } from "./types.js";

/** For test fakes that only exercise the connect path: the CRM steps fail loudly if anything calls them. */
export const crmRunnerStub: Pick<Runner, "extractMemory" | "draftFollowUp"> = {
  extractMemory: () => Promise.reject(new Error("extractMemory not expected in this test")),
  draftFollowUp: () => Promise.reject(new Error("draftFollowUp not expected in this test")),
};
