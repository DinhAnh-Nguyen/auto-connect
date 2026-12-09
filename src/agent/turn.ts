/**
 * The agent turn (ADR-0018, A6): one bounded `claude -p` run that answers one owner message using tools.
 *
 * A turn is a background job (kind "agent") on the existing queue, so a long turn never blocks Telegram
 * polling. It builds the context, grants a single-turn token for the allowed tools, runs Claude, validates
 * the final JSON, then replies and shows the cards the turn proposed. Malformed output changes nothing.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Lang, Reply, Sender } from "../channel/types.js";
import { localDate } from "../crm/time.js";
import type { ProposalService } from "../proposals/service.js";
import type { ProposalStore } from "../proposals/store.js";
import { REPO_DIR } from "../runner/claude.js";
import type { RunnerResult } from "../runner/types.js";
import type { PeopleStore } from "../store/people.js";
import type { Job, Store } from "../store/store.js";
import { createBridge, type Bridge } from "../tools/bridge.js";
import { registryHost, type Registry, type ToolContext } from "../tools/registry.js";
import type { TaskHandler } from "../worker/worker.js";
import { writeMcpConfig, type AgentInvocation } from "./claude-agent.js";
import { buildContext, clip, hydratePeople, RECENT_TURNS } from "./context.js";
import type { ConversationStore } from "./conversations.js";

export interface AgentDeps {
  store: Store;
  people: PeopleStore;
  proposals: ProposalStore;
  proposalService: Pick<ProposalService, "cards">;
  conversations: ConversationStore;
  registry: Registry;
  sender: Sender;
  timeZone: string;
  /** Runs claude -p for one turn (the real one is invokeClaude; tests script a fake). */
  invoke: (inv: AgentInvocation) => Promise<RunnerResult<string>>;
  /** The prompt template; defaults to prompts/agent.md. */
  template?: string;
  now?: () => Date;
}

export interface Agent {
  /** The `agent` job handler. */
  task: TaskHandler;
  /** Off with /agent off: unclear messages then get today's Look up / Connect buttons. */
  enabled(): boolean;
  /** The agent replied in this chat in the last 30 minutes, so a short follow-up ("shorter", "yes") is for it. */
  followsAgent(chatId: string): boolean;
  /** Records the owner's message as a turn, queues the job and acknowledges. Idempotent per message. */
  start(text: string, lang: Lang, chatId: string, updateKey: string): Promise<void>;
  /** /agent on|off and /ask <text>. False when it isn't an agent command. */
  handleCommand(name: string, args: string, lang: Lang, chatId: string, messageId: string): Promise<boolean>;
  /** An ag:opt:* tap on one of the agent's quick answers. */
  handleTap(data: string, chatId: string): Promise<boolean>;
  bridge: Bridge;
}

export const AgentOutput = z.object({
  reply: z.string().trim().min(1).max(3500),
  summary: z.string().max(3000).default(""),
  ask: z
    .object({ question: z.string().max(300).optional(), options: z.array(z.string().trim().min(1).max(40)).min(1).max(3) })
    .optional(),
});

const OFF_KEY = "agent.off";
const ASK_KEY = "agent.ask";
const FOLLOW_MS = 30 * 60_000;

const T = {
  en: {
    thinking: "On it, thinking… I'll reply in a minute or two.",
    slow: "Claude is slow or busy right now. I'll try again in about 15 minutes.",
    failed: "I couldn't finish that one. Could you try again, maybe with a bit more detail?",
    confused: "I got confused there. Could you rephrase?",
    on: "The assistant is on: send me anything about your LinkedIn networking.",
    off: "The assistant is off. Commands and quick connects still work; /agent on turns it back on.",
    askHow: "What should I help with? For example: /ask who did I meet at Toronto JS?",
  },
  fr: {
    thinking: "Je m'en occupe… je vous réponds d'ici une minute ou deux.",
    slow: "Claude est lent ou occupé pour l'instant. Je réessaie dans environ 15 minutes.",
    failed: "Je n'ai pas pu terminer. Pouvez-vous réessayer, peut-être avec un peu plus de détails ?",
    confused: "Je me suis embrouillé. Pouvez-vous reformuler ?",
    on: "L'assistant est activé : écrivez-moi tout ce qui concerne votre réseau LinkedIn.",
    off: "L'assistant est désactivé. Les commandes et les connexions rapides marchent toujours ; /agent on le réactive.",
    askHow: "Avec quoi puis-je aider ? Par exemple : /ask qui ai-je rencontré à Toronto JS ?",
  },
} as const;

