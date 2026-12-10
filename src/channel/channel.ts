import type { NoticeKind } from "../runner/types.js";
import { enqueueConnect } from "../jobs/enqueue.js";
import type { Job, Session, Store } from "../store/store.js";
import {
  ackReply,
  draftReply,
  endButton,
  followUpReply,
  messageReply,
  parseCandidates,
  personName,
  renderNotice,
  renderReply,
  sessionReply,
  summaryReply,
} from "./replies.js";
import type { Channel, Inbound, Lang, Reply, Sender, Tap } from "./types.js";

export interface ChannelOptions {
  store: Store;
  sender: Sender;
  ownerChatId: string;
  dailyCap: number;
  /** Shown by /status. */
  searchCap: number;
  messageCap?: number;
  /** Drafts an invitation note for a needs_note job; null when drafting failed. */
  draftNote?: (job: Job, instruction?: string) => Promise<string | null>;
  /** Drafts a follow-up message to the session's person (its connect job); null when drafting failed. */
  draftMessage?: (job: Job, previous: string | null, instruction?: string) => Promise<string | null>;
  now?: () => Date;
}

/** Requests are free text: Claude pulls out the person in Resolve. Very short messages ("hi") get usage help. */
const MIN_WORDS = 3;
const PROFILE_URL = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9\-_%]+\/?/i;
const FRENCH = /(^|\s)(connecte[rz]?|avec|bonjour|salut|merci|svp|s'il|rencontr\S*|je|nous|elle|étudiant\S*)(?=\s|[,.!?]|$)/i;

/** A message that starts like a new request is never taken as the answer to an open question. */
const NEW_REQUEST = /^\W*(?:(?:hi|hey|hello|bonjour|salut)\b\W*)?(?:(?:could|can|would) you\s+|please\s+)?(?:connect me (?:with|to)|add|find|connecte[rz]?-moi avec|ajoute|trouve)\b/i;

/** A reply to the note question that asks for a change rather than giving the note itself. */
const NOTE_INSTRUCTION =
  /^\W*(?:instead|rather|make it|change|rewrite|redo|shorter|longer|more |less |add |remove |mention|don'?t |just say|say |use |plutôt|au lieu|rends|réécris|plus court|dis )/i;

/** LinkedIn's note limit on free accounts. */
const NOTE_MAX = 200;
/** Our follow-up message limit (matches the runner's MESSAGE_MAX). */
const MESSAGE_MAX = 600;
/** A session ends after this long with no activity from either side and no job still running. */
export const SESSION_IDLE_MS = 5 * 60_000;

/** A small stable hash of a message, so a double tap on Send can't queue it twice. */
function textKey(text: string): string {
  let h = 0;
  for (const ch of text) h = (Math.imul(h, 31) + (ch.codePointAt(0) ?? 0)) | 0;
  return (h >>> 0).toString(36);
}

export function detectLang(text: string): Lang {
  return FRENCH.test(text) ? "fr" : "en";
}

const USAGE: Record<Lang, string> = {
  en: "Tell me who to connect with on LinkedIn: their name, and where they work or where you met.",
  fr: "Dites-moi avec qui vous connecter sur LinkedIn : son nom, et où la personne travaille ou où vous vous êtes rencontrés.",
};

const HELP: Record<Lang, string> = {
  en: "Send me someone you met and I'll find them on LinkedIn. If you're not connected, I send an invite (with a note if you want). If you are, I can write a follow-up message or summarize their profile. Examples:\n- Connect me with Jane Doe, a SAIT student I met at a hackathon\n- https://www.linkedin.com/in/jane-doe\n\nEach person is a session: tap End session when you're done, or it ends after 5 minutes of no activity.\nCommands: /status shows today's counts, /resume restarts after a pause.",
  fr: "Envoyez-moi quelqu'un que vous avez rencontré et je le trouve sur LinkedIn. Si vous n'êtes pas connectés, j'envoie une invitation (avec une note si vous voulez). Sinon, je peux rédiger un message de suivi ou résumer son profil. Exemples :\n- Connecte-moi avec Jane Doe, étudiante au SAIT rencontrée à un hackathon\n- https://www.linkedin.com/in/jane-doe\n\nChaque personne est une session : touchez Terminer la session quand c'est fini, sinon elle se termine après 5 minutes sans activité.\nCommandes : /status montre les compteurs du jour, /resume relance après une pause.",
};

const NOT_PAUSED: Record<Lang, string> = { en: "The queue wasn't paused.", fr: "La file n'était pas en pause." };
const RESUMED: Record<Lang, string> = { en: "Resumed. The queue is running again.", fr: "Reprise. La file tourne à nouveau." };
const STATUS: Record<Lang, { paused: (reason: string) => string; running: string; unknown: string; connections: string; messages: string; searches: string; queued: string }> = {
  en: { paused: (r) => `Paused: ${r}.`, running: "Running.", unknown: "unknown", connections: "Invites today", messages: "Messages today", searches: "LinkedIn pages read today", queued: "Queued" },
  fr: { paused: (r) => `En pause : ${r}.`, running: "En cours.", unknown: "inconnue", connections: "Invitations aujourd'hui", messages: "Messages aujourd'hui", searches: "Pages LinkedIn lues aujourd'hui", queued: "En attente" },
};

export function createChannel(opts: ChannelOptions): Channel {
  const { store, sender, ownerChatId } = opts;
  const now = opts.now ?? (() => new Date());

  /** Sends a reply; inside an open session it gets the End session button and restarts the idle timer. */
  const send = async (reply: Reply, session?: Session, lang: Lang = "en"): Promise<void> => {
    if (!session) return sender.send(reply);
    store.touchSession(session.id);
    await sender.send({ ...reply, buttons: [...reply.buttons, endButton(session.id, lang)] });
  };

  /** The open session and its connect job, when the session is still open. */
  const openSession = (id: number): { session: Session; job: Job } | undefined => {
    const session = store.getSession(id);
    const job = session && store.getJob(session.jobId);
    return session?.status === "open" && job ? { session, job } : undefined;
  };

  /** The open session a job belongs to, or undefined for a job outside any session (the HTTP API). */
  const sessionOf = (job: Job): Session | undefined => store.sessionForJob(job);

  /** Drafts a note (optionally from an edit instruction) and shows it for approval; stays quiet if the job moved on. */
  const draftAndShow = async (job: Job, instruction?: string): Promise<void> => {
    await send(draftReply(job, job.lang, "drafting"), sessionOf(job), job.lang);
    const text = opts.draftNote ? await opts.draftNote(job, instruction) : null;
    if (text) store.setDraft(job.id, text);
    const latest = store.getJob(job.id) ?? job;
    if (latest.status !== "needs_note") return;
    await send(draftReply(latest, job.lang, text ? "shown" : "failed"), sessionOf(latest), job.lang);
  };

  /** The owner typed a reply to the note question: an edit instruction gets a new draft, anything else is shown back verbatim. */
  const proposeNote = async (job: Job, reply: string): Promise<void> => {
    if (NOTE_INSTRUCTION.test(reply) && opts.draftNote) return draftAndShow(job, reply);
    if (reply.length > NOTE_MAX) {
      await send(draftReply(job, job.lang, "too_long", reply.length), sessionOf(job), job.lang);
      return;
    }
    store.setDraft(job.id, reply);
    await send(draftReply(store.getJob(job.id) ?? job, job.lang, "typed"), sessionOf(job), job.lang);
  };

  /** Drafts (or redrafts) the follow-up message and shows it with Send. A "" draft means "writing, nothing yet". */
  const draftMessageAndShow = async (session: Session, job: Job, instruction?: string): Promise<void> => {
    const previous = session.messageDraft || null;
    store.setMessageDraft(session.id, previous ?? "");
    await send(messageReply(session.id, job.lang, "drafting"), session, job.lang);
    const text = opts.draftMessage ? await opts.draftMessage(job, previous, instruction) : null;
    const latest = store.getSession(session.id);
    if (latest?.status !== "open") return;
    if (text) store.setMessageDraft(session.id, text);
    await send(messageReply(session.id, job.lang, text ? "shown" : "failed", text ?? ""), latest, job.lang);
  };

  /** The owner typed while a follow-up message is being written: a change request redrafts, anything else is the message. */
  const editMessage = async (session: Session, job: Job, reply: string): Promise<void> => {
    if (NOTE_INSTRUCTION.test(reply) && opts.draftMessage) return draftMessageAndShow(session, job, reply);
    if (reply.length > MESSAGE_MAX) return send(messageReply(session.id, job.lang, "too_long", reply), session, job.lang);
    store.setMessageDraft(session.id, reply);
    await send(messageReply(session.id, job.lang, "typed", reply), session, job.lang);
  };

  /** Owner commands never create jobs and never answer an open question. Replies use the language of the last request. */
  const runCommand = async (command: string, lang: Lang): Promise<void> => {
    const say = (text: string): Promise<void> => sender.send({ text, urgent: false, buttons: [] });
    if (command === "help" || command === "aide") return say(HELP[command === "aide" ? "fr" : lang]);
    if (command === "resume") {
      if (!store.isPaused()) return say(NOT_PAUSED[lang]);
      store.resume();
      return say(RESUMED[lang]);
    }
    const t = STATUS[lang];
    const state = store.isPaused() ? t.paused(store.pauseReason() ?? t.unknown) : t.running;
    const counts = [
      `${t.connections}: ${String(store.capUsedToday())}/${String(opts.dailyCap)}`,
      `${t.messages}: ${String(store.messagesToday())}/${String(opts.messageCap ?? 0)}`,
      `${t.searches}: ${String(store.linkedinReadsToday())}/${String(opts.searchCap)}`,
      `${t.queued}: ${String(store.queuedCount())}`,
    ].join("\n");
    return say(`${state}\n${counts}`);
  };

  const toHttps = (u: string): string => u.replace(/^http:/, "https:").replace(/\/?$/, "/");

  /** Answers the open question of a job (note, or more details for a search). */
  const answer = async (open: Job, query: string, link: string | undefined): Promise<void> => {
    const session = sessionOf(open);
    if (open.status === "needs_note") {
      // A typed note is never sent straight away: it is shown back for a Send this tap (ADR-0014).
      await proposeNote(open, query);
    } else if (link) {
      store.confirm(open.id, toHttps(link));
      await send(ackReply(open, open.lang, store.queuedAhead(open.id), true), session, open.lang);
    } else {
      store.amendQuery(open.id, query);
      await send(followUpReply(open, open.lang, "details"), session, open.lang);
    }
  };

  /** A message while a session is open always belongs to that session's person. */
  const inSession = async (session: Session, job: Job, query: string, link: string | undefined): Promise<void> => {
    store.touchSession(session.id);
    if (session.messageDraft !== null) return editMessage(session, job, query);
    const waiting = job.status === "needs_note" || (job.status === "needs_confirmation" && (job.candidates ?? []).length === 0);
    const editsNote = job.status === "needs_note" && NOTE_INSTRUCTION.test(query);
    if (waiting && (editsNote || !NEW_REQUEST.test(query))) return answer(job, query, link);
    if (NEW_REQUEST.test(query) || link) return send(sessionReply("busy", personName(job), job.lang), session, job.lang);
    // Nothing to answer: show where we are again, with its buttons.
    await send(renderReply(job, job.lang), session, job.lang);
  };

  const channel: Channel = {
    async handleMessage(msg: Inbound) {
      if (msg.chatId !== ownerChatId) return;
      const query = msg.text.trim();
      const lang = detectLang(query);
      const command = /^\/(resume|status|help|aide)(?:@\w+)?\s*$/i.exec(query)?.[1]?.toLowerCase();
      if (command) {
        await runCommand(command, store.lastJob()?.lang ?? "en");
        return;
      }
      const link = PROFILE_URL.exec(query)?.[0];
      const key = `chat:${msg.chatId}:${msg.messageId}`;

      // A redelivered message: report its job's real state, never a second request or answer.
      const seen = store.jobByKey(key);
      if (seen) return send(renderReply(seen, seen.lang), sessionOf(seen), seen.lang);

      const current = store.currentSession();
      const sessionJob = current && store.getJob(current.jobId);
      if (current && sessionJob) return inSession(current, sessionJob, query, link);

      // No session: a question still open from an HTTP API request (no session) can be answered here.
      const open = store.openQuestion();
      const editsNote = open?.status === "needs_note" && NOTE_INSTRUCTION.test(query);
      if (open && open.sessionId === null && (editsNote || !NEW_REQUEST.test(query))) return answer(open, query, link);

      if (query.split(/\s+/).length < MIN_WORDS && !link) {
        await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
        return;
      }
      const res = enqueueConnect(store, { query, lang, idempotencyKey: key });
      if (!res.ok) {
        await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
        return;
      }
      const session = store.openSession(res.job.id);
      // A pasted profile link needs no search: queue it as already confirmed (dedupe, caps, delay still apply).
      if (link && res.job.status === "queued" && res.job.linkedinUrl === null) {
        store.setStatus(res.job.id, "needs_confirmation");
        store.confirm(res.job.id, toHttps(link));
      }
      const job = store.getJob(res.job.id) ?? res.job;
      await send(ackReply(job, lang, store.queuedAhead(job.id), Boolean(link)), session, lang);
    },

    async handleTap(tap: Tap) {
      if (tap.chatId !== ownerChatId) return;
      const [action, a, b] = tap.data.split(":");
      const id = Number(a);
      if (action === "end") {
        const live = openSession(id);
        if (live && store.endSession(id, "button")) await sender.send(sessionReply("ended", personName(live.job), live.job.lang));
        return;
      }
      // Follow-up message, summary and the message buttons belong to an open session; old buttons do nothing.
      if (action === "fu" || action === "sum") {
        const job = store.getJob(id);
        const session = job && sessionOf(job);
        if (!job || !session) return;
        const person = job.kind === "connect" ? job : store.getJob(session.jobId);
        if (!person) return;
        if (action === "fu") return draftMessageAndShow(session, person);
        if (person.result) return send(summaryReply(person, person.lang), session, person.lang);
        store.enqueue({
          query: personName(person),
          kind: "summary",
          sessionId: session.id,
          linkedinUrl: person.linkedinUrl ?? "",
          lang: person.lang,
          idempotencyKey: `sum:${String(session.id)}`,
        });
        return send(summaryReply(person, person.lang, true), session, person.lang);
      }
      if (action === "mdraft" || action === "msend") {
        const live = openSession(id);
        if (!live) return;
        const { session, job } = live;
        if (action === "mdraft") return draftMessageAndShow(session, job);
        const text = session.messageDraft;
        if (!text || !job.linkedinUrl) return;
        // The key holds the exact text: a double tap returns the same job instead of sending twice.
        const msg = store.enqueue({
          query: personName(job),
          note: text,
          kind: "message",
          sessionId: session.id,
          linkedinUrl: job.linkedinUrl,
          lang: job.lang,
          idempotencyKey: `send:${String(session.id)}:${textKey(text)}`,
        });
        // Clearing the draft first means a second tap finds nothing to send.
        store.setMessageDraft(session.id, null);
        if (msg.kind === "message") await send(messageReply(session.id, job.lang, "sending"), session, job.lang);
        return;
      }

      const job = store.getJob(id);
      if (!job) return;
      const session = sessionOf(job);
      // A question from a session that has ended is closed: its job was cancelled.
      if (job.sessionId !== null && !session) return;
      if (session) store.touchSession(session.id);
      if (action === "draft" || action === "usedraft") {
        if (job.status !== "needs_note") return;
        if (action === "usedraft") {
          if (!job.draftNote) return;
          store.setNote(job.id, job.draftNote);
          await send(followUpReply({ ...job, note: job.draftNote }, job.lang, "note"), session, job.lang);
          return;
        }
        await draftAndShow(job);
        return;
      }
      if (action === "nonote") {
        if (job.status !== "needs_note") return;
        store.setNote(job.id, "");
        await send(followUpReply({ ...job, note: "" }, job.lang, "note"), session, job.lang);
        return;
      }
      if (action !== "confirm") return;
      const cand = parseCandidates(job)[Number(b)];
      if (!cand) return;
      await channel.onConfirm(job.id, cand.url);
      const lang = job.lang;
      await send(
        { text: lang === "fr" ? `Confirmé : ${cand.name}. En cours.` : `Confirmed: ${cand.name}. Working on it.`, urgent: false, buttons: [] },
        session,
        lang,
      );
    },

    async report(job: Job) {
      await send(renderReply(job, job.lang), sessionOf(job), job.lang);
      store.markPushed(job.id);
    },

    async notice(kind: NoticeKind, job: Job) {
      await sender.send(renderNotice(kind, job.lang));
    },

    async sweepSessions() {
      const cutoff = new Date(now().getTime() - SESSION_IDLE_MS).toISOString();
      for (const session of store.idleSessions(cutoff)) {
        const job = store.getJob(session.jobId);
        if (!store.endSession(session.id, "idle")) continue;
        await sender.send(sessionReply("idle", job ? personName(job) : "?", job?.lang ?? "en"));
      }
    },

    onConfirm: () => {
      throw new Error("onConfirm is not wired");
    },
  };
  return channel;
}
