import type { ScoredCandidate } from "../resolve/index.js";
import { decide, parseResolveOutput } from "../resolve/index.js";
import type { ActOutcome, Reporter, Runner, RunnerFailure } from "../runner/types.js";
import type { Job, JobStatus, Store } from "../store/store.js";

/** Retry delays after a timeout or rate limit; once exhausted the job errors. */
export const BACKOFF_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000] as const;

export interface WorkerDeps {
  store: Store;
  runner: Runner;
  reporter: Reporter;
  /** Waits the random pre-Act delay (20-90 s in prod, instant in tests). */
  delay: () => Promise<void>;
  threshold: number;
  dailyCap: number;
  /** Max LinkedIn people searches per day when web search is not confident (ADR-0012). 0 or unset turns it off. */
  searchCap?: number;
  now?: () => Date;
}

export interface Worker {
  /** Runs at most one due job. Returns false when nothing was run. */
  runOnce(): Promise<boolean>;
  /** Runs due jobs serially until none is due or the queue is paused. */
  runUntilIdle(): Promise<void>;
}

/** Random 20-90 s delay for production. */
export function humanDelay(): Promise<void> {
  const ms = 20_000 + Math.random() * 70_000;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ACT_STATUS: Record<ActOutcome, JobStatus> = {
  connected: "connected",
  pending: "pending",
  already_connected: "already_connected",
  checkpoint: "checkpoint",
};

export function createWorker(deps: WorkerDeps): Worker {
  const { store, runner, reporter, delay, threshold, dailyCap } = deps;
  const searchCap = deps.searchCap ?? 0;
  const now = deps.now ?? (() => new Date());

  const finish = async (id: number, status: JobStatus, patch?: Parameters<Store["setStatus"]>[2]): Promise<void> => {
    store.setStatus(id, status, patch);
    const job = store.getJob(id);
    if (!job) return;
    await reporter.notify(job);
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
      return;
    }
    const attempts = store.getJob(id)?.attempts ?? 0;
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
    if (job.linkedinUrl !== null) {
      // Confirmed by the owner: skip Resolve, keep dedupe, cap, delay and checkpoint.
      const name = job.candidates?.find((c) => c.linkedinUrl === job.linkedinUrl)?.name;
      return act(id, note, { linkedinUrl: job.linkedinUrl, name: name ?? null, confidence: job.confidence ?? 1 });
    }
    const resolved = await runner.resolve({ query, note });
    if (!resolved.ok) return fail(id, resolved.failure);

    let candidates;
    try {
      candidates = parseResolveOutput(resolved.value).candidates;
    } catch {
      return finish(id, "error");
    }
    let decision = decide(candidates, threshold);

    // Web search was not confident: one read-only LinkedIn people search, within the search cap (ADR-0012).
    if (decision.status !== "connect" && store.searchesToday() < searchCap) {
      store.recordSearch(id);
      await delay();
      const searched = await runner.searchLinkedIn({ query, note });
      // Auth and rate limits stop the job like Resolve does; a timeout or unknown error keeps the web answer.
      if (!searched.ok && (searched.failure === "auth_expired" || searched.failure === "rate_limit")) {
        return fail(id, searched.failure);
      }
      if (searched.ok && searched.value.kind === "checkpoint") {
        store.pause("linkedin checkpoint");
        return finish(id, "checkpoint");
      }
      if (searched.ok && searched.value.kind === "results") {
        try {
          const found = parseResolveOutput(searched.value.json).candidates;
          const seen = new Set(found.map((c) => c.linkedinUrl));
          decision = decide([...found, ...candidates.filter((c) => !seen.has(c.linkedinUrl))], threshold);
        } catch {
          // Unreadable search output: keep the web-search decision.
        }
      }
    }
    // No match is an answer, not a failure: report it as needs_confirmation with no candidates.
    if (decision.status === "error") return finish(id, "needs_confirmation", { candidates: [] });
    if (decision.status === "needs_confirmation") {
      const best = decision.candidates[0];
      return finish(id, "needs_confirmation", {
        candidates: decision.candidates,
        ...(best ? { confidence: best.confidence } : {}),
      });
    }

    return act(id, note, decision.top);
  };

  const act = async (
    id: number,
    note: string | null,
    top: Pick<ScoredCandidate, "linkedinUrl" | "confidence"> & { name: string | null },
  ): Promise<void> => {
    const patch = { confidence: top.confidence, linkedinUrl: top.linkedinUrl };
    const met = store.findMet(top.linkedinUrl);
    if (met) return finish(id, met.status, patch);
    if (store.capUsedToday() >= dailyCap) return finish(id, "cap_reached", patch);

    await delay();
    const acted = await runner.act({ linkedinUrl: top.linkedinUrl, note });
    if (!acted.ok) return fail(id, acted.failure);

    const status = ACT_STATUS[acted.value];
    if (status === "checkpoint") {
      store.pause("linkedin checkpoint");
    } else {
      store.recordMet({ linkedinUrl: top.linkedinUrl, name: top.name, jobId: id, status });
    }
    return finish(id, status, patch);
  };

  const runOnce = async (): Promise<boolean> => {
    const job = store.nextJob();
    if (!job) return false;
    await runJob(job);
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
