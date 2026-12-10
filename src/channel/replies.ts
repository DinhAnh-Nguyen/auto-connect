import type { NoticeKind } from "../runner/types.js";
import type { Job } from "../store/store.js";
import { guessName } from "./names.js";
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

/** Minutes until the answer: about 90 s per job, including the ones ahead in the queue. */
const etaMinutes = (ahead: number): number => Math.ceil((ahead + 1) * 1.5);

const T = {
  en: {
    ack: (name: string | null, ahead: number) =>
      `On it! Looking for ${name ?? "them"} now. ` +
      (ahead === 0
        ? "I'll be back in about a minute."
        : `${String(ahead)} request${ahead === 1 ? "" : "s"} ahead of yours, so give me about ${String(etaMinutes(ahead))} min.`),
    ackLink: "Got the profile link! Checking it now, about a minute.",
    ackDetails: (name: string | null) => `Thanks! Searching for ${name ?? "them"} again with that. About a minute.`,
    ackNote: (withNote: boolean) =>
      withNote ? "Got it! Sending the invite with your note now." : "Sending the invite without a note now.",
    askNote: (who: string, u: string) =>
      `Found ${who}: ${u}\nWant to add a note to the invite? Reply with the note, or tap below.`,
    noNote: "Send without note",
    draftIt: "Draft one for me",
    drafting: "Drafting a note...",
    draftShown: (d: string) => `Here's a draft (${String(d.length)}/200):\n\n${d}\n\nTap Send this, or reply with your own note.`,
    useDraft: "Send this",
    draftAgain: "Draft again",
    confirmTyped: (d: string) => `I'll send this note (${String(d.length)}/200):\n\n${d}\n\nTap Send this, or reply to change it.`,
    tooLong: (n: number) => `That note is ${String(n)} characters; LinkedIn allows 200. Reply with a shorter one, or tap Draft again.`,
    draftFailed: "I couldn't draft a note right now. Reply with your own, or tap Send without note.",
    connectedTo: (who: string, u: string) => `Done! Invitation sent to ${who}: ${u}`,
    handoff: (who: string, u: string) => `Ready for you: send ${who} an invite yourself at ${u}`,
    queued: (id: number) => `Queued (#${String(id)}).`,
    connected: (u: string) => `Connected: ${u}`,
    already: (u: string) => `Already connected: ${u}`,
    pending: (u: string) => `Invitation sent, waiting for them to accept: ${u}`,
    confirm: (q: string) => `Not sure who you mean by "${q}". Which one?`,
    noCandidates: (name: string | null) =>
      `I couldn't find ${name ?? "them"} yet. Which company or school are they at, or where did you meet? Just reply here and I'll search again. A LinkedIn profile link works too.`,
    checkpoint:
      "URGENT: LinkedIn showed a checkpoint or captcha. The queue is paused. On the laptop, run `npm run setup` (it opens LinkedIn in the bot's own window), solve the check there, then send /resume.",
    cap: "Daily cap reached. Send the request again tomorrow.",
    capCard: (n: number) => `I've sent today's ${String(n)} automatic invites, so this one is yours to send:`,
    paused: "The queue is paused, so this request is waiting.",
    error: (id: number) => `Something went wrong with request #${String(id)}.`,
  },
  fr: {
    ack: (name: string | null, ahead: number) =>
      `C'est parti ! Je cherche ${name ?? "cette personne"}. ` +
      (ahead === 0
        ? "Je reviens dans environ une minute."
        : `${String(ahead)} demande${ahead === 1 ? "" : "s"} avant la vôtre, comptez environ ${String(etaMinutes(ahead))} min.`),
    ackLink: "Lien reçu ! Je vérifie le profil, environ une minute.",
    ackDetails: (name: string | null) => `Merci ! Je cherche ${name ?? "cette personne"} à nouveau. Environ une minute.`,
    ackNote: (withNote: boolean) =>
      withNote ? "Compris ! J'envoie l'invitation avec votre note." : "J'envoie l'invitation sans note.",
    askNote: (who: string, u: string) =>
      `Trouvé : ${who} : ${u}\nVoulez-vous ajouter une note à l'invitation ? Répondez avec la note, ou touchez le bouton.`,
    noNote: "Envoyer sans note",
    draftIt: "Rédige-la pour moi",
    drafting: "Je rédige une note...",
    draftShown: (d: string) => `Voici un brouillon (${String(d.length)}/200) :\n\n${d}\n\nTouchez Envoyer celle-ci, ou répondez avec votre propre note.`,
    useDraft: "Envoyer celle-ci",
    draftAgain: "Rédiger à nouveau",
    confirmTyped: (d: string) => `J'enverrai cette note (${String(d.length)}/200) :\n\n${d}\n\nTouchez Envoyer celle-ci, ou répondez pour la modifier.`,
    tooLong: (n: number) => `Cette note fait ${String(n)} caractères ; LinkedIn en autorise 200. Répondez avec une note plus courte, ou touchez Rédiger à nouveau.`,
    draftFailed: "Je n'ai pas pu rédiger de note pour l'instant. Répondez avec la vôtre, ou touchez Envoyer sans note.",
    connectedTo: (who: string, u: string) => `C'est fait ! Invitation envoyée à ${who} : ${u}`,
    handoff: (who: string, u: string) => `Prêt pour vous : envoyez vous-même une invitation à ${who} sur ${u}`,
    queued: (id: number) => `En file d'attente (#${String(id)}).`,
    connected: (u: string) => `Connecté : ${u}`,
    already: (u: string) => `Déjà connecté : ${u}`,
    pending: (u: string) => `Invitation envoyée, en attente de son acceptation : ${u}`,
    confirm: (q: string) => `Je ne suis pas sûr de qui vous parlez avec « ${q} ». Lequel ?`,
    noCandidates: (name: string | null) =>
      `Je n'ai pas encore trouvé ${name ?? "cette personne"}. Dans quelle entreprise ou école est-elle, ou où vous êtes-vous rencontrés ? Répondez ici et je cherche à nouveau. Un lien de profil LinkedIn marche aussi.`,
    checkpoint:
      "URGENT : LinkedIn a demandé une vérification ou un captcha. La file est en pause. Sur l'ordinateur, lancez `npm run setup` (cela ouvre LinkedIn dans la fenêtre du bot), résolvez la vérification là, puis envoyez /resume.",
    cap: "Limite quotidienne atteinte. Renvoyez la demande demain.",
    capCard: (n: number) => `J'ai envoyé les ${String(n)} invitations automatiques du jour, celle-ci est à envoyer vous-même :`,
    paused: "La file est en pause, la demande est donc en attente.",
    error: (id: number) => `Un problème est survenu avec la demande n°${String(id)}.`,
  },
} as const;

