/**
 * Scenario tests for the agent turn, with a scripted fake "Claude": it reads the per-turn MCP config, calls
 * tools over the real bridge exactly as the proxy would, and returns a final answer. This tests the plumbing
 * (grants, tools, policy, cards, memory), not the model's judgement; the A10 evals do that.
 */
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createChannel } from "../channel/channel.js";
import type { Reply, Sender } from "../channel/types.js";
import { renderCard } from "../proposals/cards.js";
import { createProposalService } from "../proposals/service.js";
import { openProposals } from "../proposals/store.js";
import type { RunnerResult } from "../runner/types.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore, type Job } from "../store/store.js";
import { peopleTools } from "../tools/people-tools.js";
import { proposeTools } from "../tools/propose-tools.js";
import { createRegistry } from "../tools/registry.js";
import type { AgentInvocation } from "./claude-agent.js";
import { openConversations } from "./conversations.js";
import { httpBackend, type ToolBackend } from "./mcp-server.js";
import { createAgent, parseAgentOutput, type Agent } from "./turn.js";

const JANE = "https://www.linkedin.com/in/jane-doe/";
const STRONG = { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true };
const WEAK = { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false };

type Script = (tools: ToolBackend, inv: AgentInvocation) => Promise<RunnerResult<string>>;

const answer = (reply: string, extra: Record<string, unknown> = {}): RunnerResult<string> => ({ ok: true, value: JSON.stringify({ reply, summary: `S: ${reply}`, ...extra }) });

const agents: Agent[] = [];
afterEach(async () => {
  for (const a of agents.splice(0)) await a.bridge.close();
});

function setup(script: Script) {
  const clock = { now: new Date("2026-12-09T23:00:00Z") };
  const now = () => clock.now;
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const store = openStore({ path: ":memory:", db, now, timeZone: "America/Toronto" });
  const people = openPeopleStore(db, now);
  const proposals = openProposals(db, now);
  const conversations = openConversations(db, now);
  const sent: Reply[] = [];
  const sender: Sender = { send: (r) => { sent.push(r); return Promise.resolve(); } };
  const proposalService = createProposalService({ proposals, people, store, sender, mode: "handoff", threshold: 0.85, dailyCap: 5, timeZone: "America/Toronto", now });
  const registry = createRegistry([...peopleTools(people), ...proposeTools(proposalService)]);
  const invocations: AgentInvocation[] = [];
  const agent = createAgent({
    store, people, proposals, proposalService, conversations, registry, sender, timeZone: "America/Toronto", now,
    template: "RULES\n{{CONTEXT}}",
    invoke: async (inv) => {
      invocations.push(inv);
      const cfg = JSON.parse(readFileSync(inv.mcpConfigPath, "utf8")) as { mcpServers: { ac: { env: { AC_BRIDGE_URL: string; AC_TURN_TOKEN: string } } } };
      return script(httpBackend(cfg.mcpServers.ac.env.AC_BRIDGE_URL, cfg.mcpServers.ac.env.AC_TURN_TOKEN), inv);
    },
  });
  agents.push(agent);
  const channel = createChannel({ store, sender, ownerChatId: "42", dailyCap: 5, searchCap: 0, proposals: proposalService, agent, crm: {
    handleText: (intent, text) => { sent.push({ text: `crm:${intent}:${text}`, urgent: false, buttons: [] }); return Promise.resolve(); },
    handleCommand: () => Promise.resolve(false),
    handleTap: () => Promise.resolve(false),
  } });
  /** Runs every queued agent job, like the worker would. */
  const runAgentJobs = async (): Promise<void> => {
    for (;;) {
      const job = store.nextJob();
      if (!job) return;
      if (job.kind !== "agent") throw new Error(`unexpected ${job.kind} job`);
      store.setStatus(job.id, "running");
      const out = await agent.task(store.getJob(job.id) as Job);
      store.setStatus(job.id, out.ok ? "done" : "error");
    }
  };
  const say = (text: string, id = String(Math.random())) => channel.handleMessage({ chatId: "42", text, messageId: id });
  return { db, store, people, proposals, conversations, sent, agent, channel, runAgentJobs, say, invocations, clock };
}

