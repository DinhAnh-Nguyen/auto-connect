export interface Config {
  dailyCap: number;
  confidenceThreshold: number;
}

const DEFAULTS: Config = { dailyCap: 5, confidenceThreshold: 0.85 };

/** Reads safety-rail settings from env, falling back to spec defaults. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const cap = env.DAILY_CAP === undefined ? DEFAULTS.dailyCap : Number(env.DAILY_CAP);
  const threshold =
    env.CONFIDENCE_THRESHOLD === undefined
      ? DEFAULTS.confidenceThreshold
      : Number(env.CONFIDENCE_THRESHOLD);
  if (!Number.isInteger(cap) || cap < 0) throw new Error("DAILY_CAP must be a non-negative integer");
  if (!(threshold >= 0 && threshold <= 1)) throw new Error("CONFIDENCE_THRESHOLD must be in [0, 1]");
  return { dailyCap: cap, confidenceThreshold: threshold };
}
