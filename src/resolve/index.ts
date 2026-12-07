import { z } from "zod";

const tri = z.enum(["match", "unknown", "mismatch"]);

export const rubricSchema = z.object({
  nameMatch: z.enum(["exact", "partial", "none"]),
  companyMatch: tri,
  titleContextMatch: tri,
  uniqueResult: z.boolean(),
});

export const candidateSchema = z.object({
  name: z.string().min(1),
  title: z.string().optional(),
  company: z.string().optional(),
  linkedinUrl: z.url(),
  rubric: rubricSchema,
});

export const resolveOutputSchema = z.object({
  candidates: z.array(candidateSchema),
});

export type Rubric = z.infer<typeof rubricSchema>;
export type Candidate = z.infer<typeof candidateSchema>;
export type ResolveOutput = z.infer<typeof resolveOutputSchema>;

export type ScoredCandidate = Candidate & { confidence: number };

export type Decision =
  | { status: "connect"; top: ScoredCandidate }
  | { status: "needs_confirmation"; candidates: ScoredCandidate[] }
  | { status: "error"; reason: "no_candidates" };

const WEIGHTS = { name: 0.4, company: 0.25, context: 0.15, unique: 0.2 } as const;
const NAME = { exact: 1, partial: 0.5, none: 0 } as const;
const TRI = { match: 1, unknown: 0.5, mismatch: 0 } as const;

/** Pure confidence in 0..1 from a rubric (ADR-0004). */
export function score(rubric: Rubric): number {
  const total =
    WEIGHTS.name * NAME[rubric.nameMatch] +
    WEIGHTS.company * TRI[rubric.companyMatch] +
    WEIGHTS.context * TRI[rubric.titleContextMatch] +
    WEIGHTS.unique * (rubric.uniqueResult ? 1 : 0);
  return Math.round(total * 1e6) / 1e6;
}

/** Rank candidates by confidence; connect only if the top one reaches the threshold. */
export function decide(candidates: Candidate[], threshold: number): Decision {
  if (candidates.length === 0) return { status: "error", reason: "no_candidates" };
  const ranked = candidates
    .map((c) => ({ ...c, confidence: score(c.rubric) }))
    .sort((a, b) => b.confidence - a.confidence);
  const top = ranked[0];
  if (top && top.confidence >= threshold) return { status: "connect", top };
  return { status: "needs_confirmation", candidates: ranked.slice(0, 3) };
}

/** Parse and validate raw resolve output; throws on malformed JSON or schema violation. */
export function parseResolveOutput(raw: string): ResolveOutput {
  return resolveOutputSchema.parse(JSON.parse(raw));
}
