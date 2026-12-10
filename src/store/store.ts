import { DatabaseSync } from "node:sqlite";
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
  /** Summary job: the profile summary is in `result`. */
  | "summarized"
  /** Message job: LinkedIn showed the message as sent. */
  | "sent"
  /** Message job: the profile has no Message button for us (not a 1st-degree connection). */
  | "not_connected"
  /** Message job interrupted mid-send (crash or timeout): it may or may not have gone out. Never retried. */
  | "unknown"
  /** The owner ended the session while this job was waiting on them. */
  | "cancelled";

/** What a job does: find and invite someone, send a follow-up message, or read and summarize a profile. */
export type JobKind = "connect" | "message" | "summary";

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
  /** The session this job belongs to, if any. */
  sessionId: number | null;
  /** Connect: the profile summary read while checking the connection. Summary: the summary. */
  result: string | null;
}

/** A chat about one person: starts with a request, ends on End session or after 5 idle minutes. */
export interface Session {
  id: number;
  /** The connect job that found the person. */
  jobId: number;
  status: "open" | "ended";
  lastActivityAt: string;
  /** Follow-up message waiting for the owner's Send tap. */
  messageDraft: string | null;
  endedAt: string | null;
  endReason: "button" | "idle" | null;
}

export interface EnqueueInput {
  query: string;
  kind?: JobKind;
  sessionId?: number;
  /** Message and summary jobs know the profile already. */
  linkedinUrl?: string;
  lang?: Lang;
  note?: string;
  idempotencyKey?: string;
}

export interface StatusPatch {
  confidence?: number;
  linkedinUrl?: string;
  candidates?: ScoredCandidate[];
  result?: string;
}

export interface MetEntry {
  linkedinUrl: string;
  name: string | null;
  jobId: number;
  status: JobStatus;
  updatedAt: string;
}

export interface OpenStoreOptions {
  /** SQLite file path, or ":memory:". */
  path: string;
  /** Injected clock, for tests. */
  now?: () => Date;
  /** IANA timezone defining "today" for the daily cap (the TIMEZONE env var). */
  timeZone?: string;
}

export interface Store {
  enqueue(input: EnqueueInput): Job;
  getJob(id: number): Job | undefined;
  /** The job created for an idempotency key, if any (a redelivered Telegram message). */
  jobByKey(key: string): Job | undefined;
  /** Jobs created at or after the ISO timestamp, oldest first. */
  jobsSince(iso: string): Job[];
  /** Most recently created job, if any. */
  lastJob(): Job | undefined;
  /** Oldest queued job, or undefined when empty or paused. */
  nextJob(): Job | undefined;
  /** Sets the status. "running" stamps startedAt; connected/pending count against today's cap. */
  setStatus(id: number, status: JobStatus, patch?: StatusPatch): void;
  /** Puts the job back to queued, hidden from nextJob() until runAfter; increments attempts. */
  requeue(id: number, runAfter: Date): void;
  /** Re-queues a needs_confirmation job with a chosen linkedinUrl; the worker then skips Resolve. */
  confirm(id: number, linkedinUrl: string): void;
  /** Queued or running jobs created before this one: how many requests are ahead of it. */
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
  /** Invites the bot sent today (connect jobs only). */
  capUsedToday(): number;
  /** Follow-up messages the bot sent today. */
  messagesToday(): number;
  /** LinkedIn people searches run today (ADR-0012 search cap). */
  searchesToday(): number;
  /** Counts one LinkedIn search for this job against today's search cap. */
  recordSearch(id: number): void;
  /** LinkedIn pages read today: people searches plus profile checks. SEARCH_CAP limits this. */
  linkedinReadsToday(): number;
  /** Counts one profile check against today's read cap. */
  recordProfileRead(): void;
  findMet(linkedinUrl: string): MetEntry | undefined;
  recordMet(entry: Omit<MetEntry, "updatedAt">): void;
  isPaused(): boolean;
  pauseReason(): string | undefined;
  pause(reason: string): void;
  resume(): void;
  /**
   * After a crash: a message job left `running` becomes `unknown` (it may have gone out, so it is never
   * retried); any other `running` job is queued again. Returns the message jobs marked unknown.
   */
  recoverRunning(): Job[];
  /** Opens a session for a connect job. Only one session is open at a time: the caller checks first. */
  openSession(jobId: number): Session;
  /** The open session, if any. */
  currentSession(): Session | undefined;
  getSession(id: number): Session | undefined;
  /** The open session a job belongs to (through its session_id, or as the session's connect job). */
  sessionForJob(job: Job): Session | undefined;
  /** Records owner or bot activity, which restarts the idle timer. */
  touchSession(id: number): void;
  setMessageDraft(id: number, draft: string | null): void;
  /** Ends an open session; jobs still waiting on the owner are cancelled. False when it was already ended. */
  endSession(id: number, reason: "button" | "idle"): boolean;
  /** Open sessions idle since before `cutoffIso` with no job queued or running. */
  idleSessions(cutoffIso: string): Session[];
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
  kind: JobKind | null;
  session_id: number | null;
  result: string | null;
}

