import type { Candidate, ScoredCandidate } from "../resolve/index.js";
import { decide, parseResolveOutput } from "../resolve/index.js";
import { browserGateway, type LinkedInGateway } from "../executor/gateway.js";
import type { ActOutcome, Reporter, Runner, RunnerFailure } from "../runner/types.js";
import { canonicalOrSelf } from "../crm/url.js";
import type { Job, JobKind, JobStatus, Store } from "../store/store.js";

/** Background job kinds: they never count against the cap and never send a connect reply. */
export type TaskKind = Exclude<JobKind, "connect">;

/** How a background job ended. A checkpoint pauses the queue exactly as it does for Act. */
export type TaskOutcome = { ok: true } | { ok: false; failure: RunnerFailure | "checkpoint" };

export type TaskHandler = (job: Job) => Promise<TaskOutcome>;

/** Connect results after which the person is worth remembering (ADR-0016). */
const REMEMBER_AFTER: ReadonlySet<JobStatus> = new Set(["connected", "pending", "already_connected"]);

/** Retry delays after a timeout or rate limit; once exhausted the job errors. */
export const BACKOFF_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000] as const;

export interface WorkerDeps {
  store: Store;
  runner: Runner;
  reporter: Reporter;
  /** Waits the random pre-Act delay (5-15 s in prod, instant in tests). */
  delay: () => Promise<void>;
  threshold: number;
  dailyCap: number;
  /** Max LinkedIn people searches per day, run alongside web Resolve (ADR-0012, ADR-0013). 0 or unset turns it off. */
  searchCap?: number;
  /** Handlers for background job kinds (ADR-0016). A kind with no handler fails its job as an error. */
  tasks?: Partial<Record<TaskKind, TaskHandler>>;
  /** Called once a connect job ends in connected, pending or already_connected (e.g. to queue memory extraction). */
  afterConnect?: (job: Job) => void;
  /**
   * Where the LinkedIn action goes (ADR-0018). Handoff turns it into a card for the owner; browser clicks.
   * Defaults to the browser adapter over `runner.act` with `delay`, which is what the bot did before A4.
   */
  gateway?: LinkedInGateway;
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

/** A policy refusal at handoff time, as the job status the owner already knows how to read. */
const DENIED_STATUS: Partial<Record<string, JobStatus>> = { cap: "cap_reached", already_connected: "already_connected", already_invited: "pending" };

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
  const gateway = deps.gateway ?? browserGateway(runner, () => timed(0, "act_delay", delay));
  const searchCap = deps.searchCap ?? 0;
  const now = deps.now ?? (() => new Date());