const texts = (sent: Reply[]) => sent.map((r) => r.text);

describe("agent turn: event capture", () => {
  it("checks the CRM, proposes an invite for the new person, replies, then shows the card", async () => {
    const seen: string[] = [];
    const t = setup(async (tools) => {
      seen.push(...(await tools.list()).map((x) => x.name));
      const raj = await tools.call("recall_person", { query: "Raj" });
      expect(raj.text).toContain("Raj Patel");
      const card = await tools.call("propose_connect", { name: "Jane Doe", linkedinUrl: "linkedin.com/in/Jane-Doe", company: "Shopify", note: "Great chatting at Toronto JS!", rubric: STRONG });
      expect(card).toMatchObject({ isError: false });
      return answer("Raj is already in your CRM (RustConf, March). I've prepared an invite for Jane.");
    });
    t.people.upsertPerson({ name: "Raj Patel", source: "manual" });
    await t.say("met Jane from Shopify and Raj at Toronto JS tonight");
    expect(texts(t.sent)).toEqual(["On it, thinking… I'll reply in a minute or two."]);
    await t.runAgentJobs();
    expect(texts(t.sent).slice(1)).toEqual([
      "Raj is already in your CRM (RustConf, March). I've prepared an invite for Jane.",
      "Invite Jane Doe on LinkedIn\nNote: “Great chatting at Toronto JS!”\n\nSend it yourself in LinkedIn, then tap Done.",
    ]);
    expect(t.sent.at(-1)?.buttons.find((b) => b.url)?.url).toBe(JANE);
    // The turn sees our read tools and the propose tools, nothing else.
    expect(seen.sort()).toEqual(["people_met_at", "person_details", "propose_connect", "propose_message", "propose_post", "recall_person", "search_notes"]);
    // Memory: the owner turn, the agent turn and the summary.
    const conv = t.conversations.forChat("42");
    expect(t.conversations.recent(conv.id, 5).map((x) => x.role)).toEqual(["owner", "agent"]);
    expect(t.conversations.get(conv.id)?.summary).toMatch(/^S: Raj/);
  });

  it("puts the CRM's people and the history in the prompt, and allows web search", async () => {
    const t = setup(() => Promise.resolve(answer("ok")));
    t.people.upsertPerson({ name: "Raj Patel", company: "Mozilla", source: "manual" });
    await t.say("brief me on Raj Patel before our coffee tomorrow");
    await t.runAgentJobs();
    const inv = t.invocations[0];
    expect(inv?.web).toBe(true);
    expect(inv?.prompt).toMatch(/^RULES\n<today>2026-12-09 \(America\/Toronto\)<\/today>/);
    expect(inv?.prompt).toContain('"name":"Raj Patel","title":null,"company":"Mozilla"');
    expect(inv?.prompt).toContain("<message>\nbrief me on Raj Patel before our coffee tomorrow\n</message>");
  });
});

