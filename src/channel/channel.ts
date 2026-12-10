import type { NoticeKind } from "../runner/types.js";
import { canonicalOrSelf } from "../crm/url.js";
import { z } from "zod";
import { classify } from "../crm/classify.js";
import { enqueueConnect } from "../jobs/enqueue.js";
import type { Job, Store } from "../store/store.js";
import { ackReply, capCardText, draftReply, followUpReply, parseCandidates, renderNotice, renderReply } from "./replies.js";
import { computeWeeklySummary, renderSummary } from "./summary.js";
import type { Channel, Inbound, InboundDocument, Lang, Reply, Sender, Tap } from "./types.js";

export interface ChannelOptions {
  store: Store;
  sender: Sender;
  ownerChatId: string;
  dailyCap: number;
  /** Shown by /status. */
  searchCap: number;
  /** Drafts an invitation note for a needs_note job; null when drafting failed. */
  draftNote?: (job: Job, instruction?: string) => Promise<string | null>;
  /** The follow-up CRM (ADR-0016): recall, notes and their commands. Without it, only connects are possible. */
  crm?: CrmChat;
  /** The handoff card(s) for a job that ended in `handoff` (ADR-0018). Empty when there is none. */
  cardsForJob?: (job: Job) => Reply[];
  /** The conversational agent (ADR-0018): open-ended messages, /agent, /ask, and its quick-answer buttons. */
  agent?: {
    enabled(): boolean;
    followsAgent(chatId: string): boolean;
    start(text: string, lang: Lang, chatId: string, updateKey: string): Promise<void>;
    handleCommand(name: string, args: string, lang: Lang, chatId: string, messageId: string): Promise<boolean>;
    handleTap(data: string, chatId: string): Promise<boolean>;
  };
  /** Handoff cards (ADR-0018): their buttons, and the owner's reply after tapping Edit. */
  proposals?: { handleTap(data: string): Promise<boolean>; takeEdit(text: string, lang: Lang): Promise<boolean> };
  now?: () => Date;
}

/** What the channel hands to the CRM. Each method says whether it took the input. */
export interface CrmChat {
  handleText(intent: "recall" | "note", text: string, lang: Lang): Promise<void>;
  /** A slash command such as /who or /note; false when it isn't a CRM command. */
  handleCommand(name: string, args: string, lang: Lang): Promise<boolean>;
  /** A button tap; false when the data isn't a CRM button. */
  handleTap(data: string): Promise<boolean>;
  /** A file the owner sent (Connections.csv import). */
  handleDocument?(doc: InboundDocument, lang: Lang): Promise<void>;
}

const BUILT_IN = new Set(["resume", "status", "help", "aide"]);

/** A message the router couldn't place, kept until the owner taps Look up or Connect. */
const ASK_KEY = "chat.pending_ask";
const PendingAskSchema = z.object({ text: z.string(), lang: z.enum(["en", "fr"]), chatId: z.string(), messageId: z.string() });
type PendingAsk = z.infer<typeof PendingAskSchema>;

const ASK: Record<Lang, { text: string; lookup: string; connect: string }> = {
  en: { text: "Do you want me to look this up in your notes, or connect on LinkedIn?", lookup: "Look up", connect: "Connect" },
  fr: { text: "Voulez-vous que je cherche dans vos notes, ou que je vous connecte sur LinkedIn ?", lookup: "Chercher", connect: "Connecter" },
};

function askIntentReply(lang: Lang, canLookUp: boolean): Reply {
  const t = ASK[lang];
  return {
    text: t.text,
    urgent: false,
    buttons: [...(canLookUp ? [{ label: t.lookup, data: "ask:lookup" }] : []), { label: t.connect, data: "ask:connect" }],
  };
}

