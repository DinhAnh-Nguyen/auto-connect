import { z } from "zod";
import { parseEnv, type Env } from "./env.js";

/** Safe starting caps. Setup writes these into a new .env, so there is one source. */
export const DEFAULT_DAILY_CAP = 5;
export const DEFAULT_SEARCH_CAP = 15;

const Schema = z.object({
  AUTH_TOKEN: z.string().min(16, "must be at least 16 characters"),
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DAILY_CAP: z.coerce.number().int().min(0).default(DEFAULT_DAILY_CAP),
  SEARCH_CAP: z.coerce.number().int().min(0).default(DEFAULT_SEARCH_CAP),
  CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.85),
  TIMEZONE: z.string().default("UTC"),
  DB_PATH: z.string().default("data/auto-connect.db"),
  POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(5000),
  FOLLOWUP_DAYS: z.coerce.number().int().min(0).max(60).default(3),
  QUIET_START: z.coerce.number().int().min(0).max(23).default(21),
  QUIET_END: z.coerce.number().int().min(0).max(23).default(8),
  // Read-only views of LinkedIn's Sent invitations page per day (ADR-0016). Off until the C12 spike is done.
  SYNC_CAP: z.coerce.number().int().min(0).max(1).default(0),
  // ADR-0018: handoff = the bot prepares, the owner clicks in LinkedIn (default). browser = the bot clicks (ADR-0002 risk).
  LINKEDIN_MODE: z.enum(["handoff", "browser"]).default("handoff"),
});

export interface AppConfig {
  authToken: string;
  /** Interface the HTTP API binds to. Laptop-only by default; HOST=0.0.0.0 opens it on purpose. */
  host: string;
  port: number;
  dailyCap: number;
  /** Max LinkedIn people searches per day (ADR-0012). 0 turns the fallback off. */
  searchCap: number;
  threshold: number;
  timeZone: string;
  dbPath: string;
  pollIntervalMs: number;
  /** Days after a meeting a promise falls due when the message gave no time. */
  followupDays: number;
  /** Local hours during which nothing proactive is sent: from quietStart until quietEnd. */
  quietStart: number;
  quietEnd: number;
  /** 0 turns acceptance sync off; at most 1 read of the Sent invitations page a day. */
  syncCap: number;
  /** Who touches LinkedIn: the owner from a card (handoff) or the bot's browser (browser). */
  linkedinMode: "handoff" | "browser";
}

export function loadConfig(env: Env): AppConfig {
  const vars = parseEnv(Schema, env, "config");
  return {
    authToken: vars.AUTH_TOKEN,
    host: vars.HOST,
    port: vars.PORT,
    dailyCap: vars.DAILY_CAP,
    searchCap: vars.SEARCH_CAP,
    threshold: vars.CONFIDENCE_THRESHOLD,
    timeZone: vars.TIMEZONE,
    dbPath: vars.DB_PATH,
    pollIntervalMs: vars.POLL_INTERVAL_MS,
    followupDays: vars.FOLLOWUP_DAYS,
    quietStart: vars.QUIET_START,
    quietEnd: vars.QUIET_END,
    syncCap: vars.SYNC_CAP,
    linkedinMode: vars.LINKEDIN_MODE,
  };
}
