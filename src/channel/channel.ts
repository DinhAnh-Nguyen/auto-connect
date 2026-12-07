import { enqueueConnect } from "../jobs/enqueue.js";
import type { Job, Store } from "../store/store.js";
import { ackReply, draftReply, followUpReply, parseCandidates, renderReply } from "./replies.js";
import { computeWeeklySummary, renderSummary } from "./summary.js";
import type { Channel, Inbound, Lang, Sender, Tap } from "./types.js";

export interface ChannelOptions {
  store: Store;
  sender: Sender;
  ownerChatId: string;
  dailyCap: number;
  /** Drafts an invitation note for a needs_note job; null when drafting failed. */
  draftNote?: (job: Job) => Promise<string | null>;
  now?: () => Date;
}

/** Requests are free text: Claude pulls out the person in Resolve. Very short messages ("hi") get usage help. */
const MIN_WORDS = 3;
const PROFILE_URL = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9\-_%]+\/?/i;
const FRENCH = /(^|\s)(connecte[rz]?|avec|bonjour|salut|merci|svp|s'il|rencontr\S*|je|nous|elle|étudiant\S*)(?=\s|[,.!?]|$)/i;

/** A message that starts like a new request is never taken as the answer to an open question. */
const NEW_REQUEST = /^\W*(?:(?:hi|hey|hello|bonjour|salut)\b\W*)?(?:(?:could|can|would) you\s+|please\s+)?(?:connect me (?:with|to)|add|find|connecte[rz]?-moi avec|ajoute|trouve)\b/i;

export function detectLang(text: string): Lang {
  return FRENCH.test(text) ? "fr" : "en";
}

const USAGE: Record<Lang, string> = {
  en: "Tell me who to connect with on LinkedIn: their name, and where they work or where you met.",
  fr: "Dites-moi avec qui vous connecter sur LinkedIn : son nom, et où la personne travaille ou où vous vous êtes rencontrés.",
};

export function createChannel(opts: ChannelOptions): Channel {
  const { store, sender, ownerChatId } = opts;
  const now = opts.now ?? (() => new Date());

  const channel: Channel = {
    async handleMessage(msg: Inbound) {
      if (msg.chatId !== ownerChatId) return;
      const query = msg.text.trim();
      const lang = detectLang(query);
      const link = PROFILE_URL.exec(query)?.[0];
      const toHttps = (u: string): string => u.replace(/^http:/, "https:").replace(/\/?$/, "/");

      // The bot asked a follow-up question in the last 30 min: this message answers it.
      const open = store.openQuestion();
      if (open && !NEW_REQUEST.test(query)) {
        if (open.status === "needs_note") {
          store.setNote(open.id, query);
          await sender.send(followUpReply(store.getJob(open.id) ?? open, open.lang, "note"));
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
        await sender.send(draftReply(job, job.lang, "drafting"));
        const text = opts.draftNote ? await opts.draftNote(job) : null;
        if (text) store.setDraft(job.id, text);
        const latest = store.getJob(job.id) ?? job;
        // The owner answered with their own note while the draft was being written: stay quiet.
        if (latest.status !== "needs_note") return;
        await sender.send(draftReply(latest, job.lang, text ? "shown" : "failed"));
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
