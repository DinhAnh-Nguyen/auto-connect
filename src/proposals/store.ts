/**
 * The proposals table (ADR-0018, A3): one row per external action prepared for the owner.
 * It generalises C14's outbox: every connect, message or post goes through here.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inTransaction } from "../store/db.js";
import type { Lang } from "../store/store.js";
import type { ProposalKind, Purpose } from "../policy/policy.js";
import { CARD_TTL_MS, nextProposal, type ProposalEvent, type ProposalStatus } from "./state.js";

export interface Proposal {
  id: number;
  kind: ProposalKind;
  status: ProposalStatus;
  personId: number | null;
  personName: string | null;
  linkedinUrl: string | null;
  text: string;
  purpose: Purpose;
  payloadHash: string;
  confidence: number | null;
  ownerPicked: boolean;
  lang: Lang;
  turnId: number | null;
  jobId: number | null;
  reminderId: number | null;
  replacesId: number | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface NewProposal {
  kind: ProposalKind;
  text: string;
  purpose: Purpose;
  personId?: number | null;
  personName?: string | null;
  linkedinUrl?: string | null;
  confidence?: number | null;
  ownerPicked?: boolean;
  lang: Lang;
  turnId?: number | null;
  jobId?: number | null;
  reminderId?: number | null;
  /** The proposal this one replaces (an edit). It moves to superseded in the same transaction. */
  replacesId?: number | null;
}

export type Transition = { ok: true; proposal: Proposal } | { ok: false; current: Proposal | undefined };

export interface ProposalStore {
  create(input: NewProposal): Proposal;
  get(id: number): Proposal | undefined;
  /**
   * Compare-and-set: applies `event` only if the row is still in the status we read. Two taps racing on one
   * card can't both win, the same idea as optimistic locking. `expectHash` refuses if the text changed.
   */
  apply(id: number, event: ProposalEvent, opts?: { expectHash?: string; day?: string }): Transition;
  /** Shown cards older than the TTL are expired the moment anyone looks at them. */
  isExpired(p: Proposal): boolean;
  forTurn(turnId: number): Proposal[];
  /** Cards still waiting on the owner, newest last, at most `limit`. */
  openCards(limit: number): Proposal[];
  /** The newest proposal a connect job created (handoff mode), if any. */
  latestForJob(jobId: number): Proposal | undefined;
  /** Done proposals of a kind on a local day (YYYY-MM-DD). */
  doneOn(kind: ProposalKind, day: string): number;
  /** When the last message to this person was marked done, if ever. */
  lastMessageAt(personId: number): string | null;
}

interface Row {
  id: number;
  kind: ProposalKind;
  status: ProposalStatus;
  person_id: number | null;
  person_name: string | null;
  linkedin_url: string | null;
  text: string;
  purpose: Purpose;
  payload_hash: string;
  confidence: number | null;
  owner_picked: number;
  lang: Lang;
  turn_id: number | null;
  job_id: number | null;
  reminder_id: number | null;
  replaces_id: number | null;
  created_at: string;
  decided_at: string | null;
}

const toProposal = (r: Row): Proposal => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  personId: r.person_id,
  personName: r.person_name,
  linkedinUrl: r.linkedin_url,
  text: r.text,
  purpose: r.purpose,
  payloadHash: r.payload_hash,
  confidence: r.confidence,
  ownerPicked: r.owner_picked === 1,
  lang: r.lang,
  turnId: r.turn_id,
  jobId: r.job_id,
  reminderId: r.reminder_id,
  replacesId: r.replaces_id,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
});

/** What you see is what is sent: the hash of exactly what the card shows. */
export function payloadHash(p: Pick<NewProposal, "kind" | "linkedinUrl" | "text">): string {
  return createHash("sha256").update(JSON.stringify([p.kind, p.linkedinUrl ?? null, p.text])).digest("hex");
}

export function openProposals(db: DatabaseSync, now: () => Date = () => new Date()): ProposalStore {
  const get = (id: number): Proposal | undefined => {
    const r = db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Row | undefined;
    return r && toProposal(r);
  };

  const cas = (id: number, from: ProposalStatus, to: ProposalStatus, day: string | null, hash: string | null): boolean => {
    const res = db
      .prepare(
        `UPDATE proposals SET status = ?, decided_at = ?, done_day = CASE WHEN ? = 'done' THEN ? ELSE done_day END
         WHERE id = ? AND status = ? AND (? IS NULL OR payload_hash = ?)`,
      )
      .run(to, now().toISOString(), to, day, id, from, hash, hash);
    return Number(res.changes) === 1;
  };

  const store: ProposalStore = {
    create(input) {
      return inTransaction(db, () => {
        if (input.replacesId != null) {
          const old = get(input.replacesId);
          if (old && nextProposal(old.status, "supersede")) cas(old.id, old.status, "superseded", null, null);
        }
        const res = db
          .prepare(
            `INSERT INTO proposals (kind, status, person_id, person_name, linkedin_url, text, purpose, payload_hash, confidence,
               owner_picked, lang, turn_id, job_id, reminder_id, replaces_id, created_at)
             VALUES (?, 'shown', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.kind,
            input.personId ?? null,
            input.personName ?? null,
            input.linkedinUrl ?? null,
            input.text,
            input.purpose,
            payloadHash(input),
            input.confidence ?? null,
            input.ownerPicked ? 1 : 0,
            input.lang,
            input.turnId ?? null,
            input.jobId ?? null,
            input.reminderId ?? null,
            input.replacesId ?? null,
            now().toISOString(),
          );
        return get(Number(res.lastInsertRowid)) as Proposal;
      });
    },
    get,
    apply(id, event, opts = {}) {
      const current = get(id);
      if (!current) return { ok: false, current };
      const to = nextProposal(current.status, event);
      if (!to) return { ok: false, current };
      if (!cas(id, current.status, to, opts.day ?? null, opts.expectHash ?? null)) return { ok: false, current: get(id) };
      return { ok: true, proposal: get(id) as Proposal };
    },
    isExpired(p) {
      return p.status === "shown" && now().getTime() - Date.parse(p.createdAt) > CARD_TTL_MS;
    },
    forTurn(turnId) {
      return (db.prepare("SELECT * FROM proposals WHERE turn_id = ? ORDER BY id").all(turnId) as unknown as Row[]).map(toProposal);
    },
    openCards(limit) {
      const since = new Date(now().getTime() - CARD_TTL_MS).toISOString();
      const rows = db.prepare("SELECT * FROM proposals WHERE status = 'shown' AND created_at >= ? ORDER BY id DESC LIMIT ?").all(since, limit) as unknown as Row[];
      return rows.map(toProposal).reverse();
    },
    latestForJob(jobId) {
      const r = db.prepare("SELECT * FROM proposals WHERE job_id = ? ORDER BY id DESC LIMIT 1").get(jobId) as Row | undefined;
      return r && toProposal(r);
    },
    doneOn(kind, day) {
      return (db.prepare("SELECT COUNT(*) AS n FROM proposals WHERE kind = ? AND status = 'done' AND done_day = ?").get(kind, day) as { n: number }).n;
    },
    lastMessageAt(personId) {
      const r = db
        .prepare("SELECT MAX(decided_at) AS at FROM proposals WHERE person_id = ? AND kind = 'message' AND status = 'done'")
        .get(personId) as { at: string | null };
      return r.at;
    },
  };
  return store;
}
