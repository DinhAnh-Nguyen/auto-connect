import { z } from "zod";

const Schema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_OWNER_CHAT_ID: z.string().regex(/^-?\d+$/, "must be a numeric chat id"),
});

export interface TelegramConfig {
  botToken: string;
  ownerChatId: string;
}

export function loadTelegramConfig(env: Record<string, string | undefined>): TelegramConfig {
  const p = Schema.safeParse(env);
  if (!p.success) {
    throw new Error(`Invalid Telegram config: ${p.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  return { botToken: p.data.TELEGRAM_BOT_TOKEN, ownerChatId: p.data.TELEGRAM_OWNER_CHAT_ID };
}