/** The first line of the request, without the "More details" a follow-up adds. */
/** Said before an auto-mode invite's card when today's bot cap is used up. */
export function capCardText(lang: Lang, cap: number): string {
  return T[lang].capCard(cap);
}

const firstAsk = (job: Job): string => job.query.split("\n")[0] ?? job.query;

/** Who the job is about: the chosen candidate's name and headline, else a guess from the request. */
function who(job: Job): string {
  const c = job.candidates?.find((x) => x.linkedinUrl === job.linkedinUrl);
  if (c) return c.title ? `${c.name} (${c.title})` : c.name;
  return guessName(firstAsk(job)) ?? "them";
}

/** The instant reply to a new request: who we are looking for and when to expect an answer. */
export function ackReply(job: Job, lang: Lang, ahead: number, viaLink: boolean): Reply {
  const t = T[lang];
  const text = viaLink ? t.ackLink : t.ack(guessName(job.query), ahead);
  return { text, urgent: false, buttons: [] };
}

/** Reply after the owner answered a follow-up question. */
export function followUpReply(job: Job, lang: Lang, kind: "details" | "note"): Reply {
  const t = T[lang];
  const text = kind === "details" ? t.ackDetails(guessName(firstAsk(job))) : t.ackNote(Boolean(job.note));
  return { text, urgent: false, buttons: [] };
}

