import type { DatabaseSync } from "node:sqlite";
import { fold } from "../crm/text.js";
import { canonicalOrSelf } from "../crm/url.js";

/**
 * One schema change. `up` runs inside a transaction together with the `PRAGMA user_version` bump,
 * so a crash mid-step leaves the database at the previous version, never half-upgraded.
 */
export interface Migration {
  version: number;
  description: string;
  up: (db: DatabaseSync) => void;
}

/** Today's schema before the migration runner existed. Idempotent, so an existing database passes through it. */
const LEGACY_SCHEMA = `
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
`;

/** Columns that were once added on the fly at startup; step 1 adds whichever an old database lacks. */
const LEGACY_COLUMNS: [string, string][] = [
  ["run_after", "TEXT"],
  ["attempts", "INTEGER NOT NULL DEFAULT 0"],
  ["lang", "TEXT NOT NULL DEFAULT 'en'"],
  ["searched_day", "TEXT"],
  ["draft_note", "TEXT"],
];

/** Ordered list of every schema change. Append only: never edit or reorder a step that has shipped. */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: "baseline: the schema as it was before migrations",
    up(db) {
      db.exec(LEGACY_SCHEMA);
      const cols = db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[];
      for (const [name, type] of LEGACY_COLUMNS) {
        if (!cols.some((c) => c.name === name)) db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${type}`);
      }
    },
  },
  {
    version: 2,
    description: "job kinds: connect, extract, draft, sync",
    up(db) {
      db.exec(`
        ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'connect';
        ALTER TABLE jobs ADD COLUMN parent_job_id INTEGER;
        ALTER TABLE jobs ADD COLUMN payload TEXT;
        CREATE INDEX IF NOT EXISTS jobs_status_kind ON jobs (status, kind);
      `);
    },
  },
  {
    version: 3,
    description: "people, events, encounters, notes (+ full-text search); met_log copied into people",
    up(db) {
      db.exec(`
        CREATE TABLE people (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          linkedin_url TEXT UNIQUE,
          name TEXT NOT NULL,
          name_folded TEXT NOT NULL,
          company TEXT,
          title TEXT,
          source TEXT NOT NULL CHECK (source IN ('bot', 'import', 'manual')),
          connection_state TEXT NOT NULL DEFAULT 'none',
          last_job_id INTEGER,
          last_job_status TEXT,
          invited_at TEXT,
          connected_at TEXT,
          state_checked_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX people_name ON people (name_folded);
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          name_folded TEXT NOT NULL,
          held_on TEXT NOT NULL,
          place TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX events_name ON events (name_folded, held_on);
        CREATE TABLE encounters (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          person_id INTEGER NOT NULL REFERENCES people (id) ON DELETE CASCADE,
          event_id INTEGER REFERENCES events (id),
          met_on TEXT NOT NULL,
          job_id INTEGER,
          created_at TEXT NOT NULL
        );
        CREATE INDEX encounters_person ON encounters (person_id);
        CREATE TABLE notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          person_id INTEGER NOT NULL REFERENCES people (id) ON DELETE CASCADE,
          encounter_id INTEGER REFERENCES encounters (id) ON DELETE SET NULL,
          kind TEXT NOT NULL CHECK (kind IN ('talk', 'promise', 'fact')),
          body TEXT NOT NULL,
          job_id INTEGER,
          created_at TEXT NOT NULL
        );
        CREATE INDEX notes_person ON notes (person_id);
        -- External-content FTS5: the text lives once, in notes; the index is kept in step by triggers.
        CREATE VIRTUAL TABLE notes_fts USING fts5 (body, content = 'notes', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2');
        CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
          INSERT INTO notes_fts (rowid, body) VALUES (new.id, new.body);
        END;
        -- Deleting from an external-content index means inserting a 'delete' command with the old text.
        CREATE TRIGGER notes_ad AFTER DELETE ON notes BEGIN
          INSERT INTO notes_fts (notes_fts, rowid, body) VALUES ('delete', old.id, old.body);
        END;
        CREATE TRIGGER notes_au AFTER UPDATE ON notes BEGIN
          INSERT INTO notes_fts (notes_fts, rowid, body) VALUES ('delete', old.id, old.body);
          INSERT INTO notes_fts (rowid, body) VALUES (new.id, new.body);
        END;
      `);
      // Old met_log rows become people. The job status they record maps onto the connection state.
      const rows = db.prepare("SELECT linkedin_url, name, job_id, status, updated_at FROM met_log").all() as {
        linkedin_url: string;
        name: string | null;
        job_id: number;
        status: string;
        updated_at: string;
      }[];
      const insert = db.prepare(
        `INSERT OR IGNORE INTO people (linkedin_url, name, name_folded, source, connection_state, last_job_id, last_job_status,
           invited_at, connected_at, created_at, updated_at)
         VALUES (?, ?, ?, 'bot', ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of rows) {
        const state = r.status === "already_connected" ? "connected" : "invited";
        const name = r.name ?? "";
        // met_log stored URLs as Resolve returned them; dedupe now looks up the canonical form.
        insert.run(
          canonicalOrSelf(r.linkedin_url),
          name,
          fold(name),
          state,
          r.job_id,
          r.status,
          state === "invited" ? r.updated_at : null,
          state === "connected" ? r.updated_at : null,
          r.updated_at,
          r.updated_at,
        );
      }
    },
  },
  {
    version: 4,
    description: "imports: one row per imported Connections.csv, keyed by its SHA-256",
    up: (db) => {
      db.exec(`
        CREATE TABLE imports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sha256 TEXT NOT NULL UNIQUE,
          rows_read INTEGER NOT NULL,
          people_added INTEGER NOT NULL,
          people_updated INTEGER NOT NULL,
          imported_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 5,
    description: "reminders: one per promise note, due on a local date",
    up: (db) => {
      db.exec(`
        CREATE TABLE reminders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          note_id INTEGER NOT NULL UNIQUE REFERENCES notes (id) ON DELETE CASCADE,
          person_id INTEGER NOT NULL REFERENCES people (id) ON DELETE CASCADE,
          due_on TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX reminders_due ON reminders (status, due_on);
      `);
    },
  },
  {
    version: 6,
    description: "proposals: every external action the agent or a flow prepares, waiting on the owner (ADR-0018)",
    up: (db) => {
      db.exec(`
        CREATE TABLE proposals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL CHECK (kind IN ('connect', 'message', 'post')),
          status TEXT NOT NULL CHECK (status IN ('shown', 'approved', 'executing', 'done', 'failed', 'unknown', 'skipped', 'expired', 'superseded')),
          person_id INTEGER REFERENCES people (id) ON DELETE CASCADE,
          person_name TEXT,
          linkedin_url TEXT,
          text TEXT NOT NULL,
          purpose TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          confidence REAL,
          owner_picked INTEGER NOT NULL DEFAULT 0,
          lang TEXT NOT NULL DEFAULT 'en',
          turn_id INTEGER,
          job_id INTEGER,
          reminder_id INTEGER REFERENCES reminders (id) ON DELETE SET NULL,
          replaces_id INTEGER REFERENCES proposals (id),
          created_at TEXT NOT NULL,
          decided_at TEXT,
          done_day TEXT
        );
        CREATE INDEX proposals_status ON proposals (status, kind, done_day);
        CREATE INDEX proposals_person ON proposals (person_id, kind, status);
      `);
    },
  },
  {
    version: 7,
    description: "conversations and turns: the agent's working memory, one conversation per chat (ADR-0018)",
    up: (db) => {
      db.exec(`
        CREATE TABLE conversations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chat_id TEXT NOT NULL UNIQUE,
          summary TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        );
        CREATE TABLE turns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          conversation_id INTEGER NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK (role IN ('owner', 'agent')),
          text TEXT NOT NULL,
          update_key TEXT UNIQUE,
          job_id INTEGER,
          created_at TEXT NOT NULL
        );
        CREATE INDEX turns_conversation ON turns (conversation_id, id);
      `);
    },
  },
];

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

/**
 * Brings the database up to the latest version, one step per transaction.
 * Refuses a database from a newer build: guessing how to read it could corrupt data.
 */
export function migrate(db: DatabaseSync, steps: readonly Migration[] = MIGRATIONS): number {
  const latest = steps.reduce((max, s) => Math.max(max, s.version), 0);
  const current = schemaVersion(db);
  if (current > latest) {
    throw new Error(`Database schema is version ${String(current)}, but this build only knows up to ${String(latest)}. Update the app.`);
  }
  for (const step of [...steps].sort((a, b) => a.version - b.version)) {
    if (step.version <= current) continue;
    db.exec("BEGIN");
    try {
      step.up(db);
      // PRAGMA cannot take a bound parameter; the version is a number from our own list.
      db.exec(`PRAGMA user_version = ${String(step.version)}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${String(step.version)} (${step.description}) failed: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      });
    }
  }
  return schemaVersion(db);
}
