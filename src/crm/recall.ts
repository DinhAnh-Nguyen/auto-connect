import type { CrmEvent, Note, PeopleStore, Person } from "../store/people.js";
import type { Lang } from "../store/store.js";
import { fold } from "./text.js";

/**
 * Recall (ADR-0016, C8): plain SQL and FTS5 lookups with a template answer. No Claude here: a recall
 * answer is a claim about the owner's past, and a template can't invent one.
 */

/** Words around the subject of a recall question, in both languages, folded (no accents). Dropped before looking up. */
const STOP = new Set(
  (
    "hi hey hello yo ok okay please pls plz bonjour salut coucou svp stp " +
    "what whats who whos where when how did do does have had i we me my the a an about with from at on of for to is was " +
    "talk talked say said meet met know remember remind tell more anything any note notes find out look up recap again " +
    "guy person that this anyone someone " +
    "qu quest est ce que qui quoi ai je j on a au aux avec de du des d le la les l sur pour dit parle discute " +
    "rencontre rencontree sais rappelle moi dis comme pris c gars personne quelqu un une"
  ).split(" "),
);

/** The subject of a recall message: "what did I talk about with Raj?" -> "raj". Folded; empty when nothing is left. */
export function subjectOf(text: string): string {
  return fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0 && !STOP.has(w))
    .join(" ");
}

export type Lookup =
  | { kind: "none"; subject: string }
  | { kind: "people"; people: Person[] }
  | { kind: "event"; event: CrmEvent; people: Person[] };

/** Most specific first: a name, then an event, then any word of a name, then what the notes say. */
export function lookup(people: PeopleStore, rawSubject: string, limit = 4): Lookup {
  const subject = fold(rawSubject);
  if (!subject) return { kind: "none", subject };
  const byName = people.findByName(subject, limit);
  if (byName.length) return { kind: "people", people: byName };

  const [event] = people.findEvents(subject, 1);
  if (event) return { kind: "event", event, people: people.peopleMetAt(event.id) };

  const words = subject.split(" ").filter((w) => w.length >= 3);
  const seen = new Map<number, Person>();
  for (const w of words) for (const p of people.findByName(w, limit)) seen.set(p.id, p);
  if (seen.size) return { kind: "people", people: [...seen.values()].slice(0, limit) };

  const byCompany = people.findByCompany(subject, limit);
  if (byCompany.length) return { kind: "people", people: byCompany };

  const fromNotes = new Map<number, Person>();
  for (const n of people.searchNotes(subject, 20)) {
    const p = people.getPerson(n.personId);
    if (p) fromNotes.set(p.id, p);
  }
  return fromNotes.size ? { kind: "people", people: [...fromNotes.values()].slice(0, limit) } : { kind: "none", subject };
}

const T = {
  en: {
    met: "Met",
    talked: "Talked about",
    promised: "Promised",
    facts: "Notes",
    state: { none: "not invited", invited: "invite pending", connected: "connected", stale: "invite pending for a while", withdrawn: "invite withdrawn" },
    nobody: (s: string) => `I don't have anyone matching "${s}" yet.`,
    which: "A few people match. Which one?",
    tooMany: "Lots of people match. Can you add a detail, like their company or where you met?",
    atEvent: (e: string, d: string, names: string) => `At ${e} (${d}) you met: ${names}.`,
    nobodyAtEvent: (e: string) => `I have ${e} but nobody saved from it.`,
    remember: "Remember someone new",
  },
  fr: {
    met: "Rencontre",
    talked: "Sujets",
    promised: "Promis",
    facts: "Notes",
    state: { none: "pas invité", invited: "invitation en attente", connected: "connecté", stale: "invitation en attente depuis un moment", withdrawn: "invitation retirée" },
    nobody: (s: string) => `Je n'ai encore personne qui corresponde à « ${s} ».`,
    which: "Plusieurs personnes correspondent. Laquelle ?",
    tooMany: "Beaucoup de personnes correspondent. Pouvez-vous ajouter un détail, comme l'entreprise ou le lieu de rencontre ?",
    atEvent: (e: string, d: string, names: string) => `À ${e} (${d}), vous avez rencontré : ${names}.`,
    nobodyAtEvent: (e: string) => `J'ai ${e}, mais personne d'enregistré.`,
    remember: "Retenir quelqu'un de nouveau",
  },
} as const;

export const recallText = T;

/** One person's card: who, the state of the invite, where we met, and what the notes say. */
export function personCard(person: Person, encounters: { metOn: string; eventName: string | null }[], notes: Note[], lang: Lang): string {
  const t = T[lang];
  const about = [person.title, person.company].filter(Boolean).join(", ");
  const lines = [`${person.name || "?"}${about ? ` (${about})` : ""}: ${t.state[person.connectionState]}`];
  if (person.linkedinUrl) lines.push(person.linkedinUrl);
  if (encounters.length) lines.push(`${t.met}: ${encounters.slice(0, 3).map((e) => (e.eventName ? `${e.eventName}, ${e.metOn}` : e.metOn)).join("; ")}`);
  const of = (kind: Note["kind"]): string[] => notes.filter((n) => n.kind === kind).map((n) => n.body);
  const groups: [string, string[]][] = [[t.talked, of("talk")], [t.promised, of("promise")], [t.facts, of("fact")]];
  for (const [label, items] of groups) if (items.length) lines.push(`${label}: ${items.slice(0, 8).join("; ")}`);
  return lines.join("\n");
}
