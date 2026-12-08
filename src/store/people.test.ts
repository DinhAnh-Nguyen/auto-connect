import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "./migrations.js";
import { ftsQuery, openPeopleStore } from "./people.js";
import { openStore } from "./store.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const now = () => new Date("2026-12-08T15:00:00Z");
  return { db, people: openPeopleStore(db, now), store: openStore({ path: ":memory:", db, now }) };
}

describe("people", () => {
  it("merges by canonical URL and never blanks a filled field", () => {
    const { people } = setup();
    const a = people.upsertPerson({ linkedinUrl: "linkedin.com/in/Jane-Doe", name: "Jane Doe", company: "Shopify", title: "PM", source: "bot" });
    const b = people.upsertPerson({ linkedinUrl: "https://www.linkedin.com/in/jane-doe/", name: "Jane Doe", company: null, source: "import" });
    expect(b.id).toBe(a.id);
    expect(b).toMatchObject({ company: "Shopify", title: "PM", source: "bot", linkedinUrl: "https://www.linkedin.com/in/jane-doe/" });
  });

  it("finds names regardless of case and accents", () => {
    const { people } = setup();
    people.upsertPerson({ name: "André Côté", source: "manual" });
    people.upsertPerson({ name: "Andrea Smith", source: "manual" });
    expect(people.findByName("andre").map((p) => p.name)).toEqual(["André Côté", "Andrea Smith"]);
    expect(people.findByName("COTE").map((p) => p.name)).toEqual(["André Côté"]);
    expect(people.findByName("%")).toEqual([]);
  });

  it("reuses an event with the same name within 3 days", () => {
    const { people } = setup();
    const a = people.findOrCreateEvent("Toronto JS", "2026-12-04");
    expect(people.findOrCreateEvent("toronto js", "2026-12-06").id).toBe(a.id);
    expect(people.findOrCreateEvent("Toronto JS", "2026-12-20").id).not.toBe(a.id);
  });

  it("searches notes with full-text search and forgets deleted notes", () => {
    const { db, people } = setup();
    const p = people.upsertPerson({ name: "Raj", source: "manual" });
    const n = people.addNote({ personId: p.id, kind: "talk", body: "Talked about Rust compilers and café culture" });
    people.addNote({ personId: p.id, kind: "promise", body: "Intro to Priya" });
    expect(people.searchNotes("rust").map((x) => x.id)).toEqual([n.id]);
    expect(people.searchNotes("compil")).toHaveLength(1);
    expect(people.searchNotes("cafe")).toHaveLength(1);
    expect(people.searchNotes('"); DROP TABLE notes; --')).toEqual([]);
    db.prepare("DELETE FROM notes WHERE id = ?").run(n.id);
    expect(people.searchNotes("rust")).toEqual([]);
    expect(people.notesFor(p.id).map((x) => x.body)).toEqual(["Intro to Priya"]);
  });

  it("quotes every word for FTS5", () => {
    expect(ftsQuery('rust OR "x"')).toBe('"rust"* "OR"* "x"*');
    expect(ftsQuery("  ")).toBeNull();
  });
});

describe("dedupe reads people", () => {
  it("reports an imported connection as already_connected", () => {
    const { db, store } = setup();
    db.prepare(
      `INSERT INTO people (linkedin_url, name, name_folded, source, connection_state, created_at, updated_at)
       VALUES ('https://www.linkedin.com/in/raj/', 'Raj', 'raj', 'import', 'connected', 'x', 'x')`,
    ).run();
    expect(store.findMet("https://linkedin.com/in/Raj")?.status).toBe("already_connected");
  });

  it("forgets a withdrawn invite so it can be sent again", () => {
    const { db, store } = setup();
    store.recordMet({ linkedinUrl: "https://www.linkedin.com/in/ada/", name: "Ada", jobId: 1, status: "pending" });
    db.prepare("UPDATE people SET connection_state = 'withdrawn'").run();
    expect(store.findMet("https://www.linkedin.com/in/ada/")).toBeUndefined();
  });

  it("copies old met_log rows into people when migrating", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE met_log (linkedin_url TEXT PRIMARY KEY, name TEXT, job_id INTEGER NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO met_log VALUES ('https://www.linkedin.com/in/ada/', 'Ada', 3, 'pending', '2026-03-10T15:00:00.000Z');
      INSERT INTO met_log VALUES ('https://www.linkedin.com/in/bob/', 'Bob', 4, 'already_connected', '2026-03-10T15:00:00.000Z');
    `);
    migrate(db);
    const store = openStore({ path: ":memory:", db });
    expect(store.findMet("https://www.linkedin.com/in/ada/")).toMatchObject({ status: "pending", jobId: 3, name: "Ada" });
    expect(store.findMet("https://www.linkedin.com/in/bob/")?.status).toBe("already_connected");
    expect(openPeopleStore(db).findByName("ada")[0]?.connectionState).toBe("invited");
  });
});
