import { z } from "zod";
import { parseEnv, type Env } from "../env.js";

const Schema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_OWNER_CHAT_ID: z.string().regex(/^-?\d+$/, "must be a numeric chat id"),
});

export interface TelegramConfig {
  botToken: string;
  ownerChatId: string;
}

export function loadTelegramConfig(env: Env): TelegramConfig {
  const vars = parseEnv(Schema, env, "Telegram config");
  return { botToken: vars.TELEGRAM_BOT_TOKEN, ownerChatId: vars.TELEGRAM_OWNER_CHAT_ID };
}
