import { describe, expect, it } from "vitest";
import { loadTelegramConfig } from "./config.js";
import { createTelegramAdapter, type FetchLike } from "./telegram.js";
import type { Inbound, Tap } from "./types.js";

interface Call {
  url: string;
  body: Record<string, unknown>;
}

function fakeFetch(updates: unknown[]) {
  const calls: Call[] = [];
  const fetchFn: FetchLike = (url, init) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ url, body });
    const result = url.endsWith("/getUpdates") ? updates : true;
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, result }) });
  };
  return { fetchFn, calls };
}

describe("telegram adapter", () => {
  it("sends replies with inline buttons and an urgent flag", async () => {
    const { fetchFn, calls } = fakeFetch([]);
    const tg = createTelegramAdapter({ botToken: "T", ownerChatId: "42", fetch: fetchFn });
    await tg.sender.send({ text: "pick", urgent: false, buttons: [{ label: "A", data: "confirm:1:0" }] });
    await tg.sender.send({ text: "URGENT", urgent: true, buttons: [] });
    expect(calls[0]).toEqual({
      url: "https://api.telegram.org/botT/sendMessage",
      body: {
        chat_id: "42",
        text: "pick",
        disable_notification: true,
        reply_markup: { inline_keyboard: [[{ text: "A", callback_data: "confirm:1:0" }]] },
      },
    });
    expect(calls[1]?.body).toEqual({ chat_id: "42", text: "URGENT", disable_notification: false });
  });

  it("polls updates, maps messages and taps, and advances the offset", async () => {
    const { fetchFn, calls } = fakeFetch([
      { update_id: 10, message: { message_id: 5, chat: { id: 42 }, text: "connect with Jane" } },
      { update_id: 11, callback_query: { id: "cb", data: "confirm:1:0", message: { chat: { id: 42 } } } },
      { update_id: 12, edited_message: {} },
    ]);
    const tg = createTelegramAdapter({ botToken: "T", ownerChatId: "42", fetch: fetchFn });
    const msgs: Inbound[] = [];
    const taps: Tap[] = [];
    await tg.pollOnce({
      onMessage: (m) => {
        msgs.push(m);
        return Promise.resolve();
      },
      onTap: (t) => {
        taps.push(t);
        return Promise.resolve();
      },
    });
    expect(msgs).toEqual([{ chatId: "42", text: "connect with Jane", messageId: "5" }]);
    expect(taps).toEqual([{ chatId: "42", data: "confirm:1:0" }]);
    await tg.pollOnce({ onMessage: () => Promise.resolve(), onTap: () => Promise.resolve() });
    const polls = calls.filter((c) => c.url.endsWith("/getUpdates"));
    expect(polls[1]?.body["offset"]).toBe(13);
    expect(calls.some((c) => c.url.endsWith("/answerCallbackQuery"))).toBe(true);
  });
});

describe("loadTelegramConfig", () => {
  it("reads token and owner chat id from env", () => {
    expect(loadTelegramConfig({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_OWNER_CHAT_ID: "42" })).toEqual({
      botToken: "t",
      ownerChatId: "42",
    });
  });
  it("throws on missing values without echoing secrets", () => {
    expect(() => loadTelegramConfig({ TELEGRAM_BOT_TOKEN: "secret" })).toThrow(/TELEGRAM_OWNER_CHAT_ID/);
  });
});