const Payload = z.object({ turnId: z.number().int().positive() });

/** Keeps the outermost JSON object; Claude may wrap it in prose or a code fence. */
function extractJson(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

export function parseAgentOutput(text: string): z.infer<typeof AgentOutput> | null {
  try {
    const parsed = AgentOutput.safeParse(JSON.parse(extractJson(text)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createAgent(deps: AgentDeps): Agent {
  const { store, people, proposals, conversations, registry, sender } = deps;
  const now = deps.now ?? (() => new Date());
  const contexts = new Map<number, ToolContext>();
  const bridge = createBridge(registryHost(registry, (g) => contexts.get(g.turnId) ?? { turnId: g.turnId, lang: "en", now: now(), ownerText: "" }));
  let template = deps.template;
  const say = (text: string, buttons: Reply["buttons"] = []): Promise<void> => sender.send({ text, urgent: false, buttons });

  /** Proposals an earlier, failed attempt of this turn made: they must not survive into a retry. */
  const cancelTurnProposals = (turnId: number): void => {
    for (const p of proposals.forTurn(turnId)) if (p.status === "shown") proposals.apply(p.id, "supersede");
  };

  const enqueueTurn = (turnId: number, lang: Lang, text: string): Job =>
    store.enqueue({ kind: "agent", query: clip(text, 200), lang, payload: JSON.stringify({ turnId }), idempotencyKey: `agent:${String(turnId)}` });

  const task: TaskHandler = async (job) => {
    let payload: unknown;
    try {
      payload = JSON.parse(job.payload ?? "null");
    } catch {
      return { ok: false, failure: "error" };
    }
    const parsed = Payload.safeParse(payload);
    if (!parsed.success) return { ok: false, failure: "error" };
    const turn = conversations.getTurn(parsed.data.turnId);
    const conv = turn && conversations.get(turn.conversationId);
    if (!turn || !conv) return { ok: false, failure: "error" };
    const lang = job.lang;
    const t = T[lang];

    cancelTurnProposals(turn.id);
    const history = conversations.recent(conv.id, RECENT_TURNS, turn.id);
    const ownerText = [turn.text, ...history.filter((h) => h.role === "owner").map((h) => h.text)].join("\n");
    const openCards = proposals
      .openCards(5)
      .map((p) => `#${String(p.id)} ${p.kind}${p.personName ? ` ${p.personName}` : ""}: “${clip(p.text, 120)}”`);
    const context = buildContext({
      today: localDate(now(), deps.timeZone),
      timeZone: deps.timeZone,
      summary: conv.summary,
      turns: history,
      people: hydratePeople(people, turn.text),
      openCards,
      message: turn.text,
    });
    template ??= readFileSync(join(REPO_DIR, "prompts", "agent.md"), "utf8");
    const prompt = template.replace("{{CONTEXT}}", () => context);

    contexts.set(turn.id, { turnId: turn.id, lang, now: now(), ownerText });
    const allowed = registry.namesFor(["read_local", "propose_external"]);
    const token = bridge.grant(turn.id, allowed);
    let res: RunnerResult<string>;
    let cleanup = (): void => undefined;
    try {
      const url = await bridge.start();
      const cfg = writeMcpConfig(url, token);
      cleanup = cfg.cleanup;
      res = await deps.invoke({ prompt, mcpConfigPath: cfg.path, web: true });
    } finally {
      cleanup();
      bridge.revoke(token);
      contexts.delete(turn.id);
    }

    if (!res.ok) {
      cancelTurnProposals(turn.id);
      switch (res.failure) {
        case "timeout":
        case "rate_limit":
          // Say so once; the worker retries at 15 min / 1 h / 4 h.
          if (job.attempts === 0) await say(t.slow);
          return { ok: false, failure: res.failure };
        case "auth_expired":
          return { ok: false, failure: "auth_expired" };
        case "error":
          await say(t.failed);
          return { ok: true };
      }
    }

    const out = parseAgentOutput(res.value);
    if (!out) {
      // Unreadable output is never acted on: the cards it proposed are withdrawn.
      cancelTurnProposals(turn.id);
      conversations.addAgentTurn(conv.id, "(no answer)", job.id);
      await say(t.confused);
      return { ok: true };
    }

    const options = out.ask?.options ?? [];
    if (options.length) store.setMeta(ASK_KEY, JSON.stringify({ turnId: turn.id, options }));
    const text = out.ask?.question && !out.reply.includes(out.ask.question) ? `${out.reply}\n\n${out.ask.question}` : out.reply;
    await say(
      text,
      options.map((o, i) => ({ label: o, data: `ag:opt:${String(turn.id)}:${String(i)}` })),
    );
    for (const p of proposals.forTurn(turn.id)) {
      if (p.status !== "shown") continue;
      for (const card of deps.proposalService.cards(p)) await sender.send(card);
    }
    conversations.addAgentTurn(conv.id, out.reply, job.id);
    if (out.summary.trim()) conversations.setSummary(conv.id, out.summary);
    return { ok: true };
  };

  const agent: Agent = {
    task,
    bridge,
    enabled: () => store.getMeta(OFF_KEY) === undefined,
    followsAgent(chatId) {
      const conv = conversations.forChat(chatId);
      const last = conversations.lastTurn(conv.id);
      return last?.role === "agent" && now().getTime() - Date.parse(last.createdAt) < FOLLOW_MS;
    },
    async start(text, lang, chatId, updateKey) {
      const conv = conversations.forChat(chatId);
      const { turn, created } = conversations.addOwnerTurn(conv.id, text, updateKey);
      if (!created) return;
      enqueueTurn(turn.id, lang, text);
      await say(T[lang].thinking);
    },
    async handleCommand(name, args, lang, chatId, messageId) {
      if (name === "ask" || name === "demande") {
        if (!args) await say(T[lang].askHow);
        else await agent.start(args, lang, chatId, `chat:${chatId}:${messageId}`);
        return true;
      }
      if (name !== "agent") return false;
      const arg = args.toLowerCase();
      if (arg === "off") store.setMeta(OFF_KEY, "1");
      if (arg === "on") store.setMeta(OFF_KEY, undefined);
      await say(agent.enabled() ? T[lang].on : T[lang].off);
      return true;
    },
    async handleTap(data, chatId) {
      const m = /^ag:opt:(\d{1,12}):(\d)$/.exec(data);
      if (!m) return false;
      const raw = store.getMeta(ASK_KEY);
      let ask: { turnId: number; options: string[] } | undefined;
      try {
        ask = raw === undefined ? undefined : (JSON.parse(raw) as { turnId: number; options: string[] });
      } catch {
        ask = undefined;
      }
      // Only the latest question's buttons work: an old answer could steer a conversation that moved on.
      const option = ask?.turnId === Number(m[1]) ? ask.options[Number(m[2])] : undefined;
      if (option === undefined) return true;
      store.setMeta(ASK_KEY, undefined);
      const turn = conversations.getTurn(Number(m[1]));
      const lang: Lang = store.lastJob()?.lang ?? "en";
      await agent.start(option, turn ? lang : "en", chatId, `tap:${m[1] ?? ""}:${m[2] ?? ""}`);
      return true;
    },
  };
  return agent;
}
