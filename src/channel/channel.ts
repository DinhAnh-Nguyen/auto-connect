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

const COMMAND = /^\s*(connect(?:e|er)?(?:-moi)?)\s+(?:with|avec)\s+(.+)$/is;

const USAGE: Record<Lang, string> = {
  en: 'Send: "connect with <name, company, where we met>".',
  fr: 'Envoyez : "connecte avec <nom, entreprise, où on s\'est rencontrés>".',
};

export function createChannel(opts: ChannelOptions): Channel {
  const { store, sender, ownerChatId } = opts;
  const now = opts.now ?? (() => new Date());
  // Language per job, remembered in memory; falls back to English after a restart.
  const langs = new Map<number, Lang>();
  const langOf = (job: Job): Lang => langs.get(job.id) ?? "en";

  const channel: Channel = {
    async handleMessage(msg: Inbound) {
      if (msg.chatId !== ownerChatId) return;
      const m = COMMAND.exec(msg.text);
      const verb = m?.[1];
      const query = m?.[2];
      if (verb === undefined || query === undefined) {
        const lang: Lang = /^\s*(connecte|bonjour|salut)/i.test(msg.text) ? "fr" : "en";
        await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
        return;
      }
      const lang: Lang = verb.toLowerCase().startsWith("connecte") ? "fr" : "en";
      const res = enqueueConnect(store, { query, idempotencyKey: `chat:${msg.chatId}:${msg.messageId}` });
      if (!res.ok) {
        await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
        return;
      }
      langs.set(res.job.id, lang);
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
      const lang = langOf(job);
      await sender.send({
        text: lang === "fr" ? `Confirmé : ${cand.name}. En cours.` : `Confirmed: ${cand.name}. Working on it.`,
        urgent: false,
        buttons: [],
      });
    },

    async report(job: Job) {
      if (job.status === "checkpoint") store.pause("checkpoint");
      await sender.send(renderReply(job, langOf(job)));
      store.markPushed(job.id);
    },

    async sendWeeklySummary() {
      const summary = computeWeeklySummary(store, { now: now(), dailyCap: opts.dailyCap });
      await sender.send({ text: renderSummary(summary, "en"), urgent: false, buttons: [] });
    },

    onConfirm: () => {
      throw new Error("onConfirm is not wired");
    },
  };
  return channel;
}
