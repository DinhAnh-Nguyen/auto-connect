import { describe, expect, it } from "vitest";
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
  const channel = createChannel({ store, sender, ownerChatId: "42", dailyCap: 5 });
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
    expect(sent.map((r) => r.text)).toEqual(["Queued (#1)."]);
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
    expect(sent[0]?.text).toBe("En file d'attente (#1).");
    const job = store.getJob(1) as Job;
    store.setStatus(1, "connected", { linkedinUrl: "https://www.linkedin.com/in/marie" });
    await channel.report({ ...job, status: "connected", linkedinUrl: "https://www.linkedin.com/in/marie" });
    expect(sent[1]?.text).toBe("Connecté : https://www.linkedin.com/in/marie");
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
