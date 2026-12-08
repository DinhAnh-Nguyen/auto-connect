import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { CrmChat } from "../channel/channel.js";
import type { Button, Reply, Sender } from "../channel/types.js";
import type { PeopleStore, Person } from "../store/people.js";
import type { Lang, Store } from "../store/store.js";
import { undoExtraction } from "./extract.js";
import { setCurrentEvent } from "./memory.js";
import { lookup, personCard, recallText, subjectOf, type Lookup } from "./recall.js";

/** The longest note we keep. A note is a reminder to yourself, not a document. */
export const NOTE_MAX = 500;
/** Telegram drops callback data over 64 bytes; ids keep every button far below that. */
export const CALLBACK_MAX = 64;

const PENDING_NOTE_KEY = "crm.pending_note";
const PendingNoteSchema = z.object({ name: z.string(), body: z.string().min(1).max(NOTE_MAX), lang: z.enum(["en", "fr"]) });
type PendingNote = z.infer<typeof PendingNoteSchema>;

/** "note for Jane: loves Rust" / "/note Jane: loves Rust" / "retiens que Paul cherche un stage". */
const NOTE_LEAD = new RegExp(
  String.raw`^\W*(?:(?:hi|hey|hello|yo|ok|okay|bonjour|salut|coucou)\b\W*)?(?:(?:please|pls|plz|svp|stp|peux-tu|tu peux)\b\W*)*` +
    String.raw`(?:(?:add|save|write|take|make|ajoute|écris|prends|fais|enregistre|garde)\s+(?:a\s+|une\s+)?note|` +
    String.raw`(?:pense\s+à\s+)?noter?|remember|jot\s+down|retiens|n'oublie\s+pas|souviens-toi)` +
    String.raw`\s*(?:(?:for|on|about|that|this|to self|pour|sur|que|ceci)\b)?\s*:?\s*`,
  "iu",
);

export interface ParsedNote {
  /** Who it's about, when the message says so before a colon ("Jane: loves Rust"). */
  name: string | null;
  body: string;
}

/** Splits a note message into who and what. Without a colon, the whole text is the body and the name is found later. */
export function parseNote(text: string): ParsedNote | null {
  const rest = text.replace(NOTE_LEAD, "").trim();
  if (!rest) return null;
  const colon = /^([^:\n]{1,60}?)\s*[:\-–—]\s+([\s\S]+)$/u.exec(rest);
  if (colon?.[1] && colon[2]) return { name: colon[1].trim(), body: colon[2].trim() };
  // Without a colon we need a name and something to say about them: "Jane" alone is not a note.
  return rest.split(/\s+/).length >= 3 ? { name: null, body: rest } : null;
}

const T = {
  en: {
    saved: (who: string) => `Noted for ${who}.`,
    savedNew: (who: string) => `Noted. ${who} is new to me, so I added them.`,
    noteHow: "Tell me who it's about, like: /note Jane Doe: loves Rust",
    tooLong: `That note is too long; keep it under ${String(NOTE_MAX)} characters.`,
    whichNote: "Who is this note about?",
    whoHow: "Who or what should I look up? For example: /who Jane, or /who Toronto JS",
    metHow: "Which event? For example: /met Toronto JS",
    noEvent: (e: string) => `I don't have an event called "${e}".`,
    eventSet: (e: string) => `Got it: people you add in the next 12 hours were met at ${e}.`,
    eventHow: "Which event are you at? For example: /event Toronto JS",
    undone: "Undone: I removed what I had just saved.",
    nothingToUndo: "There was nothing left to undo.",
    newHow: "Send /note followed by their name and what to remember, like: /note Jane Doe: met at the Shopify booth",
  },
  fr: {
    saved: (who: string) => `Noté pour ${who}.`,
    savedNew: (who: string) => `Noté. Je ne connaissais pas ${who}, je l'ai ajouté.`,
    noteHow: "Dites-moi de qui il s'agit, par exemple : /note Jane Doe : aime Rust",
    tooLong: `Cette note est trop longue ; restez sous ${String(NOTE_MAX)} caractères.`,
    whichNote: "Cette note concerne qui ?",
    whoHow: "Qui ou quoi dois-je chercher ? Par exemple : /who Jane, ou /who Toronto JS",
    metHow: "Quel événement ? Par exemple : /met Toronto JS",
    noEvent: (e: string) => `Je n'ai pas d'événement appelé « ${e} ».`,
    eventSet: (e: string) => `Compris : les personnes ajoutées dans les 12 prochaines heures ont été rencontrées à ${e}.`,
    eventHow: "À quel événement êtes-vous ? Par exemple : /event Toronto JS",
    undone: "Annulé : j'ai retiré ce que je venais d'enregistrer.",
    nothingToUndo: "Il n'y avait plus rien à annuler.",
    newHow: "Envoyez /note suivi du nom et de ce qu'il faut retenir, par exemple : /note Jane Doe : rencontrée au stand Shopify",
  },
} as const;

export interface CrmChatDeps {
  db: DatabaseSync;
  store: Store;
  people: PeopleStore;
  sender: Sender;
  timeZone: string;
  now?: () => Date;
  /** Extra commands and taps (follow-ups, import) layered on by later features. */
  extensions?: CrmChat[];
}

const plain = (text: string, buttons: Button[] = []): Reply => ({ text, urgent: false, buttons });
const label = (p: Person): string => {
  const about = p.company ?? p.title;
  return about ? `${p.name} - ${about}` : p.name || "?";
};