  const finish = async (id: number, status: JobStatus, patch?: Parameters<Store["setStatus"]>[2]): Promise<void> => {
    store.setStatus(id, status, patch);
    const job = store.getJob(id);
    if (!job) return;
    await timed(id, "notify", () => reporter.notify(job));
    store.markPushed(id);
    if (REMEMBER_AFTER.has(status)) {
      try {
        deps.afterConnect?.(job);
      } catch (e) {
        // Memory is a bonus: a failure here must never change the invite's result.
        console.error(`job ${String(id)} afterConnect failed`, e);
      }
    }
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
    if (job.linkedinUrl !== null) {
      // Confirmed by the owner: skip Resolve, keep dedupe, cap, delay and checkpoint.
      const name = job.candidates?.find((c) => c.linkedinUrl === job.linkedinUrl)?.name;
      return act(id, note, { linkedinUrl: job.linkedinUrl, name: name ?? null, confidence: job.confidence ?? 1 });
    }
    // Web Resolve and the capped LinkedIn search run at the same time, to keep a request near 90 s (ADR-0013).
    const searching = store.searchesToday() < searchCap;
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
    // Compare canonical forms, so "linkedin.com/in/Ada" from the web and ".../in/ada/" from the search are one person.
    const seen = new Set((found ?? []).map((c) => canonicalOrSelf(c.linkedinUrl)));
    const decision = decide([...(found ?? []), ...web.filter((c) => !seen.has(canonicalOrSelf(c.linkedinUrl)))], threshold);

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
    if (met) return finish(id, met.status, patch);
    // The raw browser adapter (tests, no policy) keeps the worker's own cap. Auto and handoff ask the policy,
    // which counts the owner's card invites too and turns an over-cap invite into a card.
    if (gateway.mode === "browser" && store.capUsedToday() >= dailyCap) return finish(id, "cap_reached", patch);
    // No note decided yet (null): ask the owner first. "" means they chose to send without one.
    if (note === null) return finish(id, "needs_note", found ? { ...patch, candidates: found } : patch);

    const target = { linkedinUrl: top.linkedinUrl, name: top.name, confidence: top.confidence, ownerPicked: found === undefined };
    const current = store.getJob(id);
    if (!current) return;
    const outcome = await timed(id, gateway.mode === "handoff" ? "handoff" : "act", () => gateway.connect(current, target, note));
    // Over the cap in auto mode: the job ends as cap_reached, and the channel shows the card with it.
    if (outcome.kind === "handoff") return finish(id, outcome.reason === "cap" ? "cap_reached" : "handoff", patch);
    if (outcome.kind === "denied") {
      console.error(`job ${String(id)} policy denied: ${outcome.rule}`);
      return finish(id, DENIED_STATUS[outcome.rule] ?? "error", patch);
    }
    const acted = outcome.result;
    if (!acted.ok) return fail(id, acted.failure);

    const status = ACT_STATUS[acted.value];
    if (status === "checkpoint") {
      store.pause("linkedin checkpoint");
    } else {
      store.recordMet({ linkedinUrl: top.linkedinUrl, name: top.name, jobId: id, status });
    }
    return finish(id, status, patch);
  };

  /** Runs one background job. Failures stay quiet (no connect-style reply), except a pause or a checkpoint. */
  const runTask = async (job: Job, kind: TaskKind): Promise<void> => {
    const handler = deps.tasks?.[kind];
    store.setStatus(job.id, "running");
    if (!handler) {
      console.error(`job ${String(job.id)}: no handler for kind ${kind}`);
      store.setStatus(job.id, "error");
      return;
    }
    let outcome: TaskOutcome;
    try {
      outcome = await timed(job.id, kind, () => handler(job));
    } catch (e) {
      console.error(`job ${String(job.id)} ${kind} threw`, e);
      outcome = { ok: false, failure: "error" };
    }
    if (outcome.ok) {
      store.setStatus(job.id, "done");
      return;
    }
    switch (outcome.failure) {
      case "checkpoint":
        store.pause("linkedin checkpoint");
        await finish(job.id, "checkpoint");
        return;
      case "auth_expired":
        await fail(job.id, "auth_expired");
        return;
      case "error":
        store.setStatus(job.id, "error");
        return;
      case "timeout":
      case "rate_limit": {
        const wait = BACKOFF_MS[store.getJob(job.id)?.attempts ?? 0];
        if (wait === undefined) store.setStatus(job.id, "error");
        else store.requeue(job.id, new Date(now().getTime() + wait));
        return;
      }
    }
  };

  const dispatch = (job: Job): Promise<void> => {
    switch (job.kind) {
      case "connect":
        return runJob(job);
      case "extract":
      case "draft":
      case "sync":
      case "agent":
        return runTask(job, job.kind);
      default: {
        // Exhaustive: adding a JobKind without a branch here is a compile error.
        const unknownKind: never = job.kind;
        throw new Error(`unknown job kind ${String(unknownKind)}`);
      }
    }
  };

  const runOnce = async (): Promise<boolean> => {
    const job = store.nextJob();
    if (!job) return false;
    await timed(job.id, `total (queued ${((now().getTime() - Date.parse(job.createdAt)) / 1000).toFixed(1)}s before start)`, () => dispatch(job));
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
