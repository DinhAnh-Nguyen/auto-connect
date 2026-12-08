import { localDate, localHour, localWeekday } from "../crm/time.js";

/**
 * Durable daily chores (ADR-0016, C10). A pill organiser, not a kitchen timer: nothing waits in memory.
 * Every tick asks "has this chore run on today's local date, and is it past its hour?", and the answer
 * lives in the `meta` table, so a restart, a crash or a sleeping laptop changes nothing.
 */
export interface Chore {
  /** Stable key; `meta.last_run:<name>` holds the local date it last ran. */
  name: string;
  /** Local hour (0-23, in TIMEZONE) from which the chore may run. */
  hourLocal: number;
  /** 0 = Sunday ... 6 = Saturday. Set for a weekly chore; omit for a daily one. */
  weekday?: number;
  /** Messages the owner unprompted, so it waits out quiet hours. */
  proactive: boolean;
  run(now: Date): Promise<void>;
}

/** The slice of the store the scheduler needs. */
export interface MetaStore {
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string | undefined): void;
}

export interface SchedulerDeps {
  meta: MetaStore;
  chores: readonly Chore[];
  timeZone: string;
  /** Quiet hours, local: no proactive message from quietStart until quietEnd. Defaults 21 and 8. */
  quietStart?: number;
  quietEnd?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface Scheduler {
  /** Runs every chore that is due. Overlapping calls return at once (see `busy`). */
  tick(): Promise<void>;
}

export const lastRunKey = (name: string): string => `last_run:${name}`;

/** True when `hour` falls in [start, end), wrapping past midnight when start > end (21 -> 8). */
export function inQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const now = deps.now ?? (() => new Date());
  const quietStart = deps.quietStart ?? 21;
  const quietEnd = deps.quietEnd ?? 8;
  const log = deps.log ?? ((line: string) => { console.log(line); });
  // setInterval doesn't wait for an async callback: without this flag a slow Telegram send would let the
  // next tick start the same chore again before the first one recorded that it ran.
  let busy = false;

  const due = (chore: Chore, at: Date): boolean => {
    const today = localDate(at, deps.timeZone);
    if (deps.meta.getMeta(lastRunKey(chore.name)) === today) return false;
    const hour = localHour(at, deps.timeZone);
    if (hour < chore.hourLocal) return false;
    if (chore.weekday !== undefined && localWeekday(at, deps.timeZone) !== chore.weekday) return false;
    if (chore.proactive && inQuietHours(hour, quietStart, quietEnd)) return false;
    return true;
  };

  return {
    async tick() {
      if (busy) return;
      busy = true;
      try {
        for (const chore of deps.chores) {
          const at = now();
          if (!due(chore, at)) continue;
          // Recorded before running: at most once a day. A failed digest is skipped, never repeated every tick.
          deps.meta.setMeta(lastRunKey(chore.name), localDate(at, deps.timeZone));
          try {
            await chore.run(at);
            log(`chore ${chore.name} ran`);
          } catch (e) {
            log(`chore ${chore.name} failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      } finally {
        busy = false;
      }
    },
  };
}
