import type { DatabaseSync } from "node:sqlite";
import { nextState, type ConnectionState, type StateSignal } from "../crm/state.js";
import { fold } from "../crm/text.js";
import { canonicalOrSelf } from "../crm/url.js";
import { inTransaction, openDatabase } from "./db.js";
import type { ScoredCandidate } from "../resolve/index.js";

/** Reply language of the owner who created a job. */
export type Lang = "en" | "fr";

export type JobStatus =
  | "queued"
  | "running"
  | "connected"
  | "already_connected"
  | "pending"
  | "needs_confirmation"
  | "needs_note"
  | "checkpoint"
  | "cap_reached"
  | "paused"
  | "error"
  /** A background job (extract, draft, sync) that finished; connect jobs never use it. */
  | "done"
  /** Handoff mode (ADR-0018): a card is waiting for the owner to send the invite themselves. */
  | "handoff";

/**
 * What a job does. Every kind shares the one serial queue (one Chrome profile, paced Claude calls; ADR-0005),
 * but only `connect` counts against the daily cap, the weekly summary and the queue ETA.
 */
export type JobKind = "connect" | "extract" | "draft" | "sync" | "agent";

export interface Job {
  id: number;
  query: string;
  note: string | null;
  status: JobStatus;
  confidence: number | null;
  linkedinUrl: string | null;
  candidates: ScoredCandidate[] | null;
  createdAt: string;
  startedAt: string | null;
  pushedAt: string | null;
  /** How many times the job has been requeued after a transient failure. */
  attempts: number;
  lang: Lang;
  /** Note drafted by Claude for the owner to approve (needs_note only). */
  draftNote: string | null;
  kind: JobKind;
  /** For background jobs: the connect job they belong to. */
  parentJobId: number | null;
  /** Kind-specific JSON (e.g. the reminder a draft job is for). */
  payload: string | null;
}

export interface EnqueueInput {
  query: string;
  kind?: JobKind;
  parentJobId?: number;
  payload?: string;
  lang?: Lang;
  note?: string;
  idempotencyKey?: string;
}

export interface StatusPatch {
  confidence?: number;
  linkedinUrl?: string;
  candidates?: ScoredCandidate[];
}

export interface MetEntry {
  linkedinUrl: string;
  name: string | null;
  jobId: number;
  status: JobStatus;
  updatedAt: string;
}

export interface OpenStoreOptions {
  /** SQLite file path, or ":memory:". Ignored when `db` is given. */
  path: string;
  /** An already-open, migrated connection to share (see openDatabase). */
  db?: DatabaseSync;
  /** Injected clock, for tests. */
  now?: () => Date;
  /** IANA timezone defining "today" for the daily cap (the TIMEZONE env var). */
  timeZone?: string;
}

export interface Store {
  enqueue(input: EnqueueInput): Job;
  getJob(id: number): Job | undefined;
  /** Connect jobs created at or after the ISO timestamp, oldest first. */
  jobsSince(iso: string): Job[];
  /** Most recently created connect job, if any. */
  lastJob(): Job | undefined;
  /** Oldest queued job, or undefined when empty or paused. */
  nextJob(): Job | undefined;
  /** Sets the status. "running" stamps startedAt; connected/pending count against today's cap. */
  setStatus(id: number, status: JobStatus, patch?: StatusPatch): void;
  /** Puts the job back to queued, hidden from nextJob() until runAfter; increments attempts. */
  requeue(id: number, runAfter: Date): void;
  /** Re-queues a needs_confirmation job with a chosen linkedinUrl; the worker then skips Resolve. */
  confirm(id: number, linkedinUrl: string): void;
  /** Queued or running connect jobs created before this one: how many requests are ahead of it. */
  queuedAhead(id: number): number;
  /** Jobs waiting or running, for /status. */
  queuedCount(): number;
  /**
   * The job waiting on the owner's reply, if its question was sent in the last 30 min: a needs_note job,
   * or a needs_confirmation job with no candidates (the bot asked for more details).
   */
  openQuestion(): Job | undefined;
  /** Adds the owner's extra details to a no-candidates job and queues it for a fresh search. */
  amendQuery(id: number, details: string): void;
  /** Sets the invite note of a needs_note job ("" = send without a note) and queues it to connect. */
  setNote(id: number, note: string): void;
  /** Stores a drafted note on a needs_note job, for the owner to approve with "Send this". */
  setDraft(id: number, draft: string): void;
  /** Stamps the time the result push was sent. */
  markPushed(id: number): void;
  capUsedToday(): number;
  /** LinkedIn people searches run today (ADR-0012 search cap). */
  searchesToday(): number;
  /** Counts one LinkedIn search for this job against today's search cap. */
  recordSearch(id: number): void;
  findMet(linkedinUrl: string): MetEntry | undefined;
  recordMet(entry: Omit<MetEntry, "updatedAt">): void;
  /** Small key/value settings and bookmarks (scheduler runs, current event, toggles). */
  getMeta(key: string): string | undefined;
  /** Sets a meta value; undefined deletes it. */
  setMeta(key: string, value: string | undefined): void;
  isPaused(): boolean;
  pauseReason(): string | undefined;
  pause(reason: string): void;
  resume(): void;
  close(): void;
}

