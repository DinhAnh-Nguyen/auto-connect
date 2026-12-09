import { z } from "zod";
import type { Inbound, Reply, Sender, Tap } from "./types.js";

/** The subset of global fetch the adapter needs; injected so tests never touch the network. */
export type FetchLike = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** GET for file downloads; injected like FetchLike. */
export type FetchBytes = (url: string) => Promise<{ ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface TelegramOptions {
  botToken: string;
  ownerChatId: string;
  fetch?: FetchLike;
  fetchBytes?: FetchBytes;
  /** Long-poll timeout in seconds. */
  pollTimeoutSec?: number;
}

export interface PollHandlers {
  onMessage(msg: Inbound): Promise<void>;
  onTap(tap: Tap): Promise<void>;
}

const UpdateSchema = z.object({
  update_id: z.number(),
  message: z
    .object({
      message_id: z.number(),
      chat: z.object({ id: z.number() }),
      text: z.string().optional(),
      caption: z.string().optional(),
      document: z.object({ file_id: z.string(), file_name: z.string().optional(), file_size: z.number().optional() }).optional(),
    })
    .optional(),
  callback_query: z
    .object({
      id: z.string(),
      data: z.string().optional(),
      message: z.object({ chat: z.object({ id: z.number() }) }).optional(),
    })
    .optional(),
});
const ResponseSchema = z.object({ ok: z.boolean(), result: z.unknown() });

export interface TelegramAdapter {
  sender: Sender;
  pollOnce(handlers: PollHandlers): Promise<void>;
  /** Long-polls until the signal aborts. */
  run(handlers: PollHandlers, signal: AbortSignal): Promise<void>;
}

export function createTelegramAdapter(opts: TelegramOptions): TelegramAdapter {
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const base = `https://api.telegram.org/bot${opts.botToken}`;
  const fileBase = `https://api.telegram.org/file/bot${opts.botToken}`;
  const doFetchBytes: FetchBytes = opts.fetchBytes ?? ((url) => fetch(url));

  /** getFile, then download into memory only (never to disk), refusing anything over maxBytes. */
  async function download(fileId: string, maxBytes: number): Promise<Uint8Array> {
    const info = z.object({ file_path: z.string(), file_size: z.number().optional() }).parse(await call("getFile", { file_id: fileId }));
    if ((info.file_size ?? 0) > maxBytes) throw new Error("file too big");
    // file_path comes from Telegram; refuse anything that could step outside the file endpoint.
    if (!/^[\w./-]+$/.test(info.file_path) || info.file_path.includes("..")) throw new Error("unexpected file path");
    const res = await doFetchBytes(`${fileBase}/${info.file_path}`);
    if (!res.ok) throw new Error("Telegram file download failed");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error("file too big");
    return bytes;
  }
  let offset = 0;

  async function call(method: string, body: Record<string, unknown>): Promise<unknown> {
    const res = await doFetch(`${base}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const parsed = ResponseSchema.safeParse(await res.json());
    if (!res.ok || !parsed.success || !parsed.data.ok) throw new Error(`Telegram ${method} failed`);
    return parsed.data.result;
  }

  const sender: Sender = {
    async send(reply: Reply) {
      await call("sendMessage", {
        chat_id: opts.ownerChatId,
        text: reply.text,
        // Urgent replies notify with sound; the rest arrive silently.
        disable_notification: !reply.urgent,
        ...(reply.buttons.length > 0 && {
          reply_markup: {
            inline_keyboard: reply.buttons.map((b) => [
              b.url ? { text: b.label, url: b.url } : b.copy ? { text: b.label, copy_text: { text: b.copy } } : { text: b.label, callback_data: b.data },
            ]),
          },
        }),
      });
    },
  };

  async function pollOnce(handlers: PollHandlers): Promise<void> {
    const raw = await call("getUpdates", {
      offset,
      timeout: opts.pollTimeoutSec ?? 30,
      allowed_updates: ["message", "callback_query"],
    });
    const updates = z.array(z.unknown()).parse(raw);
    for (const u of updates) {
      const p = UpdateSchema.safeParse(u);
      if (!p.success) continue;
      const up = p.data;
      offset = Math.max(offset, up.update_id + 1);
      const doc = up.message?.document;
      if (up.message && doc) {
        await handlers.onMessage({
          chatId: String(up.message.chat.id),
          text: up.message.caption ?? "",
          messageId: String(up.message.message_id),
          document: {
            fileName: doc.file_name ?? "",
            size: doc.file_size ?? 0,
            download: (maxBytes) => download(doc.file_id, maxBytes),
          },
        });
      } else if (up.message?.text !== undefined) {
        await handlers.onMessage({
          chatId: String(up.message.chat.id),
          text: up.message.text,
          messageId: String(up.message.message_id),
        });
      } else if (up.callback_query?.data !== undefined && up.callback_query.message) {
        await call("answerCallbackQuery", { callback_query_id: up.callback_query.id });
        await handlers.onTap({
          chatId: String(up.callback_query.message.chat.id),
          data: up.callback_query.data,
        });
      }
    }
  }

  async function run(handlers: PollHandlers, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await pollOnce(handlers);
      } catch (e: unknown) {
        // Logged so a bad token or network failure is visible; the loop keeps retrying.
        console.error("telegram poll failed:", e instanceof Error ? e.message : e);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  return { sender, pollOnce, run };
}