describe("agent turn: safety", () => {
  it("an unsure match is refused by policy, so the agent asks; a quick answer starts the next turn", async () => {
    let refusal = "";
    const t = setup(async (tools) => {
      const r = await tools.call("propose_connect", { name: "Jane", linkedinUrl: JANE, rubric: WEAK });
      refusal = r.text;
      return answer("I found a Jane Doe but I'm not sure it's her. Which company?", { ask: { options: ["Shopify", "Stripe"] } });
    });
    await t.say("I met a Jane at the meetup, can you look for her");
    await t.runAgentJobs();
    expect(refusal).toMatch(/^Refused \(low_confidence\)/);
    const reply = t.sent.at(-1);
    expect(reply?.buttons.map((b) => b.label)).toEqual(["Shopify", "Stripe"]);
    expect(t.proposals.openCards(5)).toEqual([]);
    await t.channel.handleTap({ chatId: "42", data: reply?.buttons[0]?.data ?? "" });
    expect(t.store.nextJob()?.kind).toBe("agent");
    const conv = t.conversations.forChat("42");
    expect(t.conversations.lastTurn(conv.id)).toMatchObject({ role: "owner", text: "Shopify" });
    // A second tap on the same, now answered, question does nothing.
    await t.channel.handleTap({ chatId: "42", data: reply?.buttons[1]?.data ?? "" });
    expect(t.conversations.lastTurn(conv.id)?.text).toBe("Shopify");
  });

  it("a commercial pitch is refused (CASL) and a foreign link is refused", async () => {
    const results: string[] = [];
    const t = setup(async (tools) => {
      results.push((await tools.call("propose_post", { text: "Hire my studio!", purpose: "commercial" })).text);
      results.push((await tools.call("propose_post", { text: "We won! https://evil.example.io", purpose: "personal" })).text);
      results.push((await tools.call("propose_post", { text: "We won! github.com/mark/rusty", purpose: "personal" })).text);
      return answer("Here's a post.");
    });
    await t.say("write a post about winning the hackathon, link github.com/mark/rusty");
    await t.runAgentJobs();
    expect(results[0]).toMatch(/^Refused \(commercial\).*CASL/);
    expect(results[1]).toMatch(/^Refused \(foreign_link\)/);
    expect(JSON.parse(results[2] ?? "{}")).toMatchObject({ status: "ready" });
    expect(t.sent.at(-1)?.text).toContain("Post for LinkedIn:");
  });

  it("an owner-pasted profile counts as the owner's pick; Claude can't claim it otherwise", async () => {
    const t = setup(async (tools) => {
      await tools.call("propose_connect", { name: "Jane Doe", linkedinUrl: JANE, rubric: WEAK });
      return answer("Prepared.");
    });
    await t.say("met Jane Doe and Raj Patel tonight, her profile is https://www.linkedin.com/in/jane-doe/");
    await t.runAgentJobs();
    expect(t.proposals.openCards(5)).toMatchObject([{ ownerPicked: true }]);
  });

  it("malformed output withdraws the turn's cards and changes nothing else", async () => {
    const t = setup(async (tools) => {
      await tools.call("propose_connect", { name: "Jane Doe", linkedinUrl: JANE, rubric: STRONG });
      return { ok: true, value: "Sure! I invited Jane." };
    });
    await t.say("invite Jane Doe from Shopify and Bo Chen");
    await t.runAgentJobs();
    expect(texts(t.sent).at(-1)).toBe("I got confused there. Could you rephrase?");
    expect(t.proposals.openCards(5)).toEqual([]);
  });

  it("a rate limit says so once, withdraws the cards and hands the retry to the worker", async () => {
    const t = setup(async (tools) => {
      await tools.call("propose_connect", { name: "Jane Doe", linkedinUrl: JANE, rubric: STRONG });
      return { ok: false, failure: "rate_limit" };
    });
    await t.say("who should I catch up with before the hackathon?");
    const job = t.store.nextJob() as Job;
    expect(await t.agent.task(job)).toEqual({ ok: false, failure: "rate_limit" });
    expect(texts(t.sent).at(-1)).toMatch(/try again in about 15 minutes/);
    expect(t.proposals.openCards(5)).toEqual([]);
  });

  it("revising a card replaces it", async () => {
    let first = 0;
    const t = setup(async (tools) => {
      if (first === 0) {
        first = (JSON.parse((await tools.call("propose_connect", { name: "Jane Doe", linkedinUrl: JANE, note: "Hi Jane, it was really great to meet you at the Toronto JS meetup tonight!", rubric: STRONG })).text) as { proposalId: number }).proposalId;
        return answer("Prepared.");
      }
      await tools.call("propose_connect", { name: "Jane Doe", linkedinUrl: JANE, note: "Great meeting you at Toronto JS!", rubric: STRONG, replacesProposalId: first });
      return answer("Shorter now.");
    });
    await t.say("invite Jane Doe from Shopify and Bo");
    await t.runAgentJobs();
    await t.say("make the note shorter");
    await t.runAgentJobs();
    expect(t.proposals.get(first)?.status).toBe("superseded");
    expect(t.proposals.openCards(5)).toMatchObject([{ text: "Great meeting you at Toronto JS!" }]);
    expect(t.invocations[1]?.prompt).toContain(`#${String(first)} connect Jane Doe`);
  });
});

