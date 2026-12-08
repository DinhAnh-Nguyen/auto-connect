import type { NoticeKind } from "../runner/types.js";
import { enqueueConnect } from "../jobs/enqueue.js";
import type { Job, Store } from "../store/store.js";
import { ackReply, draftReply, followUpReply, parseCandidates, renderNotice, renderReply } from "./replies.js";
import { computeWeeklySummary, renderSummary } from "./summary.js";
import type { Channel, Inbound, Lang, Sender, Tap } from "./types.js";

export interface ChannelOptions {
  store: Store;
  sender: Sender;
  ownerChatId: string;
  dailyCap: number;
  /** Shown by /status. */
  searchCap: number;
  /** Drafts an invitation note for a needs_note job; null when drafting failed. */
  draftNote?: (job: Job, instruction?: string) => Promise<string | null>;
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

export function detectLang(text: string): Lang {
  return FRENCH.test(text) ? "fr" : "en";
}

const USAGE: Record<Lang, string> = {
  en: "Tell me who to connect with on LinkedIn: their name, and where they work or where you met.",
  fr: "Dites-moi avec qui vous connecter sur LinkedIn : son nom, et où la personne travaille ou où vous vous êtes rencontrés.",
};

const HELP: Record<Lang, string> = {
  en: "Send me a request and I'll connect you on LinkedIn. Examples:\n- Connect me with Jane Doe, a SAIT student I met at a hackathon\n- Add https://www.linkedin.com/in/jane-doe\n\nCommands: /status shows the queue, /resume restarts it after a pause.",
  fr: "Envoyez-moi une demande et je vous connecte sur LinkedIn. Exemples :\n- Connecte-moi avec Jane Doe, étudiante au SAIT rencontrée à un hackathon\n- Ajoute https://www.linkedin.com/in/jane-doe\n\nCommandes : /status montre la file, /resume la relance après une pause.",
};

const NOT_PAUSED: Record<Lang, string> = { en: "The queue wasn't paused.", fr: "La file n'était pas en pause." };
const RESUMED: Record<Lang, string> = { en: "Resumed. The queue is running again.", fr: "Reprise. La file tourne à nouveau." };
const STATUS: Record<Lang, { paused: (reason: string) => string; running: string; unknown: string; connections: string; searches: string; queued: string }> = {
  en: { paused: (r) => `Paused: ${r}.`, running: "Running.", unknown: "unknown", connections: "Connections today", searches: "Searches today", queued: "Queued" },
  fr: { paused: (r) => `En pause : ${r}.`, running: "En cours.", unknown: "inconnue", connections: "Connexions aujourd'hui", searches: "Recherches aujourd'hui", queued: "En attente" },
};

export function createChannel(opts: ChannelOptions): Channel {
  const { store, sender, ownerChatId } = opts;
  const now = opts.now ?? (() => new Date());

  /** Drafts a note (optionally from an edit instruction) and shows it for approval; stays quiet if the job moved on. */
  const draftAndShow = async (job: Job, instruction?: string): Promise<void> => {
    await sender.send(draftReply(job, job.lang, "drafting"));
    const text = opts.draftNote ? await opts.draftNote(job, instruction) : null;
    if (text) store.setDraft(job.id, text);
    const latest = store.getJob(job.id) ?? job;
    if (latest.status !== "needs_note") return;
    await sender.send(draftReply(latest, job.lang, text ? "shown" : "failed"));
  };

  /** The owner typed a reply to the note question: an edit instruction gets a new draft, anything else is shown back verbatim. */
  const proposeNote = async (job: Job, reply: string): Promise<void> => {
    if (NOTE_INSTRUCTION.test(reply) && opts.draftNote) return draftAndShow(job, reply);
    if (reply.length > NOTE_MAX) {
      await sender.send(draftReply(job, job.lang, "too_long", reply.length));
      return;
    }
    store.setDraft(job.id, reply);
    await sender.send(draftReply(store.getJob(job.id) ?? job, job.lang, "typed"));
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
      `${t.searches}: ${String(store.searchesToday())}/${String(opts.searchCap)}`,
      `${t.queued}: ${String(store.queuedCount())}`,
    ].join("\n");
    return say(`${state}\n${counts}`);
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
      const toHttps = (u: string): string => u.replace(/^http:/, "https:").replace(/\/?$/, "/");

      // The bot asked a follow-up question in the last 30 min: this message answers it.
      const open = store.openQuestion();
      // While a note is pending, an edit instruction ("add that we met...") answers it even if it starts like a request.
      const editsNote = open?.status === "needs_note" && NOTE_INSTRUCTION.test(query);
      if (open && (editsNote || !NEW_REQUEST.test(query))) {
        if (open.status === "needs_note") {
          // A typed note is never sent straight away: it is shown back for a Send this tap (ADR-0014).
          await proposeNote(open, query);
        } else if (link) {
          store.confirm(open.id, toHttps(link));
          await sender.send(ackReply(open, open.lang, store.queuedAhead(open.id), true));
        } else {
          store.amendQuery(open.id, query);
          await sender.send(followUpReply(open, open.lang, "details"));
        }
        return;
      }

      if (query.split(/\s+/).length < MIN_WORDS && !PROFILE_URL.test(query)) {
        await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
        return;
      }
      const res = enqueueConnect(store, { query, lang, idempotencyKey: `chat:${msg.chatId}:${msg.messageId}` });
      if (!res.ok) {
        await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
        return;
      }
      // A pasted profile link needs no search: queue it as already confirmed (dedupe, cap, delay still apply).
      if (link && res.job.status === "queued" && res.job.linkedinUrl === null) {
        store.setStatus(res.job.id, "needs_confirmation");
        store.confirm(res.job.id, toHttps(link));
      }
      // A redelivered message returns the existing job: report its real state instead of a fresh ack.
      const job = store.getJob(res.job.id) ?? res.job;
      await sender.send(
        job.status === "queued" ? ackReply(job, lang, store.queuedAhead(job.id), Boolean(link)) : renderReply(job, lang),
      );
    },

