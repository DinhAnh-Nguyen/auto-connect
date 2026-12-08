import { describe, expect, it } from "vitest";
import type { ScoredCandidate } from "../resolve/index.js";
import { openStore, type Job } from "../store/store.js";
import { createChannel } from "./channel.js";
import { renderReply } from "./replies.js";
import type { Reply, Sender } from "./types.js";

function setup() {
  const store = openStore({ path: ":memory:" });
  const sent: Reply[] = [];
  const sender: Sender = {
    send: (r) => {
      sent.push(r);
      return Promise.resolve();
    },
  };
  const confirms: [number, string][] = [];
  const channel = createChannel({ store, sender, ownerChatId: "42", dailyCap: 5, searchCap: 15 });
  channel.onConfirm = (id, url) => {
    confirms.push([id, url]);
  };
  return { store, sent, channel, confirms };
}

const msg = (text: string, chatId = "42", messageId = "1") => ({ chatId, text, messageId });

describe("channel", () => {
  it("enqueues a free-text request as the query and replies queued", async () => {
    const { store, sent, channel } = setup();
    const text = "Hi, could you connect me on LinkedIn with Jane Doe? She is a SAIT student, we met at a hackathon.";
    await channel.handleMessage(msg(text));
    expect(store.getJob(1)?.query).toBe(text);
    expect(store.getJob(1)?.lang).toBe("en");
    expect(sent.map((r) => r.text)).toEqual(["On it! Looking for Jane Doe now. I'll be back in about a minute."]);
  });

  it("a pasted profile link skips search: job queued with that url", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("https://www.linkedin.com/in/jane-doe"));
    expect(store.getJob(1)?.status).toBe("queued");
    expect(store.getJob(1)?.linkedinUrl).toBe("https://www.linkedin.com/in/jane-doe/");
    expect(sent).toHaveLength(1);
  });

  it("detects French free text", async () => {
    const { store, channel } = setup();
    await channel.handleMessage(msg("Bonjour, peux-tu me connecter avec Marie Curie? On s'est rencontrés à SAIT."));
    expect(store.getJob(1)?.lang).toBe("fr");
  });

  it("ignores other chats completely", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("connect with Jane", "99"));
    await channel.handleTap({ chatId: "99", data: "confirm:1:0" });
    expect(store.getJob(1)).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("dedupes a redelivered message", async () => {
    const { store, channel } = setup();
    await channel.handleMessage(msg("connect with Jane"));
    await channel.handleMessage(msg("connect with Jane"));
    expect(store.nextJob()?.id).toBe(1);
    expect(store.getJob(2)).toBeUndefined();
  });

  it("answers in French when the request is French", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("connecte-moi avec Marie Curie, Shopify"));
    expect(sent[0]?.text).toBe("C'est parti ! Je cherche Marie Curie. Je reviens dans environ une minute.");
    const job = store.getJob(1) as Job;
    store.setStatus(1, "connected", { linkedinUrl: "https://www.linkedin.com/in/marie" });
    await channel.report({ ...job, status: "connected", linkedinUrl: "https://www.linkedin.com/in/marie" });
    expect(sent[1]?.text).toBe("C'est fait ! Invitation envoyée à Marie Curie : https://www.linkedin.com/in/marie");
  });

  it("explains usage for a bare greeting", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("hello"));
    expect(store.getJob(1)).toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  it("report marks pushed", async () => {
    const { store, channel } = setup();
    const job = store.enqueue({ query: "x" });
    store.setStatus(job.id, "error");
    await channel.report(store.getJob(job.id) as Job);
    expect(store.getJob(job.id)?.pushedAt).not.toBeNull();
  });

  it("checkpoint reply is urgent and leaves pausing to the worker", async () => {
    const { store, sent, channel } = setup();
    const job = store.enqueue({ query: "x" });
    store.setStatus(job.id, "checkpoint");
    await channel.report(store.getJob(job.id) as Job);
    expect(sent[0]?.urgent).toBe(true);
    expect(store.isPaused()).toBe(false);
  });

  it("checkpoint reply mentions /resume", async () => {
    const { store, sent, channel } = setup();
    const job = store.enqueue({ query: "x" });
    store.setStatus(job.id, "checkpoint");
    await channel.report(store.getJob(job.id) as Job);
    expect(sent[0]?.text).toContain("/resume");
  });

  it("tells the owner how to log Claude back in, in English", async () => {
    const { store, sent, channel } = setup();
    const job = store.enqueue({ query: "x" });
    await channel.notice("claude_logged_out", job);
    const text = sent[0]?.text ?? "";
    expect(text).toContain("claude");
    expect(text).toContain("/login");
    expect(text).toContain("/resume");
    expect(sent[0]?.urgent).toBe(true);
  });

  it("tells the owner a usage limit needs no action, in French for a French job", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("connecte avec Ada"));
    await channel.notice("usage_limit", store.getJob(1) as Job);
    expect(sent[1]?.text).toContain("aucune action");
    await channel.notice("claude_logged_out", store.getJob(1) as Job);
    expect(sent[2]?.text).toContain("/login");
    expect(sent[2]?.text).toContain("/resume");
  });

  it("says usage limit needs no action in English", async () => {
    const { store, sent, channel } = setup();
    const job = store.enqueue({ query: "x" });
    await channel.notice("usage_limit", job);
    expect(sent[0]?.text).toContain("no action");
    expect(sent[0]?.urgent).toBe(false);
  });

  it("replies in the language persisted on the job, and the summary uses the latest job's language", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("connecte avec Ada"));
    expect(store.getJob(1)?.lang).toBe("fr");
    store.setStatus(1, "error");
    await channel.report(store.getJob(1) as Job);
    expect(sent[1]?.text).toBe(renderReply(store.getJob(1) as Job, "fr").text);
    await channel.sendWeeklySummary();
    expect(sent[2]?.text).toContain("Résumé");
  });

  it("tapping a candidate runs onConfirm with that candidate's url", async () => {
    const { store, sent, channel, confirms } = setup();
    const job = store.enqueue({ query: "Jane" });
    store.setStatus(job.id, "needs_confirmation", {
      candidates: [
        { name: "A", linkedinUrl: "https://l/a", rubric: { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false }, confidence: 0.5 },
        { name: "B", linkedinUrl: "https://l/b", rubric: { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false }, confidence: 0.5 },
      ],
    });
    await channel.handleTap({ chatId: "42", data: `confirm:${String(job.id)}:1` });
    expect(confirms).toEqual([[job.id, "https://l/b"]]);
    expect(sent).toHaveLength(1);
  });

  it("ignores malformed or out-of-range taps", async () => {
    const { store, channel, confirms } = setup();
    const job = store.enqueue({ query: "Jane" });
    store.setStatus(job.id, "needs_confirmation", { candidates: [{ name: "A", linkedinUrl: "u", rubric: { nameMatch: "partial", companyMatch: "unknown", titleContextMatch: "unknown", uniqueResult: false }, confidence: 0.5 }] });
    await channel.handleTap({ chatId: "42", data: "confirm:1:5" });
    await channel.handleTap({ chatId: "42", data: "garbage" });
    expect(confirms).toEqual([]);
  });

  it("sends the weekly summary", async () => {
    const { store, sent, channel } = setup();
    store.enqueue({ query: "x" });
    await channel.sendWeeklySummary();
    expect(sent[0]?.text).toContain("Weekly summary");
  });
});

