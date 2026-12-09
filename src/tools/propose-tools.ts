/**
 * The agent's only way to reach LinkedIn (ADR-0018, A6): propose. These tools never act. Each one runs
 * the policy, records a proposal and returns its id; the owner sees a card after the agent's reply.
 *
 * There is deliberately no send_message or click_connect tool. Claude can't call what doesn't exist.
 */
import { z } from "zod";
import { canonicalUrl } from "../crm/url.js";
import type { ProposalService } from "../proposals/service.js";
import { rubricSchema, score } from "../resolve/index.js";
import { defineTool, ToolError, type Tool } from "./registry.js";

const Purpose = z
  .enum(["personal", "professional_followup", "commercial"])
  .describe("commercial = asks them to buy, hire or try something. Be honest: commercial drafts are refused (CASL).");
const Replaces = z.number().int().positive().optional().describe("Set when revising an earlier proposal (e.g. 'make it shorter'): its id.");

const ready = (id: number, what: string): string =>
  JSON.stringify({ proposalId: id, status: "ready", note: `The owner will see a ${what} card with Copy, Open and Done after your reply. Don't repeat its text in your reply.` });

export function proposeTools(proposals: Pick<ProposalService, "propose">): Tool[] {
  return [
    defineTool({
      name: "propose_connect",
      description:
        "Prepare a LinkedIn invite card for the owner to send themselves. Only for someone you found with web search or " +
        "the CRM, with an honest rubric: our code scores it, and an unsure match is refused so you can ask the owner. " +
        "The note is optional, at most 200 characters, and must only use what the owner said.",
      effect: "propose_external",
      input: z.object({
        name: z.string().trim().min(1).max(100),
        linkedinUrl: z.string().max(300).describe("The https://www.linkedin.com/in/... profile link"),
        title: z.string().max(120).optional(),
        company: z.string().max(120).optional(),
        note: z.string().max(400).default(""),
        rubric: rubricSchema,
        replacesProposalId: Replaces,
      }),
      run(input, ctx) {
        const url = canonicalUrl(input.linkedinUrl);
        if (!url) throw new ToolError("That is not a linkedin.com/in/ profile link.");
        // The owner pasting this exact profile counts as their pick; Claude can't claim it otherwise.
        const slug = url.split("/in/")[1]?.replace(/\/$/, "") ?? "";
        const ownerPicked = slug !== "" && ctx.ownerText.toLowerCase().includes(`/in/${slug}`);
        const res = proposals.propose({
          kind: "connect",
          text: input.note.trim(),
          purpose: "personal",
          linkedinUrl: url,
          personName: input.name,
          confidence: score(input.rubric),
          ownerPicked,
          lang: ctx.lang,
          turnId: ctx.turnId,
          replacesId: input.replacesProposalId ?? null,
          ownerText: ctx.ownerText,
        });
        if (!res.ok) throw new ToolError(`Refused (${res.rule}): ${res.reason}`);
        return ready(res.proposal.id, "invite");
      },
    }),
    defineTool({
      name: "propose_message",
      description:
        "Prepare a LinkedIn message card to someone in the CRM (by personId), for the owner to send themselves. " +
        "Use only facts from the owner's words and notes. At most 1000 characters, no links the owner didn't give.",
      effect: "propose_external",
      input: z.object({
        personId: z.number().int().positive(),
        text: z.string().trim().min(1).max(1200),
        purpose: Purpose,
        replacesProposalId: Replaces,
      }),
      run(input, ctx) {
        const res = proposals.propose({
          kind: "message",
          text: input.text,
          purpose: input.purpose,
          personId: input.personId,
          lang: ctx.lang,
          turnId: ctx.turnId,
          replacesId: input.replacesProposalId ?? null,
          ownerText: ctx.ownerText,
        });
        if (!res.ok) throw new ToolError(`Refused (${res.rule}): ${res.reason}`);
        return ready(res.proposal.id, "message");
      },
    }),
    defineTool({
      name: "propose_post",
      description: "Prepare a LinkedIn post card for the owner to publish themselves. Their voice, their facts only, at most 3000 characters.",
      effect: "propose_external",
      input: z.object({ text: z.string().trim().min(1).max(3200), purpose: Purpose, replacesProposalId: Replaces }),
      run(input, ctx) {
        const res = proposals.propose({
          kind: "post",
          text: input.text,
          purpose: input.purpose,
          lang: ctx.lang,
          turnId: ctx.turnId,
          replacesId: input.replacesProposalId ?? null,
          ownerText: ctx.ownerText,
        });
        if (!res.ok) throw new ToolError(`Refused (${res.rule}): ${res.reason}`);
        return ready(res.proposal.id, "post");
      },
    }),
  ];
}