describe("routing", () => {
  const quiet = () => Promise.resolve(answer("ok"));

  it("open-ended messages and multi-person requests go to the agent; clear ones keep their fast paths", async () => {
    const t = setup(quiet);
    await t.say("who should I catch up with before the hackathon?", "1");
    await t.say("connect me with Jane Doe from Shopify and Raj Patel", "2");
    await t.say("connect me with Jane Doe from Shopify", "3");
    await t.say("what did I talk about with Raj?", "4");
    const kinds = (t.db.prepare("SELECT kind FROM jobs ORDER BY id").all() as { kind: string }[]).map((r) => r.kind);
    expect(kinds).toEqual(["agent", "agent", "connect"]);
    expect(texts(t.sent)).toContain("crm:recall:what did I talk about with Raj?");
  });

  it("a short follow-up right after the agent's reply goes to the agent", async () => {
    const t = setup(quiet);
    await t.say("who should I catch up with before the hackathon?", "1");
    await t.runAgentJobs();
    await t.say("shorter", "2");
    expect(t.store.nextJob()?.kind).toBe("agent");
    // Half an hour after the agent's last reply, "thanks" is just too short to mean anything.
    await t.runAgentJobs();
    t.clock.now = new Date(t.clock.now.getTime() + 31 * 60_000);
    const before = t.sent.length;
    await t.say("thanks", "3");
    expect(t.store.nextJob()).toBeUndefined();
    expect(t.sent.length).toBe(before + 1);
  });

  it("a redelivered message starts one turn", async () => {
    const t = setup(quiet);
    await t.say("who should I catch up with before the hackathon?", "7");
    await t.say("who should I catch up with before the hackathon?", "7");
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n).toBe(1);
  });

  it("/agent off brings back the Look up / Connect question; /ask still forces a turn", async () => {
    const t = setup(quiet);
    await t.say("/agent off");
    expect(texts(t.sent).at(-1)).toMatch(/^The assistant is off/);
    await t.say("who should I catch up with before the hackathon?");
    expect(t.sent.at(-1)?.buttons.map((b) => b.label)).toEqual(["Look up", "Connect"]);
    await t.say("/ask who should I catch up with?");
    expect(t.store.nextJob()?.kind).toBe("agent");
    await t.say("/agent on");
    expect(texts(t.sent).at(-1)).toMatch(/^The assistant is on/);
  });
});

describe("parseAgentOutput", () => {
  it("accepts the contract, with or without prose around it", () => {
    expect(parseAgentOutput('Here you go: {"reply":"hi","summary":"s"}')).toEqual({ reply: "hi", summary: "s" });
    expect(parseAgentOutput('{"reply":"hi"}')).toEqual({ reply: "hi", summary: "" });
  });

  it("rejects anything else", () => {
    expect(parseAgentOutput("I invited Jane.")).toBeNull();
    expect(parseAgentOutput('{"reply":""}')).toBeNull();
    expect(parseAgentOutput('{"reply":"x","ask":{"options":["a","b","c","d"]}}')).toBeNull();
  });
});

describe("cards", () => {
  it("renderCard is what the agent sends", () => {
    expect(typeof renderCard).toBe("function");
  });
});