/** Requests are free text: Claude pulls out the person in Resolve. Very short messages ("hi") get usage help. */
const MIN_WORDS = 3;
const PROFILE_URL = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9\-_%]+\/?/i;
const FRENCH = /(^|\s)(connecte[rz]?|avec|bonjour|salut|merci|svp|s'il|rencontr\S*|je|nous|elle|étudiant\S*|qu'est-ce|j'ai|ai-je|rappelle-moi|retiens|dis-moi|parle-moi|quoi|qui|à|pour)(?=\s|[,.!?]|$)/i;

/** A message that starts like a new request is never taken as the answer to an open question. */
const NEW_REQUEST = /^\W*(?:(?:hi|hey|hello|bonjour|salut)\b\W*)?(?:(?:could|can|would) you\s+|please\s+)?(?:connect me (?:with|to)|add|find|connecte[rz]?-moi avec|ajoute|trouve)\b/i;

/**
 * Several people joined in one request ("Jane from Shopify and Raj", "Ana, Kevin et Mei"): the fixed connect
 * flow handles one person, so these go to the agent.
 */
const MULTI_PERSON = /\p{Lu}[\p{L}'’-]*\s*(?:,\s*\p{Lu}[\p{L}'’-]*\s*)*(?:\band\b|&|\bet\b)\s+\p{Lu}/u;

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
  en: "Send me a request and I'll connect you on LinkedIn. Examples:\n- Connect me with Jane Doe, a SAIT student I met at a hackathon\n- Add https://www.linkedin.com/in/jane-doe\n\nI also remember who you met:\n- /who Raj (or ask \"what did I talk about with Raj?\")\n- /note Jane Doe: loves Rust\n- /met Toronto JS, and /event Toronto JS while you're there\n- /followups lists what you promised; /followups off|on\n- Send LinkedIn's Connections.csv as a file to import your network.\n\nOr just talk to me: \"met Jane from Shopify and Raj at Toronto JS\", \"who should I catch up with before the hackathon?\", \"write a post about the hackathon\". I prepare invites, messages and posts as cards; you send them yourself in LinkedIn and tap Done. /ask forces a question to me; /agent off|on.\n\nCommands: /status shows the queue, /resume restarts it after a pause.",
  fr: "Envoyez-moi une demande et je vous connecte sur LinkedIn. Exemples :\n- Connecte-moi avec Jane Doe, étudiante au SAIT rencontrée à un hackathon\n- Ajoute https://www.linkedin.com/in/jane-doe\n\nJe retiens aussi qui vous avez rencontré :\n- /qui Raj (ou demandez « qu'est-ce que j'ai dit à Raj ? »)\n- /note Jane Doe : aime Rust\n- /met Toronto JS, et /event Toronto JS pendant l'événement\n- /suivis liste vos promesses ; /suivis off|on\n- Envoyez le Connections.csv de LinkedIn comme fichier pour importer votre réseau.\n\nOu parlez-moi simplement : « j'ai rencontré Jane de Shopify et Raj à Toronto JS », « qui revoir avant le hackathon ? ». Je prépare invitations, messages et publications sous forme de cartes ; vous les envoyez vous-même sur LinkedIn puis touchez Fait. /ask me pose une question directement ; /agent off|on.\n\nCommandes : /status montre la file, /resume la relance après une pause.",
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

  /** Queues a connect job for a message the router (or the owner's tap) read as a connect request. */
  const startConnect = async (query: string, lang: Lang, chatId: string, messageId: string): Promise<void> => {
    const link = PROFILE_URL.exec(query)?.[0];
    if (query.split(/\s+/).length < MIN_WORDS && !link) {
      await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
      return;
    }
    const res = enqueueConnect(store, { query, lang, idempotencyKey: `chat:${chatId}:${messageId}` });
    if (!res.ok) {
      await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
      return;
    }
    // A pasted profile link needs no search: queue it as already confirmed (dedupe, cap, delay still apply).
    if (link && res.job.status === "queued" && res.job.linkedinUrl === null) {
      store.setStatus(res.job.id, "needs_confirmation");
      store.confirm(res.job.id, canonicalOrSelf(link));
    }
    // A redelivered message returns the existing job: report its real state instead of a fresh ack.
    const job = store.getJob(res.job.id) ?? res.job;
    await sender.send(
      job.status === "queued" ? ackReply(job, lang, store.queuedAhead(job.id), Boolean(link)) : renderReply(job, lang),
    );
  };

  const readAsk = (): PendingAsk | undefined => {
    const raw = store.getMeta(ASK_KEY);
    if (raw === undefined) return undefined;
    const parsed = PendingAskSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  };

  const channel: Channel = {
    async handleMessage(msg: Inbound) {
      if (msg.chatId !== ownerChatId) return;
      if (msg.document) {
        // Files never become jobs. Only the CRM import reads them, and only after a size check.
        if (opts.crm?.handleDocument) await opts.crm.handleDocument(msg.document, store.lastJob()?.lang ?? "en");
        return;
      }
      const query = msg.text.trim();
      const lang = detectLang(query);
      const slash = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(query);
      if (slash) {
        const name = (slash[1] ?? "").toLowerCase();
        const args = (slash[2] ?? "").trim();
        const cmdLang = store.lastJob()?.lang ?? "en";
        if (BUILT_IN.has(name) && args === "") {
          await runCommand(name, cmdLang);
          return;
        }
        if (opts.agent && (await opts.agent.handleCommand(name, args, detectLang(args) === "fr" ? "fr" : cmdLang, msg.chatId, msg.messageId))) return;
        // CRM commands take their language from the text when there is some, else from the last request.
        if (opts.crm && (await opts.crm.handleCommand(name, args, detectLang(args) === "fr" ? "fr" : cmdLang))) return;
        await sender.send({ text: HELP[cmdLang], urgent: false, buttons: [] });
        return;
      }
      // The owner tapped Edit on a card: this message is the new text.
      if (opts.proposals && (await opts.proposals.takeEdit(query, lang))) return;

      const link = PROFILE_URL.exec(query)?.[0];
      const intent = classify(query);

      // The bot asked a follow-up question in the last 30 min: this message answers it.
      const open = store.openQuestion();
      // While a note is pending, an edit instruction ("add that we met...") answers it even if it starts like a request.
      const editsNote = open?.status === "needs_note" && NOTE_INSTRUCTION.test(query);
      // A recall or note never answers a "which company?" question: that answer would spend a LinkedIn search.
      const crmShaped = intent === "recall" || intent === "note";
      if (open && (editsNote || !NEW_REQUEST.test(query)) && (open.status === "needs_note" || !crmShaped)) {
        if (open.status === "needs_note") {
          // A typed note is never sent straight away: it is shown back for a Send this tap (ADR-0014).
          await proposeNote(open, query);
        } else if (link) {
          store.confirm(open.id, canonicalOrSelf(link));
          await sender.send(ackReply(open, open.lang, store.queuedAhead(open.id), true));
        } else {
          store.amendQuery(open.id, query);
          await sender.send(followUpReply(open, open.lang, "details"));
        }
        return;
      }

      // ADR-0018: the agent takes what the fixed flows can't: several people at once, open-ended asks, and
      // short follow-ups to its own last reply. Clear commands keep their instant, free paths.
      const agent = opts.agent?.enabled() ? opts.agent : undefined;
      if (agent) {
        const words = query.split(/\s+/).length;
        const multi = (intent === "connect" || intent === "unknown") && MULTI_PERSON.test(query);
        const open = intent === "unknown" && (words >= MIN_WORDS || agent.followsAgent(msg.chatId));
        if (multi || open) {
          await agent.start(query, lang, msg.chatId, `chat:${msg.chatId}:${msg.messageId}`);
          return;
        }
      }

      if (intent === "connect") {
        await startConnect(query, lang, msg.chatId, msg.messageId);
        return;
      }
      if (opts.crm && (intent === "recall" || intent === "note")) {
        await opts.crm.handleText(intent, query, lang);
        return;
      }
      if (query.split(/\s+/).length < MIN_WORDS) {
        await sender.send({ text: USAGE[lang], urgent: false, buttons: [] });
        return;
      }
      // Unsure: ask, and keep the text so a tap can act on it. Nothing is queued until the owner picks.
      store.setMeta(ASK_KEY, JSON.stringify({ text: query, lang, chatId: msg.chatId, messageId: msg.messageId } satisfies PendingAsk));
      await sender.send(askIntentReply(lang, Boolean(opts.crm)));
    },

    async handleTap(tap: Tap) {
      if (tap.chatId !== ownerChatId) return;
      if (opts.proposals && (await opts.proposals.handleTap(tap.data))) return;
      if (opts.agent && (await opts.agent.handleTap(tap.data, tap.chatId))) return;
      const ask = /^ask:(connect|lookup)$/.exec(tap.data);
      if (ask) {
        const pending = readAsk();
        store.setMeta(ASK_KEY, undefined);
        if (!pending) return;
        if (ask[1] === "connect") await startConnect(pending.text, pending.lang, pending.chatId, pending.messageId);
        else if (opts.crm) await opts.crm.handleText("recall", pending.text, pending.lang);
        return;
      }
      if (opts.crm && (await opts.crm.handleTap(tap.data))) return;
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
      // A handoff job, or an auto-mode invite over the cap, comes with its card.
      const cards = job.status === "handoff" || job.status === "cap_reached" ? (opts.cardsForJob?.(job) ?? []) : [];
      if (cards.length && job.status === "cap_reached") await sender.send({ text: capCardText(job.lang, opts.dailyCap), urgent: false, buttons: [] });
      if (cards.length) for (const card of cards) await sender.send(card);
      else await sender.send(renderReply(job, job.lang));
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
