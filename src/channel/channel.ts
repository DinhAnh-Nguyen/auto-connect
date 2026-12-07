import { enqueueConnect } from "../jobs/enqueue.js";
import type { Job, Store } from "../store/store.js";
import { parseCandidates, renderReply } from "./replies.js";
import { computeWeeklySummary, renderSummary } from "./summary.js";
import type { Channel, Inbound, Lang, Sender, Tap } from "./types.js";

export interface ChannelOptions {
  store: Store;
  sender: Sender;
  ownerChatId: string;
  dailyCap: number;
  now?: () => Date;
}

/** Requests are free text: Claude pulls out the person in Resolve. Very short messages ("hi") get usage help. */
const MIN_WORDS = 3;
const PROFILE_URL = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9\-_%]+\/?/i;
const FRENCH = /(^|\s)(connecte[rz]?|avec|bonjour|salut|merci|svp|s'il|rencontr\S*|je|nous|elle|étudiant\S*)(?=\s|[,.!?]|$)/i;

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
      const url = PROFILE_URL.exec(query)?.[0];
      if (url && res.job.status === "queued" && res.job.linkedinUrl === null) {
        store.setStatus(res.job.id, "needs_confirmation");
        store.confirm(res.job.id, url.replace(/^http:/, "https:").replace(/\/?$/, "/"));
      }
      await sender.send(renderReply(res.job, lang));
    },

    async handleTap(tap: Tap) {
      if (tap.chatId !== ownerChatId) return;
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
