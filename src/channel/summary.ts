import type { Store } from "../store/store.js";
import type { Lang } from "./types.js";

export interface WeeklySummary {
  jobs: number;
  /** Nearest-rank p95 of (pushedAt - createdAt) in minutes; null when no job was pushed. */
  p95LatencyMin: number | null;
  /** Share of the week's jobs that needed the owner to pick a candidate. */
  confirmationRate: number;
  errors: number;
  capUsedToday: number;
  dailyCap: number;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function computeWeeklySummary(store: Store, opts: { now: Date; dailyCap: number }): WeeklySummary {
  const jobs = store.jobsSince(new Date(opts.now.getTime() - WEEK_MS).toISOString());
  const latencies = jobs
    .filter((j) => j.pushedAt !== null)
    .map((j) => (Date.parse(j.pushedAt as string) - Date.parse(j.createdAt)) / 60_000)
    .sort((a, b) => a - b);
  const p95 = latencies.length === 0 ? null : (latencies[Math.ceil(0.95 * latencies.length) - 1] ?? null);
  return {
    jobs: jobs.length,
    p95LatencyMin: p95,
    confirmationRate: jobs.length === 0 ? 0 : jobs.filter((j) => j.candidates !== null).length / jobs.length,
    errors: jobs.filter((j) => j.status === "error").length,
    capUsedToday: store.capUsedToday(),
    dailyCap: opts.dailyCap,
  };
}

export function renderSummary(s: WeeklySummary, lang: Lang): string {
  const pct = `${String(Math.round(s.confirmationRate * 100))}%`;
  const p95 = s.p95LatencyMin === null ? "n/a" : `${String(Math.round(s.p95LatencyMin * 10) / 10)} min`;
  const cap = `${String(s.capUsedToday)}/${String(s.dailyCap)}`;
  if (lang === "fr") {
    return [
      "Résumé de la semaine",
      `Demandes : ${String(s.jobs)}`,
      `Latence p95 : ${p95} (objectif 5 min)`,
      `Taux de confirmation : ${pct}`,
      `Erreurs : ${String(s.errors)}`,
      `Limite quotidienne utilisée aujourd'hui : ${cap}`,
    ].join("\n");
  }
  return [
    "Weekly summary",
    `Requests: ${String(s.jobs)}`,
    `p95 latency: ${p95} (target 5 min)`,
    `Confirmation rate: ${pct}`,
    `Errors: ${String(s.errors)}`,
    `Daily cap used today: ${cap}`,
  ].join("\n");
}
