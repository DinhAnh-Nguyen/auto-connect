import { DatabaseSync } from "node:sqlite";
import { migrate } from "./migrations.js";

/** Opens the SQLite file (or ":memory:") and upgrades its schema. One connection is shared by every store. */
export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  // SQLite ships with foreign keys off; turn them on so ON DELETE CASCADE in the CRM tables actually fires.
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}

/** Runs `work` in one transaction: all of it lands, or none of it does. */
export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
