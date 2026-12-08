import type { DatabaseSync } from "node:sqlite";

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