describe("follow-up questions", () => {
  const found: ScoredCandidate = { name: "Jane Doe", title: "Student at SAIT", linkedinUrl: "https://www.linkedin.com/in/jane/", confidence: 0.9,
    rubric: { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true } };

  async function asked(status: "needs_note" | "needs_confirmation") {
    const s = setup();
    await s.channel.handleMessage(msg("connect me with Jane Doe from SAIT"));
    s.store.setStatus(1, "running");
    s.store.setStatus(1, status, status === "needs_note" ? { linkedinUrl: found.linkedinUrl, candidates: [found] } : { candidates: [] });
    await s.channel.report(s.store.getJob(1) as Job);
    return s;
  }

  it("the ack reports how many requests are ahead", async () => {
    const { sent, channel } = setup();
    await channel.handleMessage(msg("connect me with Jane Doe from SAIT", "42", "1"));
    await channel.handleMessage(msg("connect me with Kevin Tran from Shopify", "42", "2"));
    expect(sent[1]?.text).toBe("On it! Looking for Kevin Tran now. 1 request ahead of yours, so give me about 3 min.");
  });

  it("asks for a note; a typed note is shown back and only sent after Send this", async () => {
    const { store, sent, channel } = await asked("needs_note");
    expect(sent.at(-1)?.text).toContain("Found Jane Doe (Student at SAIT)");
    expect(sent.at(-1)?.buttons.map((b) => b.data)).toEqual(["draft:1", "nonote:1"]);
    await channel.handleMessage(msg("Great meeting you at the hackathon!", "42", "2"));
    expect(store.getJob(1)).toMatchObject({ status: "needs_note", note: null, draftNote: "Great meeting you at the hackathon!" });
    expect(sent.at(-1)?.text).toContain("I'll send this note (35/200)");
    expect(sent.at(-1)?.buttons.map((b) => b.data)).toEqual(["usedraft:1", "draft:1", "nonote:1"]);
    await channel.handleTap({ chatId: "42", data: "usedraft:1" });
    expect(store.getJob(1)).toMatchObject({ status: "queued", note: "Great meeting you at the hackathon!" });
    expect(sent.at(-1)?.text).toBe("Got it! Sending the invite with your note now.");
  });

  it("a typed note over 200 characters is refused, not stored", async () => {
    const { store, sent, channel } = await asked("needs_note");
    await channel.handleMessage(msg("x".repeat(201), "42", "2"));
    expect(store.getJob(1)).toMatchObject({ status: "needs_note", draftNote: null });
    expect(sent.at(-1)?.text).toContain("201 characters");
  });

  it("the Send without note button queues it with an empty note", async () => {
    const { store, sent, channel } = await asked("needs_note");
    await channel.handleTap({ chatId: "42", data: "nonote:1" });
    expect(store.getJob(1)).toMatchObject({ status: "queued", note: "" });
    expect(sent.at(-1)?.text).toBe("Sending the invite without a note now.");
  });

  it("asks for details when nobody is found; the reply is added to the query and searched again", async () => {
    const { store, sent, channel } = await asked("needs_confirmation");
    expect(sent.at(-1)?.text).toContain("I couldn't find Jane Doe yet");
    await channel.handleMessage(msg("SAIT", "42", "2"));
    expect(store.getJob(1)).toMatchObject({ status: "queued", query: "connect me with Jane Doe from SAIT\nMore details: SAIT" });
    expect(sent.at(-1)?.text).toBe("Thanks! Searching for Jane Doe again with that. About a minute.");
  });

  it("a message that starts like a new request is not taken as an answer", async () => {
    const { store, channel } = await asked("needs_note");
    await channel.handleMessage(msg("Could you connect me with Kevin Tran from Shopify?", "42", "2"));
    expect(store.getJob(1)?.status).toBe("needs_note");
    expect(store.getJob(2)?.status).toBe("queued");
  });
});