    async handleTap(tap: Tap) {
      if (tap.chatId !== ownerChatId) return;
      const draft = /^(draft|usedraft):(\d+)$/.exec(tap.data);
      if (draft) {
        const job = store.getJob(Number(draft[2]));
        if (job?.status !== "needs_note") return;
        if (draft[1] === "usedraft") {
          if (!job.draftNote) return;
          store.setNote(job.id, job.draftNote);
          await sender.send(followUpReply({ ...job, note: job.draftNote }, job.lang, "note"));
          return;
        }
        await draftAndShow(job);
        return;
      }
      const skip = /^nonote:(\d+)$/.exec(tap.data);
      if (skip) {
        const job = store.getJob(Number(skip[1]));
        if (job?.status !== "needs_note") return;
        store.setNote(job.id, "");
        await sender.send(followUpReply({ ...job, note: "" }, job.lang, "note"));
        return;
      }
      const m = /^confirm:(\d+):(\d+)$/.exec(tap.data);
      if (!m) return;
      const job = store.getJob(Number(m[1]));
      const cand = job && parseCandidates(job)[Number(m[2])];
      if (!job || !cand) return;
      await channel.onConfirm(job.id, cand.url);
      const lang = job.lang;
      await sender.send({
        text: lang === "fr" ? `Confirmé : ${cand.name}. En cours.` : `Confirmed: ${cand.name}. Working on it.`,
        urgent: false,
        buttons: [],
      });
    },

    async report(job: Job) {
      await sender.send(renderReply(job, job.lang));
      store.markPushed(job.id);
    },

    async notice(kind: NoticeKind, job: Job) {
      await sender.send(renderNotice(kind, job.lang));
    },

    async sendWeeklySummary() {
      const summary = computeWeeklySummary(store, { now: now(), dailyCap: opts.dailyCap });
      await sender.send({ text: renderSummary(summary, store.lastJob()?.lang ?? "en"), urgent: false, buttons: [] });
    },

    onConfirm: () => {
      throw new Error("onConfirm is not wired");
    },
  };
  return channel;
}
