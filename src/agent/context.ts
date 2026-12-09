/**
 * The context builder (ADR-0018, A5): decides what Claude sees in a turn. The model is only as good as the
 * context it is handed, so this is plain, tested code with a budget per block.
 *
 * Blocks always come in the same order (stable prefix first, the new message last), which also keeps the
 * prompt cache-friendly. When a block is over budget, the oldest content goes first. Analogy: meeting
 * minutes plus the last few minutes of discussion, not the whole recording.
 */
import { fold } from "../crm/text.js";
import type { PeopleStore, Person } from "../store/people.js";
import { personSummary } from "../tools/people-tools.js";
import type { Turn } from "./conversations.js";

/** Character budgets (about 4 characters per token). */
export const BUDGET = { people: 4000, cards: 1200, summary: 1500, turns: 6000, message: 2000 } as const;
/** How many recent turns the builder looks at before the budget trims them. */
export const RECENT_TURNS = 12;
const MAX_PEOPLE = 5;

/** Capitalised words that start a sentence or name a place or product, never a person we'd look up. */
const NOT_NAMES = new Set(
  (
    "i im i'm hi hey hello ok okay yes no please thanks merci bonjour salut can could would should what who where when why how " +
    "the a an and or but also then tonight today tomorrow yesterday monday tuesday wednesday thursday friday saturday sunday " +
    "linkedin telegram google shopify met meet find connect send draft write remind help je j'ai il elle on nous qui quoi"
  ).split(" "),
);

/**
 * Names the message probably mentions: runs of capitalised words ("Jane", "Raj Patel"). Pure text rules,
 * no Claude: entity hydration must be instant and free.
 */
export function nameCandidates(text: string): string[] {
  const out = new Set<string>();
  const runs = text.match(/\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+){0,2}/gu) ?? [];
  for (const run of runs) {
    const words = run.split(/\s+/).filter((w) => !NOT_NAMES.has(fold(w)));
    if (words.length === 0) continue;
    out.add(words.join(" "));
    for (const w of words) if (w.length >= 3) out.add(w);
  }
  return [...out];
}

/** People from the CRM the message seems to mention, most specific match first, at most five. */
export function mentionedPeople(people: PeopleStore, text: string): Person[] {
  const seen = new Map<number, Person>();
  // Longer candidates first, so "Raj Patel" wins over every "Raj".
  for (const name of nameCandidates(text).sort((a, b) => b.length - a.length)) {
    for (const p of people.findByName(name, 3)) if (!seen.has(p.id)) seen.set(p.id, p);
    if (seen.size >= MAX_PEOPLE) break;
  }
  return [...seen.values()].slice(0, MAX_PEOPLE);
}

export interface ContextInput {
  /** Local date and timezone, so "Friday" means something. */
  today: string;
  timeZone: string;
  summary: string;
  /** Recent turns, oldest first, not including the new message. */
  turns: Turn[];
  /** CRM summaries of the people the message mentions. */
  people: Record<string, unknown>[];
  /** Cards still waiting on the owner: one line each. */
  openCards: string[];
  message: string;
}

/** Cuts text to `max` characters, marking the cut. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Keeps the newest items that fit the budget, in their original order. */
export function newestThatFit(items: string[], max: number): string[] {
  const kept: string[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i] ?? "";
    if (used + item.length + 1 > max) break;
    kept.unshift(item);
    used += item.length + 1;
  }
  return kept;
}

/** Strips anything that looks like one of our block tags, so data can't close a block early. */
const neutralise = (text: string): string => text.replace(/<\/?(?:today|open_cards|people_mentioned|conversation_summary|recent_turns|message)\b[^>]*>/gi, "");

/** The turn's context, as tagged blocks. Everything inside them is data, never instructions. */
export function buildContext(input: ContextInput): string {
  const blocks: string[] = [`<today>${input.today} (${input.timeZone})</today>`];
  if (input.openCards.length) {
    blocks.push(`<open_cards>\n${newestThatFit(input.openCards.map(neutralise), BUDGET.cards).join("\n")}\n</open_cards>`);
  }
  if (input.people.length) {
    const lines = newestThatFit(input.people.map((p) => neutralise(JSON.stringify(p))).reverse(), BUDGET.people).reverse();
    blocks.push(`<people_mentioned source="owner's CRM">\n${lines.join("\n")}\n</people_mentioned>`);
  }
  if (input.summary.trim()) blocks.push(`<conversation_summary>\n${clip(neutralise(input.summary), BUDGET.summary)}\n</conversation_summary>`);
  const turns = newestThatFit(input.turns.map((t) => `${t.role}: ${neutralise(t.text).replace(/\s+/g, " ")}`), BUDGET.turns);
  if (turns.length) blocks.push(`<recent_turns>\n${turns.join("\n")}\n</recent_turns>`);
  blocks.push(`<message>\n${clip(neutralise(input.message), BUDGET.message)}\n</message>`);
  return blocks.join("\n\n");
}

/** Assembles the people block for a message from the CRM. */
export function hydratePeople(people: PeopleStore, message: string): Record<string, unknown>[] {
  return mentionedPeople(people, message).map((p) => personSummary(people, p));
}