describe("review fixes", () => {
  it("a note that mentions connecting is still taken as the note", async () => {
    const s = setup();
    await s.channel.handleMessage(msg("connect me with Jane Doe from SAIT"));
    s.store.setStatus(1, "needs_note", { linkedinUrl: "https://www.linkedin.com/in/jane/" });
    s.store.markPushed(1);
    await s.channel.handleMessage(msg("Hi Jane, would love to connect after the meetup", "42", "2"));
    expect(s.store.getJob(1)).toMatchObject({ status: "needs_note", draftNote: "Hi Jane, would love to connect after the meetup" });
    expect(s.store.getJob(2)).toBeUndefined();
  });

  it("a redelivered message reports the job's real state, not a new ack", async () => {
    const s = setup();
    await s.channel.handleMessage(msg("connect me with Jane Doe from SAIT"));
    s.store.setStatus(1, "connected", { linkedinUrl: "https://www.linkedin.com/in/jane/" });
    await s.channel.handleMessage(msg("connect me with Jane Doe from SAIT"));
    expect(s.sent.at(-1)?.text).toContain("Invitation sent");
  });
});

describe("draft a note", () => {
  async function noteAsked(draft: string | null) {
    const store = openStore({ path: ":memory:" });
    const sent: Reply[] = [];
    const seen: Job[] = [];
    const asks: (string | undefined)[] = [];
    const channel = createChannel({
      store,
      sender: { send: (r) => { sent.push(r); return Promise.resolve(); } },
      ownerChatId: "42",
      dailyCap: 5,
      searchCap: 15,
      draftNote: (job, instruction) => { seen.push(job); asks.push(instruction); return Promise.resolve(draft); },
    });
    await channel.handleMessage(msg("connect me with Jane Doe, we met at the hackathon"));
    store.setStatus(1, "needs_note", { linkedinUrl: "https://example.com/in/jane-doe" });
    return { store, sent, channel, seen, asks };
  }

  it("drafts a note, shows it with Send this, and sends it only after approval", async () => {
    const { store, sent, channel, seen } = await noteAsked("Hi Jane, great meeting you at the hackathon!");
    await channel.handleTap({ chatId: "42", data: "draft:1" });
    expect(seen).toHaveLength(1);
    expect(sent.at(-2)?.text).toBe("Drafting a note...");
    expect(sent.at(-1)?.text).toContain("Hi Jane, great meeting you at the hackathon!");
    expect(sent.at(-1)?.buttons.map((b) => b.data)).toEqual(["usedraft:1", "draft:1", "nonote:1"]);
    expect(store.getJob(1)).toMatchObject({ status: "needs_note", note: null });

    await channel.handleTap({ chatId: "42", data: "usedraft:1" });
    expect(store.getJob(1)).toMatchObject({ status: "queued", note: "Hi Jane, great meeting you at the hackathon!" });
  });

  it("a typed note after a draft replaces the draft but still waits for Send this", async () => {
    const { store, channel } = await noteAsked("Hi Jane!");
    await channel.handleTap({ chatId: "42", data: "draft:1" });
    store.markPushed(1);
    await channel.handleMessage(msg("Hey Jane, loved your demo!", "42", "2"));
    expect(store.getJob(1)).toMatchObject({ status: "needs_note", note: null, draftNote: "Hey Jane, loved your demo!" });
  });

  it("'add that we met...' edits the pending note instead of starting a new request", async () => {
    const { store, channel, asks } = await noteAsked("Hi Jane, we met at the hackathon!");
    store.markPushed(1);
    await channel.handleMessage(msg("add that we met at the hackathon", "42", "2"));
    expect(asks).toEqual(["add that we met at the hackathon"]);
    expect(store.getJob(2)).toBeUndefined();
  });

  it("an edit instruction becomes a new draft for approval, not the note itself", async () => {
    const { store, sent, channel, asks } = await noteAsked("Hi Saran, it's Daniel. Let's stay in touch!");
    store.setDraft(1, "Hi Saran, we met at a hackathon...");
    store.markPushed(1);
    const instruction = "Instead of that, just say Hi Saran, it's Daniel. Let's stay in touch!";
    await channel.handleMessage(msg(instruction, "42", "2"));
    expect(asks).toEqual([instruction]);
    expect(store.getJob(1)).toMatchObject({ status: "needs_note", note: null, draftNote: "Hi Saran, it's Daniel. Let's stay in touch!" });
    expect(sent.at(-1)?.text).toContain("Here's a draft");
  });

  it("says so when drafting fails and leaves the job waiting", async () => {
    const { store, sent, channel } = await noteAsked(null);
    await channel.handleTap({ chatId: "42", data: "draft:1" });
    expect(sent.at(-1)?.text).toContain("couldn't draft");
    expect(store.getJob(1)?.status).toBe("needs_note");
  });
});

