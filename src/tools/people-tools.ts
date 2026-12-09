/**
 * Read-only CRM tools (ADR-0018, A1): adapters over the existing PeopleStore and recall code, so the
 * agent sees exactly what /who sees. Answers are JSON with a `source` field, so Claude can tell the
 * owner's own notes apart from anything it found on the web.
 */
import { z } from "zod";
import { lookup } from "../crm/recall.js";
import type { PeopleStore, Person } from "../store/people.js";
import { defineTool, ToolError, type Tool } from "./registry.js";

/** At most this many people per answer: enough to choose from, small enough for the context. */
const MAX_PEOPLE = 5;
const MAX_NOTES = 8;

const Query = z.string().trim().min(1).max(120);

/** One person as the agent sees them: who, the invite state, where we met, and what the notes say. */
export function personSummary(people: PeopleStore, p: Person): Record<string, unknown> {
  return {
    personId: p.id,
    name: p.name,
    title: p.title,
    company: p.company,
    linkedinUrl: p.linkedinUrl,
    connectionState: p.connectionState,
    met: people.encountersFor(p.id).slice(0, 3),
    notes: people.notesFor(p.id).slice(0, MAX_NOTES).map((n) => ({ kind: n.kind, body: n.body, on: n.createdAt.slice(0, 10) })),
  };
}

const answer = (data: Record<string, unknown>): string => JSON.stringify({ source: "owner's CRM", ...data });

export function peopleTools(people: PeopleStore): Tool[] {
  return [
    defineTool({
      name: "recall_person",
      description:
        "Look up people the owner already knows, by name, company, event or a topic in their notes. Always try this " +
        "before searching the web. Returns up to 5 people with their invite state, where they met and their notes.",
      effect: "read_local",
      input: z.object({ query: Query.describe("A name, company, event or topic, e.g. 'Jane Doe' or 'Rust'") }),
      run({ query }) {
        const found = lookup(people, query, MAX_PEOPLE);
        if (found.kind === "none") return answer({ query, people: [] });
        const list = found.people.slice(0, MAX_PEOPLE).map((p) => personSummary(people, p));
        return found.kind === "event"
          ? answer({ query, event: { name: found.event.name, heldOn: found.event.heldOn }, people: list })
          : answer({ query, people: list });
      },
    }),
    defineTool({
      name: "person_details",
      description: "Everything the CRM has on one person, by the personId another tool returned.",
      effect: "read_local",
      input: z.object({ personId: z.number().int().positive() }),
      run({ personId }) {
        const p = people.getPerson(personId);
        if (!p) throw new ToolError(`No person with id ${String(personId)}.`);
        return answer({ person: personSummary(people, p) });
      },
    }),
    defineTool({
      name: "search_notes",
      description: "Full-text search over every note the owner saved. Each word must appear (prefix match).",
      effect: "read_local",
      input: z.object({ query: Query }),
      run({ query }) {
        const notes = people.searchNotes(query, 10).map((n) => ({
          personId: n.personId,
          person: people.getPerson(n.personId)?.name ?? "?",
          kind: n.kind,
          body: n.body,
          on: n.createdAt.slice(0, 10),
        }));
        return answer({ query, notes });
      },
    }),
    defineTool({
      name: "people_met_at",
      description: "Who the owner met at an event, by the event's name (partial names work).",
      effect: "read_local",
      input: z.object({ event: Query }),
      run({ event }) {
        const [e] = people.findEvents(event, 1);
        if (!e) return answer({ event, found: false, people: [] });
        return answer({ event: e.name, heldOn: e.heldOn, found: true, people: people.peopleMetAt(e.id).map((p) => personSummary(people, p)) });
      },
    }),
  ];
}
