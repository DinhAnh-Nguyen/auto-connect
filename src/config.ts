import { z } from "zod";
import { parseEnv, type Env } from "./env.js";

/** Safe starting caps. Setup writes these into a new .env, so there is one source. */
export const DEFAULT_DAILY_CAP = 5;
export const DEFAULT_SEARCH_CAP = 15;
export const DEFAULT_MESSAGE_CAP = 5;
/**
 * Hard ceilings, so a typo in .env can't turn the bot into a spammer: config refuses to start above them.
 * 20 invites a day stays well under LinkedIn's weekly invite limit.
 */
export const MAX_DAILY_CAP = 20;
export const MAX_MESSAGE_CAP = 20;
export const MAX_SEARCH_CAP = 30;

const Schema = z.object({
  AUTH_TOKEN: z.string().min(16, "must be at least 16 characters"),
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DAILY_CAP: z.coerce.number().int().min(0).max(MAX_DAILY_CAP).default(DEFAULT_DAILY_CAP),
  MESSAGE_CAP: z.coerce.number().int().min(0).max(MAX_MESSAGE_CAP).default(DEFAULT_MESSAGE_CAP),
  SEARCH_CAP: z.coerce.number().int().min(0).max(MAX_SEARCH_CAP).default(DEFAULT_SEARCH_CAP),
  CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.85),
  TIMEZONE: z.string().default("UTC"),
  DB_PATH: z.string().default("data/auto-connect.db"),
  POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(5000),
});

export interface AppConfig {
  authToken: string;
  /** Interface the HTTP API binds to. Laptop-only by default; HOST=0.0.0.0 opens it on purpose. */
  host: string;
  port: number;
  /** Max invites the bot sends itself per day; past it, the owner gets the invite to send by hand. */
  dailyCap: number;
  /** Max follow-up messages the bot sends itself per day. */
  messageCap: number;
  /** Max LinkedIn pages the bot reads per day: people searches (ADR-0012) and profile checks. */
  searchCap: number;
  threshold: number;
  timeZone: string;
  dbPath: string;
  pollIntervalMs: number;
}

export function loadConfig(env: Env): AppConfig {
  const vars = parseEnv(Schema, env, "config");
  return {
    authToken: vars.AUTH_TOKEN,
    host: vars.HOST,
    port: vars.PORT,
    dailyCap: vars.DAILY_CAP,
    messageCap: vars.MESSAGE_CAP,
    searchCap: vars.SEARCH_CAP,
    threshold: vars.CONFIDENCE_THRESHOLD,
    timeZone: vars.TIMEZONE,
    dbPath: vars.DB_PATH,
    pollIntervalMs: vars.POLL_INTERVAL_MS,
  };
}