interface SessionRow {
  id: number;
  job_id: number;
  status: "open" | "ended";
  last_activity_at: string;
  message_draft: string | null;
  ended_at: string | null;
  end_reason: "button" | "idle" | null;
}

const toSession = (r: SessionRow): Session => ({
  id: r.id,
  jobId: r.job_id,
  status: r.status,
  lastActivityAt: r.last_activity_at,
  messageDraft: r.message_draft,
  endedAt: r.ended_at,
  endReason: r.end_reason,
});

interface MetRow {
  linkedin_url: string;
  name: string | null;
  job_id: number;
  status: JobStatus;
  updated_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL,
  confidence REAL,
  linkedin_url TEXT,
  candidates TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  started_at TEXT,
  pushed_at TEXT,
  acted_day TEXT
);
CREATE TABLE IF NOT EXISTS met_log (
  linkedin_url TEXT PRIMARY KEY,
  name TEXT,
  job_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  last_activity_at TEXT NOT NULL,
  message_draft TEXT,
  ended_at TEXT,
  end_reason TEXT
);
`;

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
  kind: r.kind ?? "connect",
  sessionId: r.session_id ?? null,
  result: r.result ?? null,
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

  const db = new DatabaseSync(opts.path);
  db.exec(SCHEMA);
  const cols = db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "run_after")) db.exec("ALTER TABLE jobs ADD COLUMN run_after TEXT");
  if (!cols.some((c) => c.name === "attempts")) db.exec("ALTER TABLE jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
  if (!cols.some((c) => c.name === "lang")) db.exec("ALTER TABLE jobs ADD COLUMN lang TEXT NOT NULL DEFAULT 'en'");
  if (!cols.some((c) => c.name === "searched_day")) db.exec("ALTER TABLE jobs ADD COLUMN searched_day TEXT");
  if (!cols.some((c) => c.name === "draft_note")) db.exec("ALTER TABLE jobs ADD COLUMN draft_note TEXT");
  if (!cols.some((c) => c.name === "kind")) db.exec("ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'connect'");
  if (!cols.some((c) => c.name === "session_id")) db.exec("ALTER TABLE jobs ADD COLUMN session_id INTEGER");
  if (!cols.some((c) => c.name === "result")) db.exec("ALTER TABLE jobs ADD COLUMN result TEXT");

  const getJob = (id: number): Job | undefined => {
    const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
    return row && toJob(row);
  };
  const getSession = (id: number): Session | undefined => {
    const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
    return row && toSession(row);
  };
  const getMeta = (key: string): string | undefined =>
    (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;

  return {
    enqueue({ query, note, idempotencyKey, lang, kind, sessionId, linkedinUrl }) {
      if (idempotencyKey !== undefined) {
        const existing = db.prepare("SELECT * FROM jobs WHERE idempotency_key = ?").get(idempotencyKey) as
          | JobRow
          | undefined;
        if (existing) return toJob(existing);
      }
      const res = db
        .prepare(
          `INSERT INTO jobs (query, note, status, idempotency_key, created_at, lang, kind, session_id, linkedin_url)
           VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
        )
        .run(query, note ?? null, idempotencyKey ?? null, stamp(), lang ?? "en", kind ?? "connect", sessionId ?? null, linkedinUrl ?? null);
      return getJob(Number(res.lastInsertRowid)) as Job;
    },
    getJob,
    jobByKey(key) {
      const row = db.prepare("SELECT * FROM jobs WHERE idempotency_key = ?").get(key) as JobRow | undefined;
      return row && toJob(row);
    },
    jobsSince(iso) {
      const rows = db.prepare("SELECT * FROM jobs WHERE created_at >= ? ORDER BY id").all(iso) as unknown as JobRow[];
      return rows.map(toJob);
    },
    lastJob() {
      const row = db.prepare("SELECT * FROM jobs ORDER BY id DESC LIMIT 1").get() as JobRow | undefined;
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
           result = COALESCE(?, result),
           started_at = CASE WHEN ? = 'running' AND started_at IS NULL THEN ? ELSE started_at END,
           acted_day = CASE WHEN ? IN ('connected', 'pending', 'sent') THEN ? ELSE acted_day END
         WHERE id = ?`,
      ).run(
        status,
        patch.confidence ?? null,
        patch.linkedinUrl ?? null,
        patch.candidates ? JSON.stringify(patch.candidates) : null,
        patch.result ?? null,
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
        .prepare("SELECT COUNT(*) AS n FROM jobs WHERE id < ? AND status IN ('queued', 'running')")
        .get(id) as { n: number };
      return row.n;
    },
    openQuestion() {
      const since = new Date(now().getTime() - 30 * 60_000).toISOString();
      const rows = db
        .prepare(
          "SELECT * FROM jobs WHERE status IN ('needs_note', 'needs_confirmation') AND pushed_at >= ? ORDER BY pushed_at DESC",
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
    messagesToday() {
      const row = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE acted_day = ? AND kind = 'message'").get(today()) as { n: number };
      return row.n;
    },
    searchesToday() {
      const row = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE searched_day = ?").get(today()) as { n: number };
      return row.n;
    },
    recordSearch(id) {
      db.prepare("UPDATE jobs SET searched_day = ? WHERE id = ?").run(today(), id);
    },
    linkedinReadsToday() {
      const searches = (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE searched_day = ?").get(today()) as { n: number }).n;
      return searches + Number(getMeta(`reads:${today()}`) ?? 0);
    },
    recordProfileRead() {
      const key = `reads:${today()}`;
      db.prepare("INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").run(key);
    },
    findMet(linkedinUrl) {
      const r = db.prepare("SELECT * FROM met_log WHERE linkedin_url = ?").get(linkedinUrl) as MetRow | undefined;
      return (
        r && { linkedinUrl: r.linkedin_url, name: r.name, jobId: r.job_id, status: r.status, updatedAt: r.updated_at }
      );
    },
    recordMet({ linkedinUrl, name, jobId, status }) {
      db.prepare(
        `INSERT INTO met_log (linkedin_url, name, job_id, status, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(linkedin_url) DO UPDATE SET name = excluded.name, job_id = excluded.job_id,
           status = excluded.status, updated_at = excluded.updated_at`,
      ).run(linkedinUrl, name, jobId, status, stamp());
    },
    isPaused: () => getMeta("paused") !== undefined,
    pauseReason: () => getMeta("paused"),
    pause(reason) {
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('paused', ?)").run(reason);
    },
    resume() {
      db.prepare("DELETE FROM meta WHERE key = 'paused'").run();
    },
    recoverRunning() {
      const lost = (db.prepare("SELECT * FROM jobs WHERE status = 'running' AND kind = 'message'").all() as unknown as JobRow[]).map(toJob);
      db.prepare("UPDATE jobs SET status = 'unknown' WHERE status = 'running' AND kind = 'message'").run();
      db.prepare("UPDATE jobs SET status = 'queued' WHERE status = 'running'").run();
      return lost.map((j) => ({ ...j, status: "unknown" as const }));
    },
    openSession(jobId) {
      const res = db.prepare("INSERT INTO sessions (job_id, last_activity_at) VALUES (?, ?)").run(jobId, stamp());
      const id = Number(res.lastInsertRowid);
      db.prepare("UPDATE jobs SET session_id = ? WHERE id = ?").run(id, jobId);
      return getSession(id) as Session;
    },
    currentSession() {
      const row = db.prepare("SELECT * FROM sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get() as SessionRow | undefined;
      return row && toSession(row);
    },
    getSession,
    sessionForJob(job) {
      if (job.sessionId === null) return undefined;
      const s = getSession(job.sessionId);
      return s?.status === "open" ? s : undefined;
    },
    touchSession(id) {
      db.prepare("UPDATE sessions SET last_activity_at = ? WHERE id = ? AND status = 'open'").run(stamp(), id);
    },
    setMessageDraft(id, draft) {
      db.prepare("UPDATE sessions SET message_draft = ? WHERE id = ? AND status = 'open'").run(draft, id);
    },
    endSession(id, reason) {
      const res = db
        .prepare("UPDATE sessions SET status = 'ended', ended_at = ?, end_reason = ? WHERE id = ? AND status = 'open'")
        .run(stamp(), reason, id);
      if (res.changes === 0) return false;
      // A question nobody will answer any more: the job stops waiting. Queued work (an approved invite) still runs.
      db.prepare("UPDATE jobs SET status = 'cancelled' WHERE session_id = ? AND status IN ('needs_note', 'needs_confirmation')").run(id);
      return true;
    },
    idleSessions(cutoffIso) {
      const rows = db
        .prepare(
          `SELECT * FROM sessions s WHERE s.status = 'open' AND s.last_activity_at < ?
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.session_id = s.id AND j.status IN ('queued', 'running'))`,
        )
        .all(cutoffIso) as unknown as SessionRow[];
      return rows.map(toSession);
    },
    close() {
      db.close();
    },
  };
}
