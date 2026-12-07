import { z } from "zod";
import type { Job, Store } from "../store/store.js";

const EnqueueSchema = z.object({
  query: z.string().trim().min(1).max(500),
  note: z.string().trim().max(1000).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  lang: z.enum(["en", "fr"]).optional(),
});

export type EnqueueResult = { ok: true; job: Job } | { ok: false; error: string };

/** Shared by the HTTP API (POST /v1/connect) and chat channels: validation plus idempotent enqueue. */
export function enqueueConnect(store: Store, input: unknown): EnqueueResult {
  const parsed = EnqueueSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
  const { query, note, idempotencyKey, lang } = parsed.data;
  return {
    ok: true,
    job: store.enqueue({
      query,
      ...(note !== undefined && { note }),
      ...(idempotencyKey !== undefined && { idempotencyKey }),
      ...(lang !== undefined && { lang }),
    }),
  };
}