describe("intent router (C6)", () => {
  it("asks instead of connecting when the message isn't clearly a connect request", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("Jane Doe from the Shopify booth"));
    expect(store.getJob(1)).toBeUndefined();
    expect(sent.at(-1)?.buttons.map((b) => b.data)).toEqual(["ask:connect"]);
    await channel.handleTap({ chatId: "42", data: "ask:connect" });
    expect(store.getJob(1)).toMatchObject({ status: "queued", query: "Jane Doe from the Shopify booth" });
    // The pending text is used once: a second tap does nothing.
    await channel.handleTap({ chatId: "42", data: "ask:connect" });
    expect(store.getJob(2)).toBeUndefined();
  });

  it("a recall-shaped message never queues a connect", async () => {
    const { store, channel } = setup();
    await channel.handleMessage(msg("what did I talk about with Raj?"));
    expect(store.getJob(1)).toBeUndefined();
  });

  it("a recall question doesn't answer an open 'which company?' question", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("connect me with Jane Doe from SAIT"));
    store.setStatus(1, "needs_confirmation", { candidates: [] });
    await channel.report(store.getJob(1) as Job);
    await channel.handleMessage(msg("who did I meet at Toronto JS?", "42", "2"));
    expect(store.getJob(1)).toMatchObject({ status: "needs_confirmation", query: "connect me with Jane Doe from SAIT" });
    expect(store.getJob(2)).toBeUndefined();
    expect(sent.at(-1)?.buttons.map((b) => b.data)).toEqual(["ask:connect"]);
  });

  it("hands recall and note to the CRM when it is wired", async () => {
    const store = openStore({ path: ":memory:" });
    const seen: string[] = [];
    const channel = createChannel({
      store,
      sender: { send: () => Promise.resolve() },
      ownerChatId: "42",
      dailyCap: 5,
      searchCap: 15,
      crm: {
        handleText: (intent, text) => {
          seen.push(`${intent}:${text}`);
          return Promise.resolve();
        },
        handleCommand: () => Promise.resolve(false),
        handleTap: () => Promise.resolve(false),
      },
    });
    await channel.handleMessage(msg("remind me about Jane", "42", "1"));
    await channel.handleMessage(msg("note for Jane: loves Rust", "42", "2"));
    expect(seen).toEqual(["recall:remind me about Jane", "note:note for Jane: loves Rust"]);
    expect(store.getJob(1)).toBeUndefined();
  });
});

describe("help lists the CRM commands (C13)", () => {
  it("in English and French", async () => {
    const { sent, channel } = setup();
    await channel.handleMessage(msg("/help"));
    expect(sent.at(-1)?.text).toContain("/who Raj");
    expect(sent.at(-1)?.text).toContain("/followups off|on");
    await channel.handleMessage(msg("/aide", "42", "2"));
    expect(sent.at(-1)?.text).toContain("/qui Raj");
    expect(sent.at(-1)?.text).toContain("Connections.csv");
  });
});
