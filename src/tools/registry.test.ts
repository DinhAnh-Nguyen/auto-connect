import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { createBridge } from "./bridge.js";
import { peopleTools } from "./people-tools.js";
import { createRegistry, defineTool, registryHost, ToolError, type ToolContext } from "./registry.js";

const ctx: ToolContext = { turnId: 1, lang: "en", now: new Date("2026-12-09T12:00:00Z"), ownerText: "" };

const echo = defineTool({
  name: "echo",
  description: "echoes",
  effect: "read_local",
  input: z.object({ text: z.string().min(1).max(10) }),
  run: ({ text }) => text.toUpperCase(),
});
const refuse = defineTool({ name: "refuse", description: "", effect: "propose_external", input: z.object({}), run: () => { throw new ToolError("denied: cap reached"); } });
const crash = defineTool({ name: "crash", description: "", effect: "write_local", input: z.object({}), run: () => { throw new Error("db locked"); } });

describe("registry", () => {
  const logs: string[] = [];
  const reg = createRegistry([echo, refuse, crash], (l) => logs.push(l));

  it("validates input before running, and reports why", async () => {
    expect(await reg.run("echo", { text: "hi" }, ctx)).toEqual({ text: "HI", isError: false });
    const bad = await reg.run("echo", { text: "much too long text" }, ctx);
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Invalid input for echo: text/);
    expect((await reg.run("echo", "not an object", ctx)).isError).toBe(true);
  });

  it("never throws: unknown tools, refusals and crashes become error results", async () => {
    expect(await reg.run("nope", {}, ctx)).toEqual({ text: "Unknown tool nope.", isError: true });
    expect(await reg.run("refuse", {}, ctx)).toEqual({ text: "denied: cap reached", isError: true });
    expect(await reg.run("crash", {}, ctx)).toEqual({ text: "crash failed. Carry on without it.", isError: true });
    expect(logs.join()).toContain("db locked"); // the real cause goes to the log, not to Claude
  });

  it("groups tools by side-effect class", () => {
    expect(reg.namesFor(["read_local"])).toEqual(["echo"]);
    expect(reg.namesFor(["read_local", "propose_external"])).toEqual(["echo", "refuse"]);
  });

  it("gives Claude a plain JSON schema", () => {
    expect(reg.infos(["echo"])).toEqual([
      {
        name: "echo",
        description: "echoes",
        inputSchema: { type: "object", properties: { text: { type: "string", minLength: 1, maxLength: 10 } }, required: ["text"], additionalProperties: false },
      },
    ]);
  });

  it("refuses bad or duplicate names at startup", () => {
    expect(() => createRegistry([echo, echo])).toThrow(/duplicate/);
    expect(() => createRegistry([{ ...echo, name: "Bad-Name" }])).toThrow(/bad tool name/);
  });

  it("only lists and runs a turn's granted tools through the bridge", async () => {
    const bridge = createBridge(registryHost(reg, () => ctx));
    const t = bridge.grant(1, reg.namesFor(["read_local"]));
    expect((await bridge.handle(t, "/list", {})).body).toMatchObject({ tools: [{ name: "echo" }] });
    expect((await bridge.handle(t, "/call", { name: "refuse", arguments: {} })).body).toMatchObject({ isError: true, text: expect.stringContaining("not available") as string });
  });
});

describe("people tools", () => {
  function setup() {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    const people = openPeopleStore(db, () => new Date("2026-12-08T15:00:00Z"));
    const jane = people.upsertPerson({ linkedinUrl: "https://www.linkedin.com/in/jane-doe/", name: "Jane Doe", company: "Shopify", title: "PM", source: "bot" });
    const ev = people.findOrCreateEvent("Toronto JS", "2026-12-08");
    const enc = people.addEncounter({ personId: jane.id, eventId: ev.id, metOn: "2026-12-08" });
    people.addNote({ personId: jane.id, encounterId: enc, kind: "promise", body: "send her my Rust repo" });
    return { people, reg: createRegistry(peopleTools(people)), jane };
  }

  it("recall_person returns the person, the event and the notes, labelled as the CRM", async () => {
    const { reg } = setup();
    const r = await reg.run("recall_person", { query: "jane" }, ctx);
    const data = JSON.parse(r.text) as { source: string; people: { name: string; met: unknown[]; notes: { body: string }[] }[] };
    expect(data.source).toBe("owner's CRM");
    expect(data.people[0]).toMatchObject({ name: "Jane Doe", company: "Shopify", connectionState: "none", met: [{ eventName: "Toronto JS" }] });
    expect(data.people[0]?.notes[0]?.body).toBe("send her my Rust repo");
  });

  it("recall_person finds people by a topic in the notes and says when there's nobody", async () => {
    const { reg } = setup();
    expect(JSON.parse((await reg.run("recall_person", { query: "rust" }, ctx)).text)).toMatchObject({ people: [{ name: "Jane Doe" }] });
    expect(JSON.parse((await reg.run("recall_person", { query: "zzz" }, ctx)).text)).toMatchObject({ people: [] });
  });

  it("person_details, search_notes and people_met_at", async () => {
    const { reg, jane } = setup();
    expect(JSON.parse((await reg.run("person_details", { personId: jane.id }, ctx)).text)).toMatchObject({ person: { name: "Jane Doe" } });
    expect(await reg.run("person_details", { personId: 999 }, ctx)).toEqual({ text: "No person with id 999.", isError: true });
    expect(JSON.parse((await reg.run("search_notes", { query: "repo" }, ctx)).text)).toMatchObject({ notes: [{ person: "Jane Doe", kind: "promise" }] });
    expect(JSON.parse((await reg.run("people_met_at", { event: "toronto" }, ctx)).text)).toMatchObject({ found: true, people: [{ name: "Jane Doe" }] });
    expect(JSON.parse((await reg.run("people_met_at", { event: "rustconf" }, ctx)).text)).toMatchObject({ found: false });
  });

  it("every people tool is read_local", () => {
    const { reg } = setup();
    expect(reg.tools.every((t) => t.effect === "read_local")).toBe(true);
  });
});
