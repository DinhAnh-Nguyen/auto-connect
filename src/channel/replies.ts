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
    queued: (id: number) => `Queued (#${String(id)}).`,
    connected: (u: string) => `Connected: ${u}`,
    already: (who: string, u: string) => `You're already connected with ${who}: ${u}\nWhat next?`,
    followUp: "Follow-up message",
    summarize: "Summarize profile",
    endSession: "End session",
    openProfile: "Open profile",
    copyNote: "Copy note",
    copyMessage: "Copy message",
    capInvite: (who: string, u: string, note: string | null) =>
      `I've sent today's automatic invites, so this one is yours to send. Invite ${who}: ${u}` + (note ? `\nNote: ${note}` : ""),
    capMessage: (who: string, text: string) => `I've sent today's automatic messages, so this one is yours to send to ${who}:\n\n${text}`,
    capRead: "I've read today's limit of LinkedIn pages. Try again tomorrow.",
    summary: (who: string, s: string) => `${who}:\n${s}`,
    sent: (who: string) => `Sent your message to ${who}.`,
    notConnected: (who: string) => `LinkedIn shows no Message button for ${who}, so you aren't connected yet. Nothing was sent.`,
    unknown: (who: string) =>
      `I'm not sure the message to ${who} went out: the browser stopped mid-send. Check your LinkedIn messages before sending it again.`,
    cancelled: "Cancelled.",
    msgDrafting: "Drafting a message...",
    msgShown: (d: string) => `Here's a draft (${String(d.length)}/600):\n\n${d}\n\nTap Send, or reply with changes or your own message.`,
    msgTyped: (d: string) => `I'll send this (${String(d.length)}/600):\n\n${d}\n\nTap Send, or reply to change it.`,
    msgTooLong: (n: number) => `That message is ${String(n)} characters; keep it under 600. Reply with a shorter one.`,
    msgFailed: "I couldn't draft a message right now. Reply with your own, or tap Draft again.",
    msgSending: "Sending it now.",
    reading: (who: string) => `Reading ${who}'s profile, about a minute.`,
    send: "Send",
    sessionEnded: (who: string) => `Session with ${who} ended.`,
    sessionIdle: (who: string) => `Session with ${who} ended after 5 minutes of no activity.`,
    sessionBusy: (who: string) => `You're still in a session with ${who}. Tap End session first, then send the new request.`,
    pending: (u: string) => `Invitation sent, waiting for them to accept: ${u}`,
    confirm: (q: string) => `Not sure who you mean by "${q}". Which one?`,
    noCandidates: (name: string | null) =>
      `I couldn't find ${name ?? "them"} yet. Which company or school are they at, or where did you meet? Just reply here and I'll search again. A LinkedIn profile link works too.`,
    checkpoint:
      "URGENT: LinkedIn showed a checkpoint or captcha. The queue is paused. On the laptop, run `npm run setup` (it opens LinkedIn in the bot's own window), solve the check there, then send /resume.",
    cap: "Daily cap reached. Try again tomorrow.",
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
    queued: (id: number) => `En file d'attente (#${String(id)}).`,
    connected: (u: string) => `Connecté : ${u}`,
    already: (who: string, u: string) => `Vous êtes déjà connecté avec ${who} : ${u}\nEt ensuite ?`,
    followUp: "Message de suivi",
    summarize: "Résumer le profil",
    endSession: "Terminer la session",
    openProfile: "Ouvrir le profil",
    copyNote: "Copier la note",
    copyMessage: "Copier le message",
    capInvite: (who: string, u: string, note: string | null) =>
      `J'ai envoyé les invitations automatiques du jour, celle-ci est à envoyer vous-même. Invitez ${who} : ${u}` + (note ? `\nNote : ${note}` : ""),
    capMessage: (who: string, text: string) => `J'ai envoyé les messages automatiques du jour, celui-ci est à envoyer vous-même à ${who} :\n\n${text}`,
    capRead: "J'ai lu le maximum de pages LinkedIn pour aujourd'hui. Réessayez demain.",
    summary: (who: string, s: string) => `${who} :\n${s}`,
    sent: (who: string) => `Message envoyé à ${who}.`,
    notConnected: (who: string) => `LinkedIn n'affiche pas de bouton Message pour ${who} : vous n'êtes pas encore connectés. Rien n'a été envoyé.`,
    unknown: (who: string) =>
      `Je ne suis pas sûr que le message à ${who} soit parti : le navigateur s'est arrêté pendant l'envoi. Vérifiez vos messages LinkedIn avant de le renvoyer.`,
    cancelled: "Annulé.",
    msgDrafting: "Je rédige un message...",
    msgShown: (d: string) => `Voici un brouillon (${String(d.length)}/600) :\n\n${d}\n\nTouchez Envoyer, ou répondez avec vos changements ou votre propre message.`,
    msgTyped: (d: string) => `J'enverrai ceci (${String(d.length)}/600) :\n\n${d}\n\nTouchez Envoyer, ou répondez pour le modifier.`,
    msgTooLong: (n: number) => `Ce message fait ${String(n)} caractères ; restez sous 600. Répondez avec un message plus court.`,
    msgFailed: "Je n'ai pas pu rédiger de message pour l'instant. Répondez avec le vôtre, ou touchez Rédiger à nouveau.",
    msgSending: "Je l'envoie.",
    reading: (who: string) => `Je lis le profil de ${who}, environ une minute.`,
    send: "Envoyer",
    sessionEnded: (who: string) => `Session avec ${who} terminée.`,
    sessionIdle: (who: string) => `Session avec ${who} terminée après 5 minutes sans activité.`,
    sessionBusy: (who: string) => `Vous êtes encore en session avec ${who}. Touchez Terminer la session, puis renvoyez la demande.`,
    pending: (u: string) => `Invitation envoyée, en attente de son acceptation : ${u}`,
    confirm: (q: string) => `Je ne suis pas sûr de qui vous parlez avec « ${q} ». Lequel ?`,
    noCandidates: (name: string | null) =>
      `Je n'ai pas encore trouvé ${name ?? "cette personne"}. Dans quelle entreprise ou école est-elle, ou où vous êtes-vous rencontrés ? Répondez ici et je cherche à nouveau. Un lien de profil LinkedIn marche aussi.`,
    checkpoint:
      "URGENT : LinkedIn a demandé une vérification ou un captcha. La file est en pause. Sur l'ordinateur, lancez `npm run setup` (cela ouvre LinkedIn dans la fenêtre du bot), résolvez la vérification là, puis envoyez /resume.",
    cap: "Limite quotidienne atteinte. Réessayez demain.",
    paused: "La file est en pause, la demande est donc en attente.",
    error: (id: number) => `Un problème est survenu avec la demande n°${String(id)}.`,
  },
} as const;

