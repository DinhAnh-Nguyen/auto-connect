import { z } from "zod";

const Schema = z.object({
  AUTH_TOKEN: z.string().min(16, "must be at least 16 characters"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DAILY_CAP: z.coerce.number().int().min(0).default(5),
  CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.85),
  TIMEZONE: z.string().default("UTC"),
  DB_PATH: z.string().default("data/auto-connect.db"),
  POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(5000),
});

export interface AppConfig {
  authToken: string;
  port: number;
  dailyCap: number;
  threshold: number;
  timeZone: string;
  dbPath: string;
  pollIntervalMs: number;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const p = Schema.safeParse(env);
  if (!p.success) {
    throw new Error(`Invalid config: ${p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  const d = p.data;
  return {
    authToken: d.AUTH_TOKEN,
    port: d.PORT,
    dailyCap: d.DAILY_CAP,
    threshold: d.CONFIDENCE_THRESHOLD,
    timeZone: d.TIMEZONE,
    dbPath: d.DB_PATH,
    pollIntervalMs: d.POLL_INTERVAL_MS,
  };
}
