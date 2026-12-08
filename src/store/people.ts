import type { DatabaseSync } from "node:sqlite";
import { nextState, type ConnectionState, type StateSignal } from "../crm/state.js";
import { fold } from "../crm/text.js";
import { canonicalOrSelf } from "../crm/url.js";

/** Where a person row came from. */
export type PersonSource = "bot" | "import" | "manual";
export type NoteKind = "talk" | "promise" | "fact";

export interface Person {
  id: number;
  linkedinUrl: string | null;
  name: string;
  company: string | null;
  title: string | null;
  source: PersonSource;
  connectionState: ConnectionState;
  invitedAt: string | null;
  connectedAt: string | null;
}

export interface CrmEvent {
  id: number;
  name: string;
  /** Local date, YYYY-MM-DD. */
  heldOn: string;
}

export interface Note {
  id: number;
  personId: number;
  encounterId: number | null;
  kind: NoteKind;
  body: string;
  jobId: number | null;
  createdAt: string;
}

export interface PersonInput {
  linkedinUrl?: string | null;
  name: string;
  company?: string | null;
  title?: string | null;
  source: PersonSource;
}

/**
 * The CRM's memory (ADR-0016): people, events, encounters and notes. Separate from the jobs Store so
 * code that only needs the queue never has to fake recall, and the other way round (interface segregation).
 */
export interface PeopleStore {
  /** Inserts or merges by canonical URL (or by name when there is no URL). A filled field is never blanked. */
  upsertPerson(input: PersonInput): Person;
  getPerson(id: number): Person | undefined;
  findByUrl(url: string): Person | undefined;
  /** Case- and accent-insensitive substring match on the name, best (shortest) names first. */
  findByName(query: string, limit?: number): Person[];
  /** Same folded name held within ±3 days counts as the same event. */
  findOrCreateEvent(name: string, heldOn: string): CrmEvent;
  addEncounter(input: { personId: number; eventId: number | null; metOn: string; jobId?: number | null }): number;
  addNote(input: { personId: number; encounterId?: number | null; kind: NoteKind; body: string; jobId?: number | null }): Note;
  /** Notes for one person, newest first. */
  notesFor(personId: number): Note[];
  /** Full-text search over every note; each word must appear (prefix match). */
  searchNotes(query: string, limit?: number): Note[];
  /**
   * Applies a connection-state signal through nextState(): refused moves change nothing (returns false).
   * `at` stamps invited_at / connected_at the first time the person enters that state.
   */
  applySignal(personId: number, signal: StateSignal, at?: string): boolean;
  /** People in any of these connection states that have a LinkedIn URL, oldest invite first. */
  byState(states: readonly ConnectionState[]): Person[];
  /** Case-insensitive substring match on the company. */
  findByCompany(query: string, limit?: number): Person[];
  /** Where and when we met, newest first. */
  encountersFor(personId: number): { metOn: string; eventName: string | null }[];
  /** Events whose folded name contains the query, newest first. */
  findEvents(query: string, limit?: number): CrmEvent[];
  /** Everyone met at one event, in the order we met them. */
  peopleMetAt(eventId: number): Person[];
}

interface PersonRow {
  id: number;
  linkedin_url: string | null;
  name: string;
  company: string | null;
  title: string | null;
  source: PersonSource;
  connection_state: ConnectionState;
  invited_at: string | null;
  connected_at: string | null;
}

interface NoteRow {
  id: number;
  person_id: number;
  encounter_id: number | null;
  kind: NoteKind;
  body: string;
  job_id: number | null;
  created_at: string;
}

const toPerson = (r: PersonRow): Person => ({
  id: r.id,
  linkedinUrl: r.linkedin_url,
  name: r.name,
  company: r.company,
  title: r.title,
  source: r.source,
  connectionState: r.connection_state,
  invitedAt: r.invited_at,
  connectedAt: r.connected_at,
});

