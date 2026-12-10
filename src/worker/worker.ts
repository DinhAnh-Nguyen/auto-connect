import type { Candidate, ScoredCandidate } from "../resolve/index.js";
import { decide, parseResolveOutput } from "../resolve/index.js";
import type { ActOutcome, Reporter, Runner, RunnerFailure } from "../runner/types.js";
import type { Job, JobStatus, Store } from "../store/store.js";

/** Retry delays after a timeout or rate limit; once exhausted the job errors. */
export const BACKOFF_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000] as const;

export interface WorkerDeps {
  store: Store;
  runner: Runner;
  reporter: Reporter;
  /** Waits the random pre-Act delay (5-15 s in prod, instant in tests). */
  delay: () => Promise<void>;
  threshold: number;
  /** Max invites the bot sends itself per day. */
  dailyCap: number;
  /** Max follow-up messages the bot sends itself per day. */
  messageCap?: number;
  /** Max LinkedIn people searches per day, run alongside web Resolve (ADR-0012, ADR-0013). 0 or unset turns it off. */
  searchCap?: number;
  now?: () => Date;
}

export interface Worker {
  /** Runs at most one due job. Returns false when nothing was run. */
  runOnce(): Promise<boolean>;
  /** Runs due jobs serially until none is due or the queue is paused. */
  runUntilIdle(): Promise<void>;
}