interface JobRow {
  id: number;
  query: string;
  note: string | null;
  status: JobStatus;
  confidence: number | null;
  linkedin_url: string | null;
  candidates: string | null;
  created_at: string;
  started_at: string | null;
  pushed_at: string | null;
  attempts: number;
  lang: Lang;
  draft_note: string | null;
  kind: JobKind;
  parent_job_id: number | null;
  payload: string | null;
}

interface PersonMetRow {
  linkedin_url: string;
  name: string;
  connection_state: ConnectionState;
  last_job_id: number | null;
  last_job_status: JobStatus | null;
  updated_at: string;
}

/**
 * The status dedupe reports for a known person. A bot invite keeps its own wording ("connected" = invite sent);
 * an imported or accepted connection reads as already_connected. Withdrawn means "fine to invite again".
 */
function metStatus(state: ConnectionState, last: JobStatus | null): JobStatus | undefined {
  switch (state) {
    case "connected":
      return last === "connected" ? "connected" : "already_connected";
    case "invited":
    case "stale":
      return last ?? "pending";
    case "none":
    case "withdrawn":
      return undefined;
  }
}


const toJob = (r: JobRow): Job => ({
  id: r.id,
  query: r.query,
  note: r.note,
  status: r.status,
  confidence: r.confidence,
  linkedinUrl: r.linkedin_url,
  candidates: r.candidates === null ? null : (JSON.parse(r.candidates) as ScoredCandidate[]),
  createdAt: r.created_at,
  startedAt: r.started_at,
  pushedAt: r.pushed_at,
  attempts: r.attempts,
  lang: r.lang,
  draftNote: r.draft_note ?? null,
  kind: r.kind,
  parentJobId: r.parent_job_id,
  payload: r.payload,
});

