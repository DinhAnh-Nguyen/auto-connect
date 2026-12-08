import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { inTransaction } from "../store/db.js";
import type { PeopleStore } from "../store/people.js";
import { ISO_DATE } from "./time.js";

/**
 * What Claude may tell us about a meeting (ADR-0016, C7). Claude extracts, code decides: this schema is
 * the whole contract, anything outside it is dropped, and a reply that doesn't fit writes nothing.
 * Lengths are capped so a runaway reply can't fill the database or a Telegram message.
 */
const Text = (max: number) => z.string().trim().min(1).max(max);
export const ExtractionSchema = z.object({
  event: z
    .object({ name: Text(120), date: z.string().regex(ISO_DATE).optional().catch(undefined) })
    .nullable()
    .optional()
    .catch(null),
  talkedAbout: z.array(Text(200)).max(5).default([]),
  promises: z.array(z.object({ text: Text(200), dueHint: Text(60).optional().catch(undefined) })).max(3).default([]),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

/** Claude may wrap the object in prose or a code fence; keep the outermost braces. */
function outerJson(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

/** Parses Claude's reply. Returns null (never throws) for anything malformed, so the caller writes nothing. */
export function parseExtraction(reply: string): Extraction | null {
  let raw: unknown;
  try {
    raw = JSON.parse(outerJson(reply));
  } catch {
    return null;
  }
  const parsed = ExtractionSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export const isEmpty = (e: Extraction): boolean => !e.event && e.talkedAbout.length === 0 && e.promises.length === 0;

export interface ApplyInput {
  /** The extract job: every row written carries its id, which is what Undo deletes by. */
  jobId: number;
  personId: number;
  extraction: Extraction;
  /** Local date the meeting happened, if the message didn't say. */
  today: string;
  /** The `/event` set in the last 12 hours, used when the message names no event. */
  currentEvent?: { name: string; heldOn: string } | undefined;
}

export interface Applied {
  eventName: string | null;
  talkedAbout: string[];
  promises: { noteId: number; text: string; dueHint: string | null; metOn: string }[];
}

/**
 * Writes one encounter and its notes in a single transaction. Safe to run twice for the same job
 * (a retried job replaces its own earlier rows instead of doubling them).
 */
export function applyExtraction(db: DatabaseSync, people: PeopleStore, input: ApplyInput): Applied {
  const { jobId, personId, extraction, today, currentEvent } = input;
  return inTransaction(db, () => {
    deleteJobRows(db, jobId);
    const named = extraction.event ?? (currentEvent ? { name: currentEvent.name, date: currentEvent.heldOn } : null);
    const metOn = named?.date ?? today;
    const event = named ? people.findOrCreateEvent(named.name, metOn) : null;
    const encounterId = people.addEncounter({ personId, eventId: event?.id ?? null, metOn, jobId });
    for (const topic of extraction.talkedAbout) people.addNote({ personId, encounterId, kind: "talk", body: topic, jobId });
    const promises = extraction.promises.map((p) => {
      const note = people.addNote({ personId, encounterId, kind: "promise", body: p.text, jobId });
      return { noteId: note.id, text: p.text, dueHint: p.dueHint ?? null, metOn };
    });
    return { eventName: event?.name ?? null, talkedAbout: extraction.talkedAbout, promises };
  });
}

/** Removes exactly the rows one extract job created (notes first; reminders follow their note). */
function deleteJobRows(db: DatabaseSync, jobId: number): number {
  // Explicit, not only ON DELETE CASCADE: a connection opened without PRAGMA foreign_keys must behave the same.
  db.prepare("DELETE FROM reminders WHERE note_id IN (SELECT id FROM notes WHERE job_id = ?)").run(jobId);
  const notes = db.prepare("DELETE FROM notes WHERE job_id = ?").run(jobId).changes;
  const encounters = db.prepare("DELETE FROM encounters WHERE job_id = ?").run(jobId).changes;
  // An event no encounter points at any more was only ever this job's guess.
  db.prepare("DELETE FROM events WHERE id NOT IN (SELECT event_id FROM encounters WHERE event_id IS NOT NULL)").run();
  return Number(notes) + Number(encounters);
}

/** The owner's Undo: deletes what this job saved. Returns false when there was nothing left to delete. */
export function undoExtraction(db: DatabaseSync, jobId: number): boolean {
  return inTransaction(db, () => deleteJobRows(db, jobId) > 0);
}