export function createCrmChat(deps: CrmChatDeps): CrmChat {
  const { store, people, sender } = deps;
  const now = deps.now ?? (() => new Date());
  const say = (reply: Reply): Promise<void> => sender.send(reply);

  const showPerson = (p: Person, lang: Lang): Promise<void> =>
    say(plain(personCard(p, people.encountersFor(p.id), people.notesFor(p.id), lang)));

  const answer = async (found: Lookup, lang: Lang): Promise<void> => {
    const t = recallText[lang];
    if (found.kind === "event") {
      const names = found.people.map((p) => p.name || "?").join(", ");
      return say(plain(names ? t.atEvent(found.event.name, found.event.heldOn, names) : t.nobodyAtEvent(found.event.name)));
    }
    if (found.kind === "none") return say(plain(t.nobody(found.subject), [{ label: t.remember, data: "crm:new" }]));
    const [only] = found.people;
    if (found.people.length === 1 && only) return showPerson(only, lang);
    if (found.people.length > 3) return say(plain(t.tooMany));
    return say(plain(t.which, found.people.map((p) => ({ label: label(p), data: `who:${String(p.id)}` }))));
  };

  const recall = async (subject: string, lang: Lang): Promise<void> => {
    if (!subject.trim()) return say(plain(T[lang].whoHow));
    return answer(lookup(people, subject), lang);
  };

  const saveNote = async (personId: number, body: string, lang: Lang, created: boolean): Promise<void> => {
    const p = people.getPerson(personId);
    if (!p) return;
    people.addNote({ personId, kind: "fact", body });
    await say(plain(created ? T[lang].savedNew(p.name) : T[lang].saved(p.name)));
  };

  const note = async (text: string, lang: Lang): Promise<void> => {
    const parsed = parseNote(text);
    if (!parsed) return say(plain(T[lang].noteHow));
    if (parsed.body.length > NOTE_MAX) return say(plain(T[lang].tooLong));
    // With a name: that person, or a new one. Without: whoever the text starts with, if exactly one person fits.
    const candidates = parsed.name !== null ? people.findByName(parsed.name, 4) : people.findByName(firstWords(parsed.body), 4);
    const [only] = candidates;
    if (candidates.length === 1 && only) return saveNote(only.id, parsed.body, lang, false);
    if (candidates.length === 0) {
      if (parsed.name === null) return say(plain(T[lang].noteHow));
      const created = people.upsertPerson({ name: parsed.name, source: "manual" });
      return saveNote(created.id, parsed.body, lang, true);
    }
    // Several fit: keep the note and ask. Only ids go in the buttons.
    store.setMeta(PENDING_NOTE_KEY, JSON.stringify({ name: parsed.name ?? "", body: parsed.body, lang } satisfies PendingNote));
    return say(plain(T[lang].whichNote, candidates.slice(0, 3).map((p) => ({ label: label(p), data: `noteto:${String(p.id)}` }))));
  };

  const pendingNote = (): PendingNote | undefined => {
    const raw = store.getMeta(PENDING_NOTE_KEY);
    if (raw === undefined) return undefined;
    try {
      const parsed = PendingNoteSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  };

  const lastLang = (): Lang => store.lastJob()?.lang ?? "en";

  return {
    async handleDocument(doc, lang) {
      for (const ext of deps.extensions ?? []) {
        if (ext.handleDocument) {
          await ext.handleDocument(doc, lang);
          return;
        }
      }
    },

    async handleText(intent, text, lang) {
      if (intent === "note") return note(text, lang);
      return recall(subjectOf(text), lang);
    },

    async handleCommand(name, args, lang) {
      switch (name) {
        case "who":
        case "qui":
          await recall(args, lang);
          return true;
        case "note":
          await note(args ? `note ${args}` : "", lang);
          return true;
        case "met": {
          if (!args) {
            await say(plain(T[lang].metHow));
            return true;
          }
          const [event] = people.findEvents(args, 1);
          await (event ? answer({ kind: "event", event, people: people.peopleMetAt(event.id) }, lang) : say(plain(T[lang].noEvent(args))));
          return true;
        }
        case "event":
        case "evenement": {
          if (!args) {
            await say(plain(T[lang].eventHow));
            return true;
          }
          const set = setCurrentEvent(store, args.slice(0, 120), now(), deps.timeZone);
          await say(plain(T[lang].eventSet(set.name)));
          return true;
        }
        default:
          for (const ext of deps.extensions ?? []) if (await ext.handleCommand(name, args, lang)) return true;
          return false;
      }
    },

    async handleTap(data) {
      const lang = lastLang();
      const m = /^(undo|who|noteto):(\d{1,12})$/.exec(data);
      if (m) {
        const id = Number(m[2]);
        if (m[1] === "undo") {
          await say(plain(undoExtraction(deps.db, id) ? T[lang].undone : T[lang].nothingToUndo));
        } else if (m[1] === "who") {
          const p = people.getPerson(id);
          if (p) await showPerson(p, lang);
        } else {
          const pending = pendingNote();
          store.setMeta(PENDING_NOTE_KEY, undefined);
          if (pending) await saveNote(id, pending.body, pending.lang, false);
        }
        return true;
      }
      if (data === "crm:new") {
        await say(plain(T[lang].newHow));
        return true;
      }
      for (const ext of deps.extensions ?? []) if (await ext.handleTap(data)) return true;
      return false;
    },
  };
}

/** The first two words, a fair guess at a name: "raj is moving to berlin" -> "raj is"; findByName then tries it. */
function firstWords(text: string): string {
  const [a, b] = text.trim().split(/\s+/);
  return a && b && /^\p{Lu}/u.test(b) ? `${a} ${b}` : (a ?? "");
}