const toNote = (r: NoteRow): Note => ({
  id: r.id,
  personId: r.person_id,
  encounterId: r.encounter_id,
  kind: r.kind,
  body: r.body,
  jobId: r.job_id,
  createdAt: r.created_at,
});

const DAY_MS = 24 * 60 * 60_000;

/** Turns free text into a safe FTS5 query: each word quoted (so operators are literal) and prefix-matched. */
export function ftsQuery(text: string): string | null {
  const words = text.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
  return words.length ? words.map((w) => `"${w.replace(/"/g, '""')}"*`).join(" ") : null;
}

export function openPeopleStore(db: DatabaseSync, now: () => Date = () => new Date()): PeopleStore {
  const stamp = (): string => now().toISOString();
  const byId = (id: number): Person | undefined => {
    const r = db.prepare("SELECT * FROM people WHERE id = ?").get(id) as PersonRow | undefined;
    return r && toPerson(r);
  };
  const byUrl = (url: string): Person | undefined => {
    const r = db.prepare("SELECT * FROM people WHERE linkedin_url = ?").get(canonicalOrSelf(url)) as PersonRow | undefined;
    return r && toPerson(r);
  };

  return {
    upsertPerson({ linkedinUrl, name, company, title, source }) {
      const url = linkedinUrl ? canonicalOrSelf(linkedinUrl) : null;
      const existing = url
        ? byUrl(url)
        : (() => {
            const r = db.prepare("SELECT * FROM people WHERE linkedin_url IS NULL AND name_folded = ?").get(fold(name)) as PersonRow | undefined;
            return r && toPerson(r);
          })();
      const at = stamp();
      if (existing) {
        // Merge rule: a new non-empty value wins; an empty or missing one never erases what we know.
        db.prepare(
          `UPDATE people SET name = COALESCE(NULLIF(?, ''), name), name_folded = COALESCE(NULLIF(?, ''), name_folded),
             company = COALESCE(NULLIF(?, ''), company), title = COALESCE(NULLIF(?, ''), title), updated_at = ? WHERE id = ?`,
        ).run(name, fold(name), company ?? null, title ?? null, at, existing.id);
        return byId(existing.id) as Person;
      }
      const res = db
        .prepare(
          `INSERT INTO people (linkedin_url, name, name_folded, company, title, source, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(url, name, fold(name), company || null, title || null, source, at, at);
      return byId(Number(res.lastInsertRowid)) as Person;
    },
    getPerson: byId,
    findByUrl: byUrl,
    findByName(query, limit = 5) {
      const q = fold(query);
      if (!q) return [];
      const rows = db
        .prepare("SELECT * FROM people WHERE name_folded LIKE ? ESCAPE '\\' ORDER BY length(name), id LIMIT ?")
        .all(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, limit) as unknown as PersonRow[];
      return rows.map(toPerson);
    },
    findOrCreateEvent(name, heldOn) {
      const folded = fold(name);
      const day = Date.parse(`${heldOn}T00:00:00Z`);
      const near = db
        .prepare("SELECT id, name, held_on FROM events WHERE name_folded = ? AND held_on BETWEEN ? AND ? ORDER BY held_on DESC LIMIT 1")
        .get(
          folded,
          new Date(day - 3 * DAY_MS).toISOString().slice(0, 10),
          new Date(day + 3 * DAY_MS).toISOString().slice(0, 10),
        ) as { id: number; name: string; held_on: string } | undefined;
      if (near) return { id: near.id, name: near.name, heldOn: near.held_on };
      const res = db
        .prepare("INSERT INTO events (name, name_folded, held_on, created_at) VALUES (?, ?, ?, ?)")
        .run(name.trim(), folded, heldOn, stamp());
      return { id: Number(res.lastInsertRowid), name: name.trim(), heldOn };
    },
    addEncounter({ personId, eventId, metOn, jobId }) {
      const res = db
        .prepare("INSERT INTO encounters (person_id, event_id, met_on, job_id, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(personId, eventId, metOn, jobId ?? null, stamp());
      return Number(res.lastInsertRowid);
    },
    addNote({ personId, encounterId, kind, body, jobId }) {
      const res = db
        .prepare("INSERT INTO notes (person_id, encounter_id, kind, body, job_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(personId, encounterId ?? null, kind, body.trim(), jobId ?? null, stamp());
      const r = db.prepare("SELECT * FROM notes WHERE id = ?").get(Number(res.lastInsertRowid)) as unknown as NoteRow;
      return toNote(r);
    },
    notesFor(personId) {
      const rows = db.prepare("SELECT * FROM notes WHERE person_id = ? ORDER BY created_at DESC, id DESC").all(personId) as unknown as NoteRow[];
      return rows.map(toNote);
    },
    applySignal(personId, signal, at) {
      const p = byId(personId);
      if (!p) return false;
      const move = nextState(p.connectionState, signal);
      if (!move.ok) return false;
      const when = at ?? stamp();
      db.prepare(
        `UPDATE people SET connection_state = ?, state_checked_at = ?, updated_at = ?,
           invited_at = CASE WHEN ? = 'invited' AND invited_at IS NULL THEN ? ELSE invited_at END,
           connected_at = CASE WHEN ? = 'connected' AND connected_at IS NULL THEN ? ELSE connected_at END
         WHERE id = ?`,
      ).run(move.state, stamp(), stamp(), move.state, when, move.state, when, personId);
      return true;
    },
    byState(states) {
      if (states.length === 0) return [];
      const rows = db
        .prepare(
          `SELECT * FROM people WHERE linkedin_url IS NOT NULL AND connection_state IN (${states.map(() => "?").join(", ")})
           ORDER BY invited_at, id`,
        )
        .all(...states) as unknown as PersonRow[];
      return rows.map(toPerson);
    },
    findByCompany(query, limit = 5) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const rows = db
        .prepare("SELECT * FROM people WHERE lower(company) LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id LIMIT ?")
        .all(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, limit) as unknown as PersonRow[];
      return rows.map(toPerson);
    },
    encountersFor(personId) {
      const rows = db
        .prepare(
          `SELECT encounters.met_on, events.name AS event_name FROM encounters LEFT JOIN events ON events.id = encounters.event_id
           WHERE encounters.person_id = ? ORDER BY encounters.met_on DESC, encounters.id DESC`,
        )
        .all(personId) as { met_on: string; event_name: string | null }[];
      return rows.map((r) => ({ metOn: r.met_on, eventName: r.event_name }));
    },
    findEvents(query, limit = 5) {
      const q = fold(query);
      if (!q) return [];
      const rows = db
        .prepare("SELECT id, name, held_on FROM events WHERE name_folded LIKE ? ESCAPE '\\' ORDER BY held_on DESC, id DESC LIMIT ?")
        .all(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, limit) as { id: number; name: string; held_on: string }[];
      return rows.map((r) => ({ id: r.id, name: r.name, heldOn: r.held_on }));
    },
    peopleMetAt(eventId) {
      const rows = db
        .prepare(
          `SELECT people.* FROM people WHERE id IN (SELECT person_id FROM encounters WHERE event_id = ?)
           ORDER BY (SELECT MIN(id) FROM encounters WHERE event_id = ? AND person_id = people.id)`,
        )
        .all(eventId, eventId) as unknown as PersonRow[];
      return rows.map(toPerson);
    },
    searchNotes(query, limit = 10) {
      const match = ftsQuery(query);
      if (!match) return [];
      const rows = db
        .prepare("SELECT notes.* FROM notes_fts JOIN notes ON notes.id = notes_fts.rowid WHERE notes_fts MATCH ? ORDER BY rank LIMIT ?")
        .all(match, limit) as unknown as NoteRow[];
      return rows.map(toNote);
    },
  };
}
