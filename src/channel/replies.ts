import type { Job } from "../store/store.js";
import type { Lang, Reply } from "./types.js";

export interface Candidate {
  name: string;
  headline?: string;
  url: string;
}

export const MAX_BUTTONS = 3;

export function parseCandidates(job: Job): Candidate[] {
  return (job.candidates ?? []).slice(0, MAX_BUTTONS).map((c) => ({
    name: c.name,
    ...(c.title !== undefined && { headline: c.title }),
    url: c.linkedinUrl,
  }));
}

const T = {
  en: {
    queued: (id: number) => `Queued (#${String(id)}).`,
    connected: (u: string) => `Connected: ${u}`,
    already: (u: string) => `Already connected: ${u}`,
    pending: (u: string) => `Invitation sent, waiting for them to accept: ${u}`,
    confirm: (q: string) => `Not sure who you mean by "${q}". Which one?`,
    noCandidates: (id: number) => `I couldn't find a LinkedIn profile for request #${String(id)}. Send more details (company, school, city) or their LinkedIn profile link.`,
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
    noCandidates: (id: number) => `Je n'ai pas trouvé de profil LinkedIn pour la demande n°${String(id)}. Envoyez plus de détails (entreprise, école, ville) ou le lien de son profil LinkedIn.`,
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
      if (cands.length === 0) return plain(t.noCandidates(job.id));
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
