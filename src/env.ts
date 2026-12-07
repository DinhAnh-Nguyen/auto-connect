import type { z } from "zod";

export type Env = Record<string, string | undefined>;

/** Parses env vars against a schema; the error names the bad variables but never echoes their values. */
export function parseEnv<S extends z.ZodType>(schema: S, env: Env, label: string): z.output<S> {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`);
    throw new Error(`Invalid ${label}: ${problems.join("; ")}`);
  }
  return parsed.data;
}