export function openStore(opts: OpenStoreOptions): Store {
  const now = opts.now ?? (() => new Date());
  const dayFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: opts.timeZone ?? "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = (): string => dayFmt.format(now());
  const stamp = (): string => now().toISOString();

  // A shared connection (opts.db) lets the people store use the same file; otherwise open and migrate one.
  const db = opts.db ?? openDatabase(opts.path);

  const getJob = (id: number): Job | undefined => {
    const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
    return row && toJob(row);
  };
  const getMeta = (key: string): string | undefined =>
    (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;

  return {
    enqueue({ query, note, idempotencyKey, lang, kind, parentJobId, payload }) {
      if (idempotencyKey !== undefined) {
        const existing = db.prepare("SELECT * FROM jobs WHERE idempotency_key = ?").get(idempotencyKey) as
          | JobRow
          | undefined;
        if (existing) return toJob(existing);
      }
      const res = db
        .prepare(
          `INSERT INTO jobs (query, note, status, idempotency_key, created_at, lang, kind, parent_job_id, payload)
           VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
        )
        .run(query, note ?? null, idempotencyKey ?? null, stamp(), lang ?? "en", kind ?? "connect", parentJobId ?? null, payload ?? null);
      return getJob(Number(res.lastInsertRowid)) as Job;
    },
    getJob,
    jobsSince(iso) {
      const rows = db.prepare("SELECT * FROM jobs WHERE created_at >= ? AND kind = 'connect' ORDER BY id").all(iso) as unknown as JobRow[];
      return rows.map(toJob);
    },
    lastJob() {
      const row = db.prepare("SELECT * FROM jobs WHERE kind = 'connect' ORDER BY id DESC LIMIT 1").get() as JobRow | undefined;
      return row && toJob(row);
    },
    nextJob() {
      if (getMeta("paused") !== undefined) return undefined;
      const row = db
        .prepare("SELECT * FROM jobs WHERE status = 'queued' AND (run_after IS NULL OR run_after <= ?) ORDER BY id LIMIT 1")
        .get(stamp()) as JobRow | undefined;
      return row && toJob(row);
    },
    requeue(id, runAfter) {
      db.prepare("UPDATE jobs SET status = 'queued', run_after = ?, attempts = attempts + 1 WHERE id = ?").run(
        runAfter.toISOString(),
        id,
      );
    },
    setStatus(id, status, patch = {}) {
      db.prepare(
        `UPDATE jobs SET status = ?,
           confidence = COALESCE(?, confidence),
           linkedin_url = COALESCE(?, linkedin_url),
           candidates = COALESCE(?, candidates),
           started_at = CASE WHEN ? = 'running' AND started_at IS NULL THEN ? ELSE started_at END,
           acted_day = CASE WHEN ? IN ('connected', 'pending') THEN ? ELSE acted_day END
         WHERE id = ?`,
      ).run(
        status,
        patch.confidence ?? null,
        patch.linkedinUrl ?? null,
        patch.candidates ? JSON.stringify(patch.candidates) : null,
        status,
        stamp(),
        status,
        today(),
        id,
      );
    },
    confirm(id, linkedinUrl) {
      db.prepare(
        "UPDATE jobs SET status = 'queued', linkedin_url = ?, run_after = NULL WHERE id = ? AND status = 'needs_confirmation'",
      ).run(linkedinUrl, id);
    },
    queuedCount() {
      const row = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued'").get() as { n: number };
      return row.n;
    },
    queuedAhead(id) {
      const row = db
        .prepare("SELECT COUNT(*) AS n FROM jobs WHERE id < ? AND status IN ('queued', 'running') AND kind = 'connect'")
        .get(id) as { n: number };
      return row.n;
    },
    openQuestion() {
      const since = new Date(now().getTime() - 30 * 60_000).toISOString();
      const rows = db
        .prepare(
          "SELECT * FROM jobs WHERE status IN ('needs_note', 'needs_confirmation') AND kind = 'connect' AND pushed_at >= ? ORDER BY pushed_at DESC",
        )
        .all(since) as unknown as JobRow[];
      return rows.map(toJob).find((j) => j.status === "needs_note" || (j.candidates ?? []).length === 0);
    },
    amendQuery(id, details) {
      db.prepare(
        `UPDATE jobs SET query = query || char(10) || 'More details: ' || ?, status = 'queued', run_after = NULL,
           candidates = NULL, confidence = NULL WHERE id = ? AND status = 'needs_confirmation'`,
      ).run(details, id);
    },
    setNote(id, note) {
      db.prepare("UPDATE jobs SET note = ?, status = 'queued', run_after = NULL WHERE id = ? AND status = 'needs_note'").run(
        note,
        id,
      );
    },
    setDraft(id, draft) {
      db.prepare("UPDATE jobs SET draft_note = ? WHERE id = ? AND status = 'needs_note'").run(draft, id);
    },
    markPushed(id) {
      db.prepare("UPDATE jobs SET pushed_at = ? WHERE id = ?").run(stamp(), id);
    },
    capUsedToday() {
      const row = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE acted_day = ? AND kind = 'connect'").get(today()) as { n: number };
      return row.n;
    },
    searchesToday() {
      const row = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE searched_day = ?").get(today()) as { n: number };
      return row.n;
    },
    recordSearch(id) {
      db.prepare("UPDATE jobs SET searched_day = ? WHERE id = ?").run(today(), id);
    },
    findMet(linkedinUrl) {
      // Dedupe now reads people (ADR-0016), so connections imported from LinkedIn count too.
      const r = db
        .prepare("SELECT linkedin_url, name, connection_state, last_job_id, last_job_status, updated_at FROM people WHERE linkedin_url = ?")
        .get(canonicalOrSelf(linkedinUrl)) as PersonMetRow | undefined;
      if (!r) return undefined;
      const status = metStatus(r.connection_state, r.last_job_status);
      return status && { linkedinUrl: r.linkedin_url, name: r.name || null, jobId: r.last_job_id ?? 0, status, updatedAt: r.updated_at };
    },
    recordMet({ linkedinUrl, name, jobId, status }) {
      const url = canonicalOrSelf(linkedinUrl);
      const signal: StateSignal | undefined =
        status === "connected" || status === "pending" ? "invite_sent" : status === "already_connected" ? "seen_connected" : undefined;
      if (!signal) return;
      inTransaction(db, () => {
        const existing = db.prepare("SELECT id, connection_state, name FROM people WHERE linkedin_url = ?").get(url) as
          | { id: number; connection_state: ConnectionState; name: string }
          | undefined;
        const at = stamp();
        const next = nextState(existing?.connection_state ?? "none", signal).state;
        if (existing) {
          db.prepare(
            `UPDATE people SET connection_state = ?, last_job_id = ?, last_job_status = ?, updated_at = ?,
               name = CASE WHEN ? <> '' THEN ? ELSE name END, name_folded = CASE WHEN ? <> '' THEN ? ELSE name_folded END,
               invited_at = CASE WHEN ? = 'invited' AND invited_at IS NULL THEN ? ELSE invited_at END,
               connected_at = CASE WHEN ? = 'connected' AND connected_at IS NULL THEN ? ELSE connected_at END
             WHERE id = ?`,
          ).run(next, jobId, status, at, name ?? "", name ?? "", name ?? "", fold(name ?? ""), next, at, next, at, existing.id);
        } else {
          db.prepare(
            `INSERT INTO people (linkedin_url, name, name_folded, source, connection_state, last_job_id, last_job_status,
               invited_at, connected_at, created_at, updated_at) VALUES (?, ?, ?, 'bot', ?, ?, ?, ?, ?, ?, ?)`,
          ).run(url, name ?? "", fold(name ?? ""), next, jobId, status, next === "invited" ? at : null, next === "connected" ? at : null, at, at);
        }
      });
    },
    getMeta,
    setMeta(key, value) {
      if (value === undefined) db.prepare("DELETE FROM meta WHERE key = ?").run(key);
      else db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
    },
    isPaused: () => getMeta("paused") !== undefined,
    pauseReason: () => getMeta("paused"),
    pause(reason) {
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('paused', ?)").run(reason);
    },
    resume() {
      db.prepare("DELETE FROM meta WHERE key = 'paused'").run();
    },
    close() {
      db.close();
    },
  };
}
