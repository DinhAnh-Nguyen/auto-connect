import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.js";
import { createChannel } from "./channel.js";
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
  const channel = createChannel({ store, sender, ownerChatId: "42", dailyCap: 5, messageCap: 5, searchCap: 15 });
  return { store, sent, channel };
}

const msg = (text: string, chatId = "42", messageId = "1") => ({ chatId, text, messageId });

describe("owner commands", () => {
  it("/resume clears the pause and confirms", async () => {
    const { store, sent, channel } = setup();
    store.pause("checkpoint");
    await channel.handleMessage(msg("/resume"));
    expect(store.isPaused()).toBe(false);
    expect(sent.map((r) => r.text)).toEqual(["Resumed. The queue is running again."]);
  });

  it("/resume says when the queue wasn't paused", async () => {
    const { sent, channel } = setup();
    await channel.handleMessage(msg("/resume"));
    expect(sent.map((r) => r.text)).toEqual(["The queue wasn't paused."]);
  });

  it("/status shows running with caps and queued count", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("Connect me with Jane Doe from SAIT", "42", "1"));
    sent.length = 0;
    await channel.handleMessage(msg("/status", "42", "2"));
    expect(sent.map((r) => r.text)).toEqual(["Running.\nInvites today: 0/5\nMessages today: 0/5\nLinkedIn pages read today: 0/15\nQueued: 1"]);
    expect(store.getJob(2)).toBeUndefined();
  });

  it("/status shows paused with the reason", async () => {
    const { store, sent, channel } = setup();
    store.pause("checkpoint");
    await channel.handleMessage(msg("/status"));
    expect(sent[0]?.text).toBe("Paused: checkpoint.\nInvites today: 0/5\nMessages today: 0/5\nLinkedIn pages read today: 0/15\nQueued: 0");
  });

  it("/help shows examples in English and French", async () => {
    const { sent, channel } = setup();
    await channel.handleMessage(msg("/help"));
    expect(sent[0]?.text).toContain("Connect me with Jane Doe");
    await channel.handleMessage(msg("/aide", "42", "2"));
    expect(sent[1]?.text).toContain("Connecte-moi avec");
  });

  it("commands never create jobs or answer an open follow-up", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("Connect me with Jane Doe from SAIT", "42", "1"));
    store.setStatus(1, "needs_note");
    sent.length = 0;
    for (const [i, c] of ["/status", "/help", "/resume"].entries()) {
      await channel.handleMessage(msg(c, "42", `c${String(i)}`));
    }
    expect(store.getJob(2)).toBeUndefined();
    expect(store.getJob(1)?.status).toBe("needs_note");
    expect(store.getJob(1)?.draftNote ?? null).toBeNull();
    expect(sent).toHaveLength(3);
  });

  it("ignores commands from other chats", async () => {
    const { store, sent, channel } = setup();
    store.pause("checkpoint");
    await channel.handleMessage(msg("/resume", "99"));
    expect(store.isPaused()).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it("/status counts only queued jobs, not the one running", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("Connect me with Jane Doe from SAIT", "42", "1"));
    await channel.handleMessage(msg("Connect me with John Roe from SAIT", "42", "2"));
    const first = store.lastJob();
    if (first) store.setStatus(first.id - 1, "running");
    sent.length = 0;
    await channel.handleMessage(msg("/status", "42", "3"));
    expect(sent[0]?.text).toContain("Queued: 1");
  });

  it("/status and /resume answer in French when the last request was French", async () => {
    const { store, sent, channel } = setup();
    await channel.handleMessage(msg("Connecte-moi avec Jane Doe de SAIT", "42", "1"));
    store.pause("checkpoint");
    sent.length = 0;
    await channel.handleMessage(msg("/status", "42", "2"));
    expect(sent[0]?.text).toBe("En pause : checkpoint.\nInvitations aujourd'hui: 0/5\nMessages aujourd'hui: 0/5\nPages LinkedIn lues aujourd'hui: 0/15\nEn attente: 1");
    await channel.handleMessage(msg("/resume", "42", "3"));
    expect(sent[1]?.text).toBe("Reprise. La file tourne à nouveau.");
  });
});
