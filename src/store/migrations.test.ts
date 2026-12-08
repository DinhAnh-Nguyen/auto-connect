import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, migrate, schemaVersion, type Migration } from "./migrations.js";
import { openStore } from "./store.js";

const latest = Math.max(...MIGRATIONS.map((m) => m.version));

/** The schema a database had before the migration runner: tables made by CREATE IF NOT EXISTS, user_version 0. */
function oldDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, query TEXT NOT NULL, note TEXT, status TEXT NOT NULL,
      confidence REAL, linkedin_url TEXT, candidates TEXT, idempotency_key TEXT UNIQUE, created_at TEXT NOT NULL,
      started_at TEXT, pushed_at TEXT, acted_day TEXT, run_after TEXT);
    CREATE TABLE met_log (linkedin_url TEXT PRIMARY KEY, name TEXT, job_id INTEGER NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO jobs (query, status, created_at) VALUES ('Ada at Acme', 'connected', '2026-03-10T15:00:00.000Z');
    INSERT INTO met_log VALUES ('https://www.linkedin.com/in/ada/', 'Ada', 1, 'connected', '2026-03-10T15:01:00.000Z');
  `);
  return db;
}

describe("migrate", () => {
  it("brings a fresh database to the latest version", () => {
    const db = new DatabaseSync(":memory:");
    expect(migrate(db)).toBe(latest);
  });

  it("upgrades a pre-migration database and keeps its rows", () => {
    const db = oldDatabase();
    expect(schemaVersion(db)).toBe(0);
    migrate(db);
    expect(schemaVersion(db)).toBe(latest);
    const store = openStore({ path: ":memory:", db });
    expect(store.getJob(1)).toMatchObject({ query: "Ada at Acme", status: "connected", attempts: 0, lang: "en" });
  });

  it("canonicalises met_log URLs as it copies them, so old invites still dedupe", () => {
    const db = oldDatabase();
    db.exec("INSERT INTO met_log VALUES ('http://ca.linkedin.com/in/Bob-Smith?trk=x', 'Bob', 1, 'pending', '2026-03-10T15:02:00.000Z')");
    migrate(db);
    const store = openStore({ path: ":memory:", db });
    expect(store.findMet("https://www.linkedin.com/in/bob-smith/")?.status).toBe("pending");
  });

  it("is a no-op the second time", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    expect(() => migrate(db)).not.toThrow();
    expect(schemaVersion(db)).toBe(latest);
  });

  it("rolls back a failing step and leaves the version unchanged", () => {
    const db = new DatabaseSync(":memory:");
    const steps: Migration[] = [
      {
        version: 1,
        description: "ok",
        up: (d) => {
          d.exec("CREATE TABLE a (x)");
        },
      },
      {
        version: 2,
        description: "broken",
        up: (d) => {
          d.exec("CREATE TABLE b (x)");
          d.exec("THIS IS NOT SQL");
        },
      },
    ];
    expect(() => migrate(db, steps)).toThrow(/Migration 2 \(broken\) failed/);
    expect(schemaVersion(db)).toBe(1);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(["a"]);
  });

  it("refuses a database from a newer build", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`PRAGMA user_version = ${String(latest + 1)}`);
    expect(() => migrate(db)).toThrow(/only knows up to/);
  });
});