/** Random 5-15 s delay for production, before every browser step (ADR-0013). */
export function humanDelay(): Promise<void> {
  const ms = 5_000 + Math.random() * 10_000;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ACT_STATUS: Record<ActOutcome, JobStatus> = {
  connected: "connected",
  pending: "pending",
  already_connected: "already_connected",
  checkpoint: "checkpoint",
};

/** Times one step and logs `job <id> <step> <seconds>s`, so slow steps show up in the log. */
export async function timed<T>(id: number, step: string, work: () => Promise<T>, log: (line: string) => void = console.log): Promise<T> {
  const start = Date.now();
  try {
    return await work();
  } finally {
    log(`job ${String(id)} ${step} ${((Date.now() - start) / 1000).toFixed(1)}s`);
  }
}

export function createWorker(deps: WorkerDeps): Worker {
  const { store, runner, reporter, delay, threshold, dailyCap } = deps;
  const searchCap = deps.searchCap ?? 0;
  const messageCap = deps.messageCap ?? 0;
  const canRead = (): boolean => store.linkedinReadsToday() < searchCap;
  const now = deps.now ?? (() => new Date());

  const finish = async (id: number, status: JobStatus, patch?: Parameters<Store["setStatus"]>[2]): Promise<void> => {
    store.setStatus(id, status, patch);
    const job = store.getJob(id);
    if (!job) return;
    await timed(id, "notify", () => reporter.notify(job));
    store.markPushed(id);
  };

  const fail = async (id: number, failure: RunnerFailure): Promise<void> => {
    if (failure === "error") {
      await finish(id, "error");
      return;
    }
    if (failure === "auth_expired") {
      store.pause("claude auth expired");
      store.setStatus(id, "queued");
      const job = store.getJob(id);
      if (job) await reporter.notice?.("claude_logged_out", job);
      return;
    }
    const attempts = store.getJob(id)?.attempts ?? 0;
    // Tell the owner once, on the first hit, so the retries stay quiet.
    if (failure === "rate_limit" && attempts === 0) {
      const job = store.getJob(id);
      if (job) await reporter.notice?.("usage_limit", job);
    }
    const wait = BACKOFF_MS[attempts];
    if (wait === undefined) {
      await finish(id, "error");
      return;
    }
    store.requeue(id, new Date(now().getTime() + wait));
  };

  const runJob = async (job: Job): Promise<void> => {
    const { id, query, note } = job;
    store.setStatus(id, "running");
    if (job.kind === "message") return sendMessage(job);
    if (job.kind === "summary") return summarize(job);
    if (job.linkedinUrl !== null) {
      // Confirmed by the owner: skip Resolve, keep dedupe, cap, delay and checkpoint.
      const name = job.candidates?.find((c) => c.linkedinUrl === job.linkedinUrl)?.name;
      return act(id, note, { linkedinUrl: job.linkedinUrl, name: name ?? null, confidence: job.confidence ?? 1 });
    }
    // Web Resolve and the capped LinkedIn search run at the same time, to keep a request near 90 s (ADR-0013).
    const searching = canRead();
    if (searching) store.recordSearch(id);
    const [resolved, searched] = await Promise.all([
      timed(id, "resolve", () => runner.resolve({ query, note })),
      searching
        ? timed(id, "search_delay", delay).then(() => timed(id, "search", () => runner.searchLinkedIn({ query, note })))
        : Promise.resolve(null),
    ]);

    if (searched?.ok && searched.value.kind === "checkpoint") {
      store.pause("linkedin checkpoint");
      return finish(id, "checkpoint");
    }
    // Auth and rate limits stop the job; a search timeout or unknown error keeps the web answer.
    if (searched && !searched.ok && (searched.failure === "auth_expired" || searched.failure === "rate_limit")) {
      return fail(id, searched.failure);
    }
    let found: Candidate[] | null = null;
    if (searched?.ok && searched.value.kind === "results") {
      try {
        found = parseResolveOutput(searched.value.json).candidates;
      } catch {
        // Unreadable search output: use the web answer only.
      }
    }

    let web: Candidate[] = [];
    if (!resolved.ok) {
      // A failed web Resolve is fine when the LinkedIn search found someone; otherwise it fails the job as before.
      if (!found?.length || resolved.failure === "auth_expired") return fail(id, resolved.failure);
    } else {
      try {
        web = parseResolveOutput(resolved.value).candidates;
      } catch {
        if (!found?.length) return finish(id, "error");
      }
    }
    const seen = new Set((found ?? []).map((c) => c.linkedinUrl));
    const decision = decide([...(found ?? []), ...web.filter((c) => !seen.has(c.linkedinUrl))], threshold);

    // No match is an answer, not a failure: report it as needs_confirmation with no candidates.
    if (decision.status === "error") return finish(id, "needs_confirmation", { candidates: [] });
    if (decision.status === "needs_confirmation") {
      const best = decision.candidates[0];
      return finish(id, "needs_confirmation", {
        candidates: decision.candidates,
        ...(best ? { confidence: best.confidence } : {}),
      });
    }

    return act(id, note, decision.top, [decision.top]);
  };

  const act = async (
    id: number,
    note: string | null,
    top: Pick<ScoredCandidate, "linkedinUrl" | "confidence"> & { name: string | null },
    found?: ScoredCandidate[],
  ): Promise<void> => {
    const patch = { confidence: top.confidence, linkedinUrl: top.linkedinUrl };
    const met = store.findMet(top.linkedinUrl);
    const withCandidates = found ? { ...patch, candidates: found } : patch;

    // First pass (no note decided yet): check the connection before asking about a note.
    if (note === null) {
      if (met?.status === "already_connected") return finish(id, "already_connected", patch);
      if (canRead()) {
        store.recordProfileRead();
        await timed(id, "read_delay", delay);
        const read = await timed(id, "read", () => runner.readProfile({ linkedinUrl: top.linkedinUrl }));
        if (!read.ok && (read.failure === "auth_expired" || read.failure === "rate_limit")) return fail(id, read.failure);
        if (read.ok && read.value.kind === "checkpoint") {
          store.pause("linkedin checkpoint");
          return finish(id, "checkpoint", patch);
        }
        if (read.ok && read.value.kind === "profile") {
          const { relation, summary } = read.value;
          const seen = { ...withCandidates, ...(summary && { result: summary }) };
          if (relation === "connected") {
            store.recordMet({ linkedinUrl: top.linkedinUrl, name: top.name, jobId: id, status: "already_connected" });
            return finish(id, "already_connected", seen);
          }
          if (relation === "pending") return finish(id, "pending", seen);
          return finish(id, "needs_note", seen);
        }
        // A read that timed out: ask about the note anyway; Act still sees the truth before clicking.
      } else if (met) {
        return finish(id, met.status, patch);
      }
      return finish(id, "needs_note", withCandidates);
    }

    // Second pass: the owner chose the note. Dedupe first: someone already invited or connected is never clicked again.
    if (met) return finish(id, met.status, patch);
    // The owner chose the note. The cap is checked right before the click, on the serial queue,
    // so two jobs can never both see "one left". Over the cap, the owner gets the invite to send by hand.
    if (store.capUsedToday() >= dailyCap) return finish(id, "cap_reached", patch);

    await timed(id, "act_delay", delay);
    const acted = await timed(id, "act", () => runner.act({ linkedinUrl: top.linkedinUrl, note: note === "" ? null : note }));
    if (!acted.ok) return fail(id, acted.failure);

    const status = ACT_STATUS[acted.value];
    if (status === "checkpoint") {
      store.pause("linkedin checkpoint");
    } else {
      store.recordMet({ linkedinUrl: top.linkedinUrl, name: top.name, jobId: id, status });
    }
    return finish(id, status, patch);
  };

  /** A follow-up message the owner approved with Send. Never retried: a failed send may still have gone out. */
  const sendMessage = async (job: Job): Promise<void> => {
    const { id, linkedinUrl, note: text } = job;
    if (!linkedinUrl || !text) return finish(id, "error");
    if (store.messagesToday() >= messageCap) return finish(id, "cap_reached");
    await timed(id, "send_delay", delay);
    const res = await timed(id, "send", () => runner.sendMessage({ linkedinUrl, text }));
    if (!res.ok) {
      // A logged-out Claude never opened the browser, so that one is safe to hold and retry after /login.
      if (res.failure === "auth_expired") return fail(id, res.failure);
      return finish(id, "unknown");
    }
    if (res.value === "checkpoint") {
      store.pause("linkedin checkpoint");
      return finish(id, "checkpoint");
    }
    return finish(id, res.value === "sent" ? "sent" : "not_connected");
  };

  /** Summarize profile when the connection check didn't keep a summary (read cap or a failed read). */
  const summarize = async (job: Job): Promise<void> => {
    const { id, linkedinUrl } = job;
    if (!linkedinUrl) return finish(id, "error");
    if (!canRead()) return finish(id, "cap_reached");
    store.recordProfileRead();
    await timed(id, "read_delay", delay);
    const read = await timed(id, "read", () => runner.readProfile({ linkedinUrl }));
    if (!read.ok) return fail(id, read.failure);
    if (read.value.kind === "checkpoint") {
      store.pause("linkedin checkpoint");
      return finish(id, "checkpoint");
    }
    return finish(id, "summarized", { result: read.value.summary || "-" });
  };

  const runOnce = async (): Promise<boolean> => {
    const job = store.nextJob();
    if (!job) return false;
    await timed(job.id, `total (queued ${((now().getTime() - Date.parse(job.createdAt)) / 1000).toFixed(1)}s before start)`, () => runJob(job));
    return true;
  };

  return {
    runOnce,
    async runUntilIdle() {
      while (await runOnce()) {
        /* serial: one job at a time */
      }
    },
  };
}
