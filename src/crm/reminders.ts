import type { DatabaseSync } from "node:sqlite";
import type { Lang } from "../store/store.js";
import { addDays, ISO_DATE } from "./time.js";

/** Days after the meeting a promise falls due when the message gave no time (FOLLOWUP_DAYS). */
export const DEFAULT_FOLLOWUP_DAYS = 3;
export const SNOOZE_DAYS = 3;

export type ReminderStatus = "open" | "done" | "dismissed";

export interface Reminder {
  id: number;
  noteId: number;
  personId: number;
  personName: string;
  linkedinUrl: string | null;
  body: string;
  eventName: string | null;
  dueOn: string;
  status: ReminderStatus;
}

const WEEKDAY: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  dimanche: 0, lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6,
};

/**
 * When a promise falls due, as a local date. A `dueHint` Claude copied from the message wins when we can
 * read it ("tomorrow", "Friday", "next week", "in 5 days", "2026-12-20", and the French forms); anything
 * else, or no hint, means `metOn + followupDays`. Never earlier than the day we met.
 */
export function dueDate(metOn: string, dueHint: string | null, followupDays = DEFAULT_FOLLOWUP_DAYS): string {
  const fallback = addDays(metOn, followupDays);
  const hint = (dueHint ?? "").trim().toLowerCase();
  if (!hint) return fallback;
  if (ISO_DATE.test(hint)) return hint >= metOn ? hint : fallback;
  if (/\b(?:today|tonight|aujourd'hui|ce soir)\b/.test(hint)) return metOn;
  if (/\b(?:tomorrow|demain)\b/.test(hint)) return addDays(metOn, 1);
  if (/\b(?:next week|semaine prochaine)\b/.test(hint)) return addDays(metOn, 7);
  if (/\b(?:next month|mois prochain)\b/.test(hint)) return addDays(metOn, 30);
  const inDays = /\b(?:in|dans)\s+(\d{1,2})\s+(?:days?|jours?)\b/.exec(hint)?.[1];
  if (inDays) return addDays(metOn, Number(inDays));
  const day = Object.keys(WEEKDAY).find((d) => new RegExp(String.raw`\b${d}\b`).test(hint));
  if (day !== undefined) {
    const target = WEEKDAY[day] ?? 0;
    const from = new Date(`${metOn}T00:00:00Z`).getUTCDay();
    return addDays(metOn, ((target - from + 7) % 7) || 7);
  }
  return fallback;
}

interface ReminderRow {
  id: number;
  note_id: number;
  person_id: number;
  person_name: string;
  linkedin_url: string | null;
  body: string;
  event_name: string | null;
  due_on: string;
  status: ReminderStatus;
}

const SELECT = `
  SELECT reminders.id, reminders.note_id, reminders.person_id, people.name AS person_name, people.linkedin_url,
         notes.body, events.name AS event_name, reminders.due_on, reminders.status
  FROM reminders
  JOIN notes ON notes.id = reminders.note_id
  JOIN people ON people.id = reminders.person_id
  LEFT JOIN encounters ON encounters.id = notes.encounter_id
  LEFT JOIN events ON events.id = encounters.event_id`;

const toReminder = (r: ReminderRow): Reminder => ({
  id: r.id,
  noteId: r.note_id,
  personId: r.person_id,
  personName: r.person_name,
  linkedinUrl: r.linkedin_url,
  body: r.body,
  eventName: r.event_name,
  dueOn: r.due_on,
  status: r.status,
});

export interface Reminders {
  /** One reminder per promise note; a second call for the same note changes nothing (UNIQUE note_id). */
  create(input: { noteId: number; personId: number; dueOn: string }): void;
  get(id: number): Reminder | undefined;
  /** Open reminders due on or before `today`, oldest first. */
  due(today: string): Reminder[];
  /** Every open reminder, soonest first. */
  open(): Reminder[];
  /** done / dismissed close it; only an open reminder changes. Returns false when nothing changed. */
  close(id: number, status: "done" | "dismissed"): boolean;
  /** Moves an open reminder's due date to `today + days`. */
  snooze(id: number, today: string, days?: number): boolean;
}

export function openReminders(db: DatabaseSync, now: () => Date = () => new Date()): Reminders {
  const stamp = (): string => now().toISOString();
  return {
    create({ noteId, personId, dueOn }) {
      db.prepare(
        "INSERT OR IGNORE INTO reminders (note_id, person_id, due_on, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ).run(noteId, personId, dueOn, stamp(), stamp());
    },
    get(id) {
      const r = db.prepare(`${SELECT} WHERE reminders.id = ?`).get(id) as ReminderRow | undefined;
      return r && toReminder(r);
    },
    due(today) {
      const rows = db.prepare(`${SELECT} WHERE reminders.status = 'open' AND reminders.due_on <= ? ORDER BY reminders.due_on, reminders.id`).all(today) as unknown as ReminderRow[];
      return rows.map(toReminder);
    },
    open() {
      const rows = db.prepare(`${SELECT} WHERE reminders.status = 'open' ORDER BY reminders.due_on, reminders.id`).all() as unknown as ReminderRow[];
      return rows.map(toReminder);
    },
    close(id, status) {
      return db.prepare("UPDATE reminders SET status = ?, updated_at = ? WHERE id = ? AND status = 'open'").run(status, stamp(), id).changes > 0;
    },
    snooze(id, today, days = SNOOZE_DAYS) {
      return (
        db.prepare("UPDATE reminders SET due_on = ?, updated_at = ? WHERE id = ? AND status = 'open'").run(addDays(today, days), stamp(), id).changes > 0
      );
    },
  };
}

/** Buttons per digest: Telegram keyboards get unwieldy past this; /followups shows the rest. */
export const DIGEST_BUTTONS = 8;

const T = {
  en: {
    head: (n: number) => `Follow-ups due (${String(n)}):`,
    away: (n: number) => `While you were away, ${String(n)} follow-up${n === 1 ? "" : "s"} came due:`,
    noEvent: "Other",
    more: (n: number) => `…and ${String(n)} more. Send /followups to see them all.`,
    none: "No open follow-ups.",
    list: (n: number) => `Open follow-ups (${String(n)}):`,
    due: (d: string) => `due ${d}`,
  },
  fr: {
    head: (n: number) => `Suivis à faire (${String(n)}) :`,
    away: (n: number) => `Pendant votre absence, ${String(n)} ${n === 1 ? "suivi est arrivé" : "suivis sont arrivés"} à échéance :`,
    noEvent: "Autres",
    more: (n: number) => `…et ${String(n)} de plus. Envoyez /followups pour tout voir.`,
    none: "Aucun suivi en cours.",
    list: (n: number) => `Suivis en cours (${String(n)}) :`,
    due: (d: string) => `pour le ${d}`,
  },
} as const;

export const reminderText = T;

/**
 * The daily digest: everything due, grouped by event, numbered so the buttons can refer to lines.
 * `away` is true when something has been due for more than a day (the laptop was off): one message,
 * never a burst.
 */
export function renderDigest(items: Reminder[], today: string, lang: Lang): { text: string; numbered: Reminder[] } {
  const t = T[lang];
  const away = items.some((r) => r.dueOn < addDays(today, -1));
  const groups = new Map<string, Reminder[]>();
  for (const r of items) {
    const key = r.eventName ?? t.noEvent;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const numbered: Reminder[] = [];
  const lines = [away ? t.away(items.length) : t.head(items.length)];
  for (const [event, rs] of groups) {
    lines.push("", event);
    for (const r of rs) {
      numbered.push(r);
      lines.push(`${String(numbered.length)}. ${r.personName}: ${r.body}`);
    }
  }
  if (numbered.length > DIGEST_BUTTONS) lines.push("", t.more(numbered.length - DIGEST_BUTTONS));
  return { text: lines.join("\n"), numbered };
}
