import { describe, expect, it } from "vitest";
import { createScheduler, inQuietHours, lastRunKey, type Chore, type MetaStore } from "./scheduler.js";

const TZ = "America/Toronto";
const quietLog = (): void => {};

function createMemoryMeta(backing = new Map<string, string>()): MetaStore {
  return {
    getMeta(key: string): string | undefined {
      return backing.get(key);
    },
    setMeta(key: string, value: string | undefined): void {
      if (value === undefined) {
        backing.delete(key);
      } else {
        backing.set(key, value);
      }
    },
  };
}

interface Clock {
  now: () => Date;
  set: (iso: string) => void;
}

function createClock(iso: string): Clock {
  let current = new Date(iso);
  return {
    now: () => current,
    set: (nextIso: string) => {
      current = new Date(nextIso);
    },
  };
}

interface CountingChore {
  chore: Chore;
  readonly runs: number;
}

function createChore(opts: {
  name: string;
  hourLocal: number;
  proactive: boolean;
  weekday?: number;
}): CountingChore {
  let runs = 0;
  const chore: Chore = {
    name: opts.name,
    hourLocal: opts.hourLocal,
    proactive: opts.proactive,
    ...(opts.weekday !== undefined ? { weekday: opts.weekday } : {}),
    run: () => {
      runs += 1;
      return Promise.resolve();
    },
  };
  return {
    chore,
    get runs(): number {
      return runs;
    },
  };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("scheduler", () => {
  it("runs a daily chore once per local day", async () => {
    const meta = createMemoryMeta();
    const clock = createClock("2026-12-08T14:30:00Z");
    const daily = createChore({ name: "daily", hourLocal: 9, proactive: false });
    const scheduler = createScheduler({
      meta,
      chores: [daily.chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });

    await scheduler.tick();
    expect(daily.runs).toBe(1);

    await scheduler.tick();
    expect(daily.runs).toBe(1);

    clock.set("2026-12-09T14:30:00Z");
    await scheduler.tick();
    expect(daily.runs).toBe(2);
  });

  it("does not run before its hour", async () => {
    const meta = createMemoryMeta();
    const clock = createClock("2026-12-08T13:30:00Z");
    const daily = createChore({ name: "daily", hourLocal: 9, proactive: false });
    const scheduler = createScheduler({
      meta,
      chores: [daily.chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });

    await scheduler.tick();
    expect(daily.runs).toBe(0);
  });

  it("survives a restart", async () => {
    const backing = new Map<string, string>();
    const clock = createClock("2026-12-08T14:30:00Z");
    const daily = createChore({ name: "daily", hourLocal: 9, proactive: false });

    const schedulerA = createScheduler({
      meta: createMemoryMeta(backing),
      chores: [daily.chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });
    await schedulerA.tick();
    expect(daily.runs).toBe(1);

    const schedulerB = createScheduler({
      meta: createMemoryMeta(backing),
      chores: [daily.chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });
    await schedulerB.tick();
    expect(daily.runs).toBe(1);
  });

  it("runs once when laptop wakes up past the scheduled hour", async () => {
    const meta = createMemoryMeta();
    const clock = createClock("2026-12-08T20:00:00Z");
    const daily = createChore({ name: "daily", hourLocal: 9, proactive: false });
    const scheduler = createScheduler({
      meta,
      chores: [daily.chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });

    await scheduler.tick();
    expect(daily.runs).toBe(1);
  });

  it("delays a proactive chore during quiet hours without blocking non-proactive chores", async () => {
    const meta = createMemoryMeta();
    const clock = createClock("2026-12-09T03:30:00Z");
    const proactive = createChore({ name: "proactive", hourLocal: 9, proactive: true });
    const silent = createChore({ name: "silent", hourLocal: 9, proactive: false });
    const scheduler = createScheduler({
      meta,
      chores: [proactive.chore, silent.chore],
      timeZone: TZ,
      quietStart: 21,
      quietEnd: 8,
      now: clock.now,
      log: quietLog,
    });

    await scheduler.tick();
    expect(proactive.runs).toBe(0);
    expect(silent.runs).toBe(1);

    clock.set("2026-12-09T14:00:00Z");
    await scheduler.tick();
    expect(proactive.runs).toBe(1);
  });

  it("evaluates inQuietHours for wrapping, non-wrapping, and empty windows", () => {
    expect(inQuietHours(21, 21, 8)).toBe(true);
    expect(inQuietHours(23, 21, 8)).toBe(true);
    expect(inQuietHours(0, 21, 8)).toBe(true);
    expect(inQuietHours(7, 21, 8)).toBe(true);
    expect(inQuietHours(8, 21, 8)).toBe(false);
    expect(inQuietHours(12, 21, 8)).toBe(false);
    expect(inQuietHours(20, 21, 8)).toBe(false);

    expect(inQuietHours(13, 13, 15)).toBe(true);
    expect(inQuietHours(14, 13, 15)).toBe(true);
    expect(inQuietHours(15, 13, 15)).toBe(false);

    expect(inQuietHours(9, 9, 9)).toBe(false);
    expect(inQuietHours(0, 9, 9)).toBe(false);
  });

  it("runs once per local day on spring-forward and fall-back DST change days", async () => {
    const springMeta = createMemoryMeta();
    const springClock = createClock("2026-03-08T13:30:00Z");
    const springChore = createChore({ name: "daily", hourLocal: 9, proactive: false });
    const springScheduler = createScheduler({
      meta: springMeta,
      chores: [springChore.chore],
      timeZone: TZ,
      now: springClock.now,
      log: quietLog,
    });

    await springScheduler.tick();
    expect(springChore.runs).toBe(1);

    springClock.set("2026-03-08T23:00:00Z");
    await springScheduler.tick();
    expect(springChore.runs).toBe(1);

    const fallMeta = createMemoryMeta();
    const fallClock = createClock("2026-11-01T14:30:00Z");
    const fallChore = createChore({ name: "daily", hourLocal: 9, proactive: false });
    const fallScheduler = createScheduler({
      meta: fallMeta,
      chores: [fallChore.chore],
      timeZone: TZ,
      now: fallClock.now,
      log: quietLog,
    });

    await fallScheduler.tick();
    expect(fallChore.runs).toBe(1);

    fallClock.set("2026-11-01T22:00:00Z");
    await fallScheduler.tick();
    expect(fallChore.runs).toBe(1);
  });

  it("runs the chore once when two ticks overlap", async () => {
    const meta = createMemoryMeta();
    const clock = createClock("2026-12-08T14:30:00Z");
    const gate = createDeferred();
    let runs = 0;
    const chore: Chore = {
      name: "slow",
      hourLocal: 9,
      proactive: false,
      async run() {
        runs += 1;
        await gate.promise;
      },
    };
    const scheduler = createScheduler({
      meta,
      chores: [chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });

    const first = scheduler.tick();
    const second = scheduler.tick();
    gate.resolve();
    await Promise.all([first, second]);

    expect(runs).toBe(1);
  });

  it("records a throwing chore as run for the day to avoid a retry storm", async () => {
    const meta = createMemoryMeta();
    const clock = createClock("2026-12-08T14:30:00Z");
    let runs = 0;
    const chore: Chore = {
      name: "flaky",
      hourLocal: 9,
      proactive: false,
      run: () => {
        runs += 1;
        return Promise.reject(new Error("boom"));
      },
    };
    const scheduler = createScheduler({
      meta,
      chores: [chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });

    await scheduler.tick();
    await scheduler.tick();

    expect(runs).toBe(1);
    expect(meta.getMeta(lastRunKey("flaky"))).toBe("2026-12-08");
  });

  it("runs a weekly chore only on its configured local weekday", async () => {
    const meta = createMemoryMeta();
    const clock = createClock("2026-12-08T14:30:00Z");
    const weekly = createChore({ name: "weekly", hourLocal: 9, weekday: 1, proactive: false });
    const scheduler = createScheduler({
      meta,
      chores: [weekly.chore],
      timeZone: TZ,
      now: clock.now,
      log: quietLog,
    });

    await scheduler.tick();
    expect(weekly.runs).toBe(0);

    clock.set("2026-12-14T14:30:00Z");
    await scheduler.tick();
    expect(weekly.runs).toBe(1);
  });
});
