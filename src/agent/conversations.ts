/**
 * The agent's working memory (ADR-0018, A5): one conversation per chat, its turns, and a running summary.
 *
 * This is our memory, not Claude Code's: each turn is stateless for Claude, and the context builder hands
 * it what it needs. Analogy: the doctor reads your chart at each visit; the chart lives at the clinic.
 */
import type { DatabaseSync } from "node:sqlite";

export type Role = "owner" | "agent";

export interface Turn {
  id: number;
  conversationId: number;
  role: Role;
  text: string;
  jobId: number | null;
  createdAt: string;
}

export interface Conversation {
  id: number;
  chatId: string;
  summary: string;
  updatedAt: string;
}

export interface ConversationStore {
  /** The chat's conversation, created on first use. */
  forChat(chatId: string): Conversation;
  get(id: number): Conversation | undefined;
  /**
   * Records the owner's message. `updateKey` (chat + message id) makes it idempotent: a redelivered
   * Telegram update returns the existing turn with `created: false`, so it is never answered twice.
   */
  addOwnerTurn(conversationId: number, text: string, updateKey: string): { turn: Turn; created: boolean };
  addAgentTurn(conversationId: number, text: string, jobId: number | null): Turn;
  getTurn(id: number): Turn | undefined;
  /** The last `limit` turns before (and not including) `beforeId`, oldest first. */
  recent(conversationId: number, limit: number, beforeId?: number): Turn[];
  setSummary(conversationId: number, summary: string): void;
  /** The newest turn of the conversation, if any. */
  lastTurn(conversationId: number): Turn | undefined;
}

interface TurnRow {
  id: number;
  conversation_id: number;
  role: Role;
  text: string;
  job_id: number | null;
  created_at: string;
}
interface ConversationRow {
  id: number;
  chat_id: string;
  summary: string;
  updated_at: string;
}

const toTurn = (r: TurnRow): Turn => ({ id: r.id, conversationId: r.conversation_id, role: r.role, text: r.text, jobId: r.job_id, createdAt: r.created_at });
const toConversation = (r: ConversationRow): Conversation => ({ id: r.id, chatId: r.chat_id, summary: r.summary, updatedAt: r.updated_at });

/** The longest turn text we keep. Longer messages are cut: a chat turn is not a document. */
export const TURN_MAX = 4000;
export const SUMMARY_MAX = 1500;

export function openConversations(db: DatabaseSync, now: () => Date = () => new Date()): ConversationStore {
  const stamp = (): string => now().toISOString();
  const getTurn = (id: number): Turn | undefined => {
    const r = db.prepare("SELECT * FROM turns WHERE id = ?").get(id) as TurnRow | undefined;
    return r && toTurn(r);
  };
  const get = (id: number): Conversation | undefined => {
    const r = db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as ConversationRow | undefined;
    return r && toConversation(r);
  };
  const touch = (id: number): void => {
    db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(stamp(), id);
  };

  return {
    forChat(chatId) {
      db.prepare("INSERT OR IGNORE INTO conversations (chat_id, updated_at) VALUES (?, ?)").run(chatId, stamp());
      return toConversation(db.prepare("SELECT * FROM conversations WHERE chat_id = ?").get(chatId) as unknown as ConversationRow);
    },
    get,
    addOwnerTurn(conversationId, text, updateKey) {
      const existing = db.prepare("SELECT * FROM turns WHERE update_key = ?").get(updateKey) as TurnRow | undefined;
      if (existing) return { turn: toTurn(existing), created: false };
      const res = db
        .prepare("INSERT INTO turns (conversation_id, role, text, update_key, created_at) VALUES (?, 'owner', ?, ?, ?)")
        .run(conversationId, text.slice(0, TURN_MAX), updateKey, stamp());
      touch(conversationId);
      return { turn: getTurn(Number(res.lastInsertRowid)) as Turn, created: true };
    },
    addAgentTurn(conversationId, text, jobId) {
      const res = db
        .prepare("INSERT INTO turns (conversation_id, role, text, job_id, created_at) VALUES (?, 'agent', ?, ?, ?)")
        .run(conversationId, text.slice(0, TURN_MAX), jobId, stamp());
      touch(conversationId);
      return getTurn(Number(res.lastInsertRowid)) as Turn;
    },
    getTurn,
    recent(conversationId, limit, beforeId) {
      const rows = db
        .prepare("SELECT * FROM turns WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?")
        .all(conversationId, beforeId ?? Number.MAX_SAFE_INTEGER, limit) as unknown as TurnRow[];
      return rows.map(toTurn).reverse();
    },
    setSummary(conversationId, summary) {
      db.prepare("UPDATE conversations SET summary = ?, updated_at = ? WHERE id = ?").run(summary.slice(0, SUMMARY_MAX), stamp(), conversationId);
    },
    lastTurn(conversationId) {
      const r = db.prepare("SELECT * FROM turns WHERE conversation_id = ? ORDER BY id DESC LIMIT 1").get(conversationId) as TurnRow | undefined;
      return r && toTurn(r);
    },
  };
}
