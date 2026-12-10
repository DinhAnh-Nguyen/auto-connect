import { guessName } from "../channel/names.js";
import type { Runner } from "./types.js";

/**
 * DEMO_MODE runner for recording a demo: never starts Claude or a browser and never touches LinkedIn.
 * It returns one made-up, confident candidate per request, using an example.com profile URL so no real
 * person is shown, and pauses a few seconds per step so the chat looks realistic.
 */
export function createDemoRunner(stepMs = 4000): Runner {
  const pause = (): Promise<void> => new Promise((r) => setTimeout(r, stepMs));
  return {
    async resolve({ query }) {
      await pause();
      const name = guessName(query.split("\n")[0] ?? query) ?? "Jane Doe";
      const slug = name.toLowerCase().normalize("NFD").replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
      return {
        ok: true,
        value: JSON.stringify({
          candidates: [
            {
              name,
              title: "Software Developer",
              linkedinUrl: `https://example.com/in/${slug || "jane-doe"}`,
              rubric: { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true },
            },
          ],
        }),
      };
    },
    async searchLinkedIn() {
      await pause();
      return { ok: true, value: { kind: "results", json: JSON.stringify({ candidates: [] }) } };
    },
    async draftNote({ name, instruction }) {
      await pause();
      const said = instruction ? /\bsay\s+(.+)$/i.exec(instruction)?.[1] : undefined;
      if (said) return { ok: true, value: said.trim() };
      const first = name.split(" ")[0] ?? name;
      return { ok: true, value: `Hi ${first}, great meeting you at the hackathon! Would love to stay in touch.` };
    },
    async act() {
      await pause();
      return { ok: true, value: "connected" };
    },
    async readProfile({ linkedinUrl }) {
      await pause();
      // Demo: names starting with a-m are already connections, so both flows can be shown.
      const slug = /\/in\/([^/]+)/.exec(linkedinUrl)?.[1] ?? "";
      const relation = /^[a-m]/.test(slug) ? "connected" : "none";
      return { ok: true, value: { kind: "profile", relation, summary: "Software Developer at Example Corp (2 years)\nBefore: intern at Demo Labs\nToronto, Canada\nTalks about TypeScript and hackathons" } };
    },
    async draftMessage({ name, instruction }) {
      await pause();
      const said = instruction ? /\bsay\s+(.+)$/i.exec(instruction)?.[1] : undefined;
      if (said) return { ok: true, value: said.trim() };
      const first = name.split(" ")[0] ?? name;
      return { ok: true, value: `Hi ${first}, it was great catching up! Here's the repo I mentioned. Let me know what you think.` };
    },
    async sendMessage() {
      await pause();
      return { ok: true, value: "sent" };
    },
  };
}
