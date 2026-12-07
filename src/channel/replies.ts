import { z } from "zod";
import type { Job } from "../store/store.js";
import type { Lang, Reply } from "./types.js";

const CandidateSchema = z.object({ name: z.string(), headline: z.string().optional(), url: z.string() });
export type Candidate = z.infer<typeof CandidateSchema>;

export const MAX_BUTTONS = 3;

export function parseCandidates(job: Job): Candidate[] {
  const out: Candidate[] = [];
  for (const c of job.candidates ?? []) {
    const p = CandidateSchema.safeParse(c);
    if (p.success) out.push(p.data);
  }
  return out.slice(0, MAX_BUTTONS);
}

const T = {
  en: {
    queued: (id: number) => `Queued (#${String(id)}).`,
    connected: (u: string) => `Connected: ${u}`,
    already: (u: string) => `Already connected: ${u}`,
    pending: (u: string) => `Invitation sent, waiting for them to accept: ${u}`,
    confirm: (q: string) => `Not sure who you mean by "${q}". Which one?`,
    noCandidates: (q: string) => `Could not find anyone matching "${q}".`,
    checkpoint:
      "URGENT: LinkedIn showed a checkpoint or captcha. The queue is paused. Solve it in the browser, then resume.",
    cap: "Daily cap reached. This request will wait for tomorrow.",
    paused: "The queue is paused, so this request is waiting.",
    error: (id: number) => `Something went wrong with request #${String(id)}.`,
  },
  fr: {
    queued: (id: number) => `En file d'attente (#${String(id)}).`,
    connected: (u: string) => `Connecté : ${u}`,
    already: (u: string) => `Déjà connecté : ${u}`,
    pending: (u: string) => `Invitation envoyée, en attente de son acceptation : ${u}`,
    confirm: (q: string) => `Je ne suis pas sûr de qui vous parlez avec « ${q} ». Lequel ?`,
    noCandidates: (q: string) => `Impossible de trouver quelqu'un pour « ${q} ».`,
    checkpoint:
      "URGENT : LinkedIn a demandé une vérification ou un captcha. La file est en pause. Résolvez-le dans le navigateur, puis reprenez.",
    cap: "Limite quotidienne atteinte. Cette demande attendra demain.",
    paused: "La file est en pause, la demande est donc en attente.",
    error: (id: number) => `Un problème est survenu avec la demande n°${String(id)}.`,
  },
} as const;

export function renderReply(job: Job, lang: Lang): Reply {
  const t = T[lang];
  const url = job.linkedinUrl ?? "";
  const plain = (text: string, urgent = false): Reply => ({ text, urgent, buttons: [] });
  switch (job.status) {
    case "queued":
    case "running":
      return plain(t.queued(job.id));
    case "connected":
      return plain(t.connected(url));
    case "already_connected":
      return plain(t.already(url));
    case "pending":
      return plain(t.pending(url));
    case "needs_confirmation": {
      const cands = parseCandidates(job);
      if (cands.length === 0) return plain(t.noCandidates(job.query));
      return {
        text: t.confirm(job.query),
        urgent: false,
        buttons: cands.map((c, i) => ({
          label: c.headline ? `${c.name} - ${c.headline}` : c.name,
          data: `confirm:${String(job.id)}:${String(i)}`,
        })),
      };
    }
    case "checkpoint":
      return plain(t.checkpoint, true);
    case "cap_reached":
      return plain(t.cap);
    case "paused":
      return plain(t.paused);
    case "error":
      return plain(t.error(job.id));
  }
}
