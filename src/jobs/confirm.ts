import { z } from "zod";
import type { Job, Store } from "../store/store.js";

const UrlSchema = z.url({ protocol: /^https?$/ });

export type ConfirmResult = { ok: true; job: Job } | { ok: false; error: "not_found" | "invalid_url" | "conflict" };

/**
 * Shared by POST /v1/connect/confirm and the Telegram onConfirm hook: re-queues a
 * needs_confirmation job with a known linkedinUrl so the worker skips Resolve
 * (dedupe, cap, delay and checkpoint handling still apply).
 */
export function confirmJob(store: Store, jobId: number, linkedinUrl: string): ConfirmResult {
  if (!UrlSchema.safeParse(linkedinUrl).success) return { ok: false, error: "invalid_url" };
  const job = store.getJob(jobId);
  if (!job) return { ok: false, error: "not_found" };
  if (job.status === "queued" && job.linkedinUrl === linkedinUrl) return { ok: true, job };
  if (job.status !== "needs_confirmation") return { ok: false, error: "conflict" };
  store.confirm(jobId, linkedinUrl);
  return { ok: true, job: store.getJob(jobId) as Job };
}
