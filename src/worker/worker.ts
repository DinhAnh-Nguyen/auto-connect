import { decide, parseResolveOutput } from "../resolve/index.js";
import type { ActOutcome, Reporter, Runner, RunnerFailure } from "../runner/types.js";
import type { JobStatus, Store } from "../store/store.js";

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
  const now = deps.now ?? (() => new Date());

  const finish = async (id: number, status: JobStatus, patch?: Parameters<Store["setStatus"]>[2]): Promise<void> => {
    store.setStatus(id, status, patch);
    const job = store.getJob(id);
    if (!job) return;
    await reporter.notify(job);
    store.markPushed(id);
  };

  const fail = async (id: number, failure: RunnerFailure): Promise<void> => {
    if (failure === "auth_expired") {
      store.pause("claude auth expired");
      await finish(id, "paused");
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

  const runJob = async (id: number, query: string, note: string | null): Promise<void> => {
    store.setStatus(id, "running");
    const resolved = await runner.resolve({ query, note });
    if (!resolved.ok) return fail(id, resolved.failure);

    let decision;
    try {
      decision = decide(parseResolveOutput(resolved.value).candidates, threshold);
    } catch {
      return finish(id, "error");
    }
    if (decision.status === "error") return finish(id, "error");
    if (decision.status === "needs_confirmation") {
      const best = decision.candidates[0];
      return finish(id, "needs_confirmation", {
        candidates: decision.candidates,
        ...(best ? { confidence: best.confidence } : {}),
      });
    }

    const { top } = decision;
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
    await runJob(job.id, job.query, job.note);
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
