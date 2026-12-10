import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { createApiHandler } from "./api/api.js";
import { createChannel } from "./channel/channel.js";
import { chosenPerson } from "./channel/replies.js";
import { loadTelegramConfig } from "./channel/config.js";
import { createTelegramAdapter } from "./channel/telegram.js";
import { loadConfig } from "./config.js";
import { confirmJob } from "./jobs/confirm.js";
import { createClaudeRunner } from "./runner/claude.js";
import { createDemoRunner } from "./runner/demo.js";
import { openStore } from "./store/store.js";
import { createWorker, humanDelay } from "./worker/worker.js";

function main(): void {
  const cfg = loadConfig(process.env);
  // DEMO_MODE=1: fake runner and a separate demo database, for recording a demo. Nothing reaches LinkedIn.
  const demo = process.env.DEMO_MODE === "1";
  if (demo) {
    cfg.dbPath = "data/demo.db";
    console.log("DEMO_MODE: fake runner, data/demo.db, no Claude, no browser, no LinkedIn");
  }
  if (cfg.dbPath !== ":memory:") mkdirSync(dirname(cfg.dbPath), { recursive: true });
  const store = openStore({ path: cfg.dbPath, timeZone: cfg.timeZone });
  // A crash mid-step: message sends become "unknown" (never retried), everything else runs again.
  const lost = store.recoverRunning();
  const abort = new AbortController();

  // Telegram is optional: without its env vars the API and worker still run, with a silent channel.
  const useTelegram = Boolean(process.env.TELEGRAM_BOT_TOKEN) && Boolean(process.env.TELEGRAM_OWNER_CHAT_ID);
  const tg = useTelegram ? loadTelegramConfig(process.env) : undefined;
  const adapter = tg && createTelegramAdapter(tg);
  const runner = demo ? createDemoRunner() : createClaudeRunner();
  const channel = createChannel({
    store,
    sender: adapter?.sender ?? { send: () => Promise.resolve() },
    ownerChatId: tg?.ownerChatId ?? "",
    dailyCap: cfg.dailyCap,
    messageCap: cfg.messageCap,
    searchCap: cfg.searchCap,
    draftMessage: async (job, previous, instruction) => {
      const res = await runner.draftMessage({
        query: job.query,
        ...chosenPerson(job),
        summary: job.result,
        ...(instruction !== undefined && { instruction, previous }),
      });
      return res.ok ? res.value : null;
    },
    draftNote: async (job, instruction) => {
      const res = await runner.draftNote({
        query: job.query,
        ...chosenPerson(job),
        ...(instruction !== undefined && { instruction, previous: job.draftNote }),
      });
      return res.ok ? res.value : null;
    },
  });
  channel.onConfirm = (jobId, linkedinUrl) => {
    confirmJob(store, jobId, linkedinUrl);
  };

  const worker = createWorker({
    store,
    runner,
    reporter: { notify: (job) => channel.report(job), notice: (kind, job) => channel.notice(kind, job) },
    delay: demo ? () => new Promise((r) => setTimeout(r, 1500)) : humanDelay,
    threshold: cfg.threshold,
    dailyCap: cfg.dailyCap,
    messageCap: cfg.messageCap,
    searchCap: cfg.searchCap,
  });
  for (const job of lost) void channel.report(job);

  const server = createServer(createApiHandler({ store, authToken: cfg.authToken }));
  server.listen(cfg.port, cfg.host, () => {
    console.log(`auto-connect listening on ${cfg.host}:${String(cfg.port)}`);
  });

  let working = false;
  const tick = setInterval(() => {
    if (working) return;
    working = true;
    worker
      .runUntilIdle()
      .then(() => channel.sweepSessions())
      .catch((e: unknown) => {
        console.error("worker error", e);
      })
      .finally(() => {
        working = false;
      });
  }, cfg.pollIntervalMs);

  if (adapter) {
    void adapter.run({ onMessage: (m) => channel.handleMessage(m), onTap: (t) => channel.handleTap(t) }, abort.signal);
  }

  const stop = (): void => {
    abort.abort();
    clearInterval(tick);
    server.close();
    store.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

try {
  main();
} catch (e) {
  console.error(e);
  process.exit(1);
}