/** The first line of the request, without the "More details" a follow-up adds. */
const firstAsk = (job: Job): string => job.query.split("\n")[0] ?? job.query;

/** Who the job is about: the chosen candidate's name and headline, else a guess from the request. */
export function who(job: Job): string {
  // Message and summary jobs carry the person's name as their query.
  if (job.kind !== "connect") return job.query;
  const c = job.candidates?.find((x) => x.linkedinUrl === job.linkedinUrl);
  if (c) return c.title ? `${c.name} (${c.title})` : c.name;
  return guessName(firstAsk(job)) ?? "them";
}

/** The person's name only, for session notices and message jobs. */
export function personName(job: Job): string {
  if (job.kind !== "connect") return job.query;
  return chosenPerson(job).name;
}

/** Telegram's copy_text holds at most 256 characters; longer text is in the message itself. */
const COPY_MAX = 256;

/** Link and copy buttons for doing it by hand. The link is only ever a linkedin.com/in/ profile. */
function byHand(url: string, label: string, copyLabel: string, text: string | null): Reply["buttons"] {
  const buttons: Reply["buttons"] = [];
  if (/^https:\/\/(?:www\.)?linkedin\.com\/in\/[^/?#\s]+\/?$/i.test(url)) buttons.push({ label, data: "", url });
  if (text && text.length <= COPY_MAX) buttons.push({ label: copyLabel, data: "", copy: text });
  return buttons;
}

/** The two things to do with someone you're already connected to. */
export function connectedButtons(job: Job, lang: Lang): Reply["buttons"] {
  const t = T[lang];
  return [
    { label: t.followUp, data: `fu:${String(job.id)}` },
    { label: t.summarize, data: `sum:${String(job.id)}` },
  ];
}

/** The End session button, added to every message while a session is open. */
export function endButton(sessionId: number, lang: Lang): Reply["buttons"][number] {
  return { label: T[lang].endSession, data: `end:${String(sessionId)}` };
}

/** The profile summary kept from the connection check, or "reading it now" when a summary job was queued. */
export function summaryReply(job: Job, lang: Lang, reading = false): Reply {
  const t = T[lang];
  if (reading) return { text: t.reading(personName(job)), urgent: false, buttons: [] };
  return { text: t.summary(who(job), job.result ?? ""), urgent: false, buttons: [{ label: t.followUp, data: `fu:${String(job.id)}` }] };
}

/** Session notices: ended by the button, ended by the idle timer, or busy with another person. */
export function sessionReply(kind: "ended" | "idle" | "busy", name: string, lang: Lang): Reply {
  const t = T[lang];
  const text = kind === "ended" ? t.sessionEnded(name) : kind === "idle" ? t.sessionIdle(name) : t.sessionBusy(name);
  return { text, urgent: false, buttons: [] };
}

/** Replies while writing a follow-up message: in progress, the draft to approve, typed text, or a failure. */
export function messageReply(
  sessionId: number,
  lang: Lang,
  state: "drafting" | "shown" | "typed" | "failed" | "too_long" | "sending",
  text = "",
): Reply {
  const t = T[lang];
  const plain = (s: string): Reply => ({ text: s, urgent: false, buttons: [] });
  if (state === "drafting") return plain(t.msgDrafting);
  if (state === "sending") return plain(t.msgSending);
  const again = { label: t.draftAgain, data: `mdraft:${String(sessionId)}` };
  if (state === "too_long") return { text: t.msgTooLong(text.length), urgent: false, buttons: [again] };
  if (state === "failed") return { text: t.msgFailed, urgent: false, buttons: [again] };
  return {
    text: state === "typed" ? t.msgTyped(text) : t.msgShown(text),
    urgent: false,
    buttons: [{ label: t.send, data: `msend:${String(sessionId)}` }, again],
  };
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
      return { text: t.already(who(job), url), urgent: false, buttons: connectedButtons(job, lang) };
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
      if (job.kind === "connect") {
        return { text: t.capInvite(who(job), url, job.note || null), urgent: false, buttons: byHand(url, t.openProfile, t.copyNote, job.note || null) };
      }
      if (job.kind === "message" && job.note) {
        return { text: t.capMessage(who(job), job.note), urgent: false, buttons: byHand(url, t.openProfile, t.copyMessage, job.note) };
      }
      return plain(job.kind === "summary" ? t.capRead : t.cap);
    case "summarized":
      return { text: t.summary(who(job), job.result ?? ""), urgent: false, buttons: [{ label: t.followUp, data: `fu:${String(job.id)}` }] };
    case "sent":
      return plain(t.sent(who(job)));
    case "not_connected":
      return plain(t.notConnected(who(job)));
    case "unknown":
      return plain(t.unknown(who(job)), true);
    case "cancelled":
      return plain(t.cancelled);
    case "paused":
      return plain(t.paused);
    case "error":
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
