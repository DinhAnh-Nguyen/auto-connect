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
    async extractMemory({ message }) {
      await pause();
      const event = /\bat (?:the )?([A-Z][\w ]{2,40}?)(?:[,.]|$)/.exec(message)?.[1];
      return { ok: true, value: JSON.stringify({ event: event ? { name: event } : null, talkedAbout: [], promises: [] }) };
    },
    async draftFollowUp({ name, lang }) {
      await pause();
      const first = name.split(" ")[0] ?? name;
      return {
        ok: true,
        value: lang === "fr" ? `Salut ${first}, ravi de t'avoir rencontré ! On reste en contact ?` : `Hi ${first}, great meeting you! Let's keep in touch.`,
      };
    },
    async act() {
      await pause();
      return { ok: true, value: "connected" };
    },
  };
}
