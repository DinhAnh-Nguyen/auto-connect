import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Reply, Sender } from "../channel/types.js";
import { guessName } from "../channel/names.js";
import type { Runner } from "../runner/types.js";
import type { PeopleStore, Person } from "../store/people.js";
import type { Job, Lang, Store } from "../store/store.js";
import type { TaskHandler } from "../worker/worker.js";
import { applyExtraction, isEmpty, parseExtraction, type Applied } from "./extract.js";
import { localDate } from "./time.js";

/** `/event` lasts this long: long enough for one evening's meetup, short enough to not leak into tomorrow. */
export const CURRENT_EVENT_MS = 12 * 60 * 60_000;
const CURRENT_EVENT_KEY = "crm.current_event";
const CurrentEventSchema = z.object({ name: z.string().min(1), heldOn: z.string(), until: z.string() });

export function setCurrentEvent(store: Store, name: string, now: Date, timeZone: string): { name: string; heldOn: string } {
  const value = { name: name.trim(), heldOn: localDate(now, timeZone), until: new Date(now.getTime() + CURRENT_EVENT_MS).toISOString() };
  store.setMeta(CURRENT_EVENT_KEY, JSON.stringify(value));
  return value;
}

export function currentEvent(store: Store, now: Date): { name: string; heldOn: string } | undefined {
  const raw = store.getMeta(CURRENT_EVENT_KEY);
  if (raw === undefined) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = CurrentEventSchema.safeParse(data);
  if (!parsed.success || Date.parse(parsed.data.until) <= now.getTime()) return undefined;
  return { name: parsed.data.name, heldOn: parsed.data.heldOn };
}

/**
 * Queues memory extraction for a connect job that reached someone. A separate job, not an inline call:
 * a Claude failure here must never change the invite's result (ADR-0016). Idempotent per connect job.
 */
export function queueExtract(store: Store, job: Job): void {
  if (job.kind !== "connect" || job.linkedinUrl === null) return;
  store.enqueue({ kind: "extract", parentJobId: job.id, query: job.query, lang: job.lang, idempotencyKey: `extract:${String(job.id)}` });
}

export interface MemoryDeps {
  db: DatabaseSync;
  store: Store;
  people: PeopleStore;
  runner: Pick<Runner, "extractMemory">;
  sender: Sender;
  timeZone: string;
  now?: () => Date;
  /** Called with the promises one extraction saved (C11 turns them into reminders). */
  onPromises?: (person: Person, promises: Applied["promises"]) => void;
}

/** The person a connect job reached, created from its chosen candidate if dedupe hasn't made the row yet. */
function personFor(people: PeopleStore, parent: Job & { linkedinUrl: string }): Person {
  const known = people.findByUrl(parent.linkedinUrl);
  const cand = parent.candidates?.find((c) => c.linkedinUrl === parent.linkedinUrl);
  const name = cand?.name ?? known?.name ?? guessName(parent.query.split("\n")[0] ?? "") ?? "";
  return people.upsertPerson({
    linkedinUrl: parent.linkedinUrl,
    name,
    company: cand?.company ?? null,
    title: cand?.title ?? null,
    source: "bot",
  });
}

/** The `extract` job handler: one no-tools Claude call, a zod check, then our own code writes the rows. */
export function createExtractTask(deps: MemoryDeps): TaskHandler {
  const now = deps.now ?? (() => new Date());
  return async (job) => {
    const parent = job.parentJobId === null ? undefined : deps.store.getJob(job.parentJobId);
    if (parent?.linkedinUrl == null) return { ok: true }; // nothing to attach memories to
    const today = localDate(now(), deps.timeZone);
    const res = await deps.runner.extractMemory({ message: parent.query, today });
    if (!res.ok) return { ok: false, failure: res.failure };
    const extraction = parseExtraction(res.value);
    if (!extraction) {
      console.error(`job ${String(job.id)}: extraction reply did not match the schema; nothing saved`);
      return { ok: false, failure: "error" };
    }
    const event = currentEvent(deps.store, now());
    if (isEmpty(extraction) && !event) return { ok: true }; // nothing worth a message
    const person = personFor(deps.people, { ...parent, linkedinUrl: parent.linkedinUrl });
    const applied = applyExtraction(deps.db, deps.people, { jobId: job.id, personId: person.id, extraction, today, currentEvent: event });
    deps.onPromises?.(person, applied.promises);
    await deps.sender.send(savedReply(person.name, applied, job.id, job.lang));
    return { ok: true };
  };
}

const SAVED: Record<Lang, { saved: (who: string) => string; met: (e: string) => string; talked: string; promised: string; undo: string }> = {
  en: { saved: (w) => `Saved ${w}`, met: (e) => `met at ${e}`, talked: "talked about", promised: "promised", undo: "Undo" },
  fr: { saved: (w) => `Enregistré ${w}`, met: (e) => `rencontré à ${e}`, talked: "sujets", promised: "promis", undo: "Annuler" },
};

/** "Saved Jane Doe: met at Toronto JS; talked about Rust; promised: send my repo", with an Undo button. */
export function savedReply(name: string, applied: Applied, jobId: number, lang: Lang): Reply {
  const t = SAVED[lang];
  const parts = [
    ...(applied.eventName ? [t.met(applied.eventName)] : []),
    ...(applied.talkedAbout.length ? [`${t.talked} ${applied.talkedAbout.join(", ")}`] : []),
    ...(applied.promises.length ? [`${t.promised}: ${applied.promises.map((p) => p.text).join("; ")}`] : []),
  ];
  return {
    text: `${t.saved(name || "?")}${parts.length ? `: ${parts.join("; ")}` : ""}`,
    urgent: false,
    buttons: [{ label: t.undo, data: `undo:${String(jobId)}` }],
  };
}