/** Replies for the "Draft one for me" button: in progress, the draft to approve, or a failure. */
export function draftReply(
  job: Job,
  lang: Lang,
  state: "drafting" | "shown" | "typed" | "failed" | "too_long",
  length = 0,
): Reply {
  const t = T[lang];
  if (state === "drafting") return { text: t.drafting, urgent: false, buttons: [] };
  const again = { label: t.draftAgain, data: `draft:${String(job.id)}` };
  const none = { label: t.noNote, data: `nonote:${String(job.id)}` };
  if (state === "too_long") return { text: t.tooLong(length), urgent: false, buttons: [again, none] };
  if (state === "failed" || !job.draftNote) return { text: t.draftFailed, urgent: false, buttons: [] };
  return {
    text: state === "typed" ? t.confirmTyped(job.draftNote) : t.draftShown(job.draftNote),
    urgent: false,
    buttons: [
      { label: t.useDraft, data: `usedraft:${String(job.id)}` },
      again,
      { label: t.noNote, data: `nonote:${String(job.id)}` },
    ],
  };
}

/** The chosen candidate's name and title, for drafting a note. */
export function chosenPerson(job: Job): { name: string; title: string | null } {
  const c = job.candidates?.find((x) => x.linkedinUrl === job.linkedinUrl);
  return { name: c?.name ?? guessName(firstAsk(job)) ?? "them", title: c?.title ?? null };
}

export function renderReply(job: Job, lang: Lang): Reply {
  const t = T[lang];
  const url = job.linkedinUrl ?? "";
  const plain = (text: string, urgent = false): Reply => ({ text, urgent, buttons: [] });
  switch (job.status) {
    case "queued":
    case "running":
      return plain(t.queued(job.id));
    case "connected":
      return plain(t.connectedTo(who(job), url));
    case "already_connected":
      return plain(t.already(url));
    case "pending":
      return plain(t.pending(url));
    case "needs_confirmation": {
      const cands = parseCandidates(job);
      if (cands.length === 0) return plain(t.noCandidates(guessName(firstAsk(job))));
      return {
        text: t.confirm(job.query),
        urgent: false,
        buttons: cands.map((c, i) => ({
          label: c.headline ? `${c.name} - ${c.headline}` : c.name,
          data: `confirm:${String(job.id)}:${String(i)}`,
        })),
      };
    }
    case "needs_note":
      return {
        text: t.askNote(who(job), url),
        urgent: false,
        buttons: [
          { label: t.draftIt, data: `draft:${String(job.id)}` },
          { label: t.noNote, data: `nonote:${String(job.id)}` },
        ],
      };
    case "checkpoint":
      return plain(t.checkpoint, true);
    case "cap_reached":
      return plain(t.cap);
    case "paused":
      return plain(t.paused);
    case "handoff":
      // The channel normally sends the job's handoff card instead; this is the fallback text.
      return plain(t.handoff(who(job), url));
    case "error":
    case "done":
      return plain(t.error(job.id));
  }
}

const NOTICES: Record<Lang, Record<NoticeKind, Reply>> = {
  en: {
    claude_logged_out: {
      text: "Claude is logged out, so the queue is paused. To fix it: open a terminal, run `claude`, type /login and sign in, then send /resume here.",
      urgent: true,
      buttons: [],
    },
    usage_limit: {
      text: "Claude's usage limit is reached. I will retry later on my own, so no action is needed.",
      urgent: false,
      buttons: [],
    },
  },
  fr: {
    claude_logged_out: {
      text: "Claude est déconnecté, la file est donc en pause. Pour corriger : ouvrez un terminal, lancez `claude`, tapez /login et connectez-vous, puis envoyez /resume ici.",
      urgent: true,
      buttons: [],
    },
    usage_limit: {
      text: "La limite d'utilisation de Claude est atteinte. Je réessaierai plus tard tout seul, aucune action n'est nécessaire.",
      urgent: false,
      buttons: [],
    },
  },
};

/** The owner message for a pause or hold that has no job status of its own. */
export function renderNotice(kind: NoticeKind, lang: Lang): Reply {
  return NOTICES[lang][kind];
}
