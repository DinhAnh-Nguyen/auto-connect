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
import { createClaudeReader, createClaudeRunner } from "./runner/claude.js";
import { createDemoRunner } from "./runner/demo.js";
import { createCrmChat } from "./crm/chat.js";
import { createImportChat } from "./crm/import-chat.js";
import { createDraftTask, createFollowupChat, digestChore, reminderHook } from "./crm/followups.js";
import { openReminders } from "./crm/reminders.js";
import { createScheduler } from "./schedule/scheduler.js";
import { createSyncTask, staleChore, syncChore } from "./crm/sync.js";
import { createExtractTask, queueExtract } from "./crm/memory.js";
import { openDatabase } from "./store/db.js";
import { openPeopleStore } from "./store/people.js";
import { openStore } from "./store/store.js";
import { createWorker, humanDelay, timed } from "./worker/worker.js";
import { autoGateway, browserGateway, handoffGateway } from "./executor/gateway.js";
import { renderCard } from "./proposals/cards.js";
import { createProposalService } from "./proposals/service.js";
import { openProposals } from "./proposals/store.js";
import { invokeClaude } from "./agent/claude-agent.js";
import { openConversations } from "./agent/conversations.js";
import { createAgent } from "./agent/turn.js";
import { peopleTools } from "./tools/people-tools.js";
import { proposeTools } from "./tools/propose-tools.js";
import { createRegistry } from "./tools/registry.js";

function main(): void {
  const cfg = loadConfig(process.env);
  // DEMO_MODE=1: fake runner and a separate demo database, for recording a demo. Nothing reaches LinkedIn.
  const demo = process.env.DEMO_MODE === "1";
  if (demo) {
    cfg.dbPath = "data/demo.db";
    console.log("DEMO_MODE: fake runner, data/demo.db, no Claude, no browser, no LinkedIn");
  }
  if (cfg.dbPath !== ":memory:") mkdirSync(dirname(cfg.dbPath), { recursive: true });
  // One connection for the queue and the CRM, so both see the same migrated file (ADR-0016).
  const db = openDatabase(cfg.dbPath);
  const store = openStore({ path: cfg.dbPath, db, timeZone: cfg.timeZone });
  const people = openPeopleStore(db);
  const reminders = openReminders(db);
  const proposals = openProposals(db);
  const abort = new AbortController();
  // ADR-0018: in handoff mode nothing drives the browser: no Act, no people search, no sync.
  // In auto mode (the default) the bot clicks Connect while under DAILY_CAP, then hands over cards.
  const handoff = cfg.linkedinMode === "handoff";
  const searchCap = handoff ? 0 : cfg.searchCap;
  const syncCap = handoff ? 0 : cfg.syncCap;
  console.log(
    `LINKEDIN_MODE=${cfg.linkedinMode}${handoff ? ": you send everything yourself from a card" : `: the bot sends up to ${String(cfg.dailyCap)} invites a day itself, then cards (ADR-0002 risk)`}`,
  );

  // Telegram is optional: without its env vars the API and worker still run, with a silent channel.
  const useTelegram = Boolean(process.env.TELEGRAM_BOT_TOKEN) && Boolean(process.env.TELEGRAM_OWNER_CHAT_ID);
  const tg = useTelegram ? loadTelegramConfig(process.env) : undefined;
  const adapter = tg && createTelegramAdapter(tg);
  const runner = demo ? createDemoRunner() : createClaudeRunner();
  // Demo mode never reads LinkedIn: its reader sees an empty page (and SYNC_CAP defaults to 0 anyway).
  const reader = demo ? { sentInvitations: () => Promise.resolve({ ok: true as const, value: { kind: "page" as const, profileUrls: [] } }) } : createClaudeReader();
  const sender = adapter?.sender ?? { send: () => Promise.resolve() };
  const followupDeps = { store, people, reminders, sender, timeZone: cfg.timeZone, followupDays: cfg.followupDays };
  const proposalService = createProposalService({
    proposals,
    people,
    store,
    sender,
    reminders,
    threshold: cfg.threshold,
    dailyCap: cfg.dailyCap,
    timeZone: cfg.timeZone,
    // An invite the owner sent from a connect job's card: remember the meeting, as Act's afterConnect did.
    onDone: (p) => {
      const job = p.jobId === null ? undefined : store.getJob(p.jobId);
      if (job && p.kind === "connect") queueExtract(store, job);
    },
  });
  // ADR-0018: the conversational agent. It reads the CRM and proposes cards; it never touches LinkedIn.
  // Off in DEMO_MODE, which never starts Claude.
  const agent = demo
    ? undefined
    : createAgent({
        store,
        people,
        proposals,
        proposalService,
        conversations: openConversations(db),
        registry: createRegistry([...peopleTools(people), ...proposeTools(proposalService)]),
        sender,
        timeZone: cfg.timeZone,
        invoke: (inv) => invokeClaude(inv),
      });
  const crm = createCrmChat({
    db,
    store,
    people,
    sender,
    timeZone: cfg.timeZone,
    extensions: [createImportChat({ db, people, sender }), createFollowupChat(followupDeps)],
  });
  const channel = createChannel({
    crm,
    store,
    sender,
    ownerChatId: tg?.ownerChatId ?? "",
    dailyCap: cfg.dailyCap,
    searchCap,
    proposals: proposalService,
    ...(agent && { agent }),
    cardsForJob: (job) => {
      const p = proposals.latestForJob(job.id);
      return p?.status === "shown" ? renderCard(p) : [];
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

  const workerDelay = demo ? () => new Promise<void>((r) => setTimeout(r, 1500)) : humanDelay;
  // The random wait before every bot click (ADR-0013); the browser adapter owns it.
  const actDelay = (): Promise<void> => timed(0, "act_delay", workerDelay);

  const worker = createWorker({
    store,
    runner,
    reporter: { notify: (job) => channel.report(job), notice: (kind, job) => channel.notice(kind, job) },
    delay: workerDelay,
    threshold: cfg.threshold,
    dailyCap: cfg.dailyCap,
    searchCap,
    gateway: handoff ? handoffGateway(proposalService) : autoGateway(proposalService, browserGateway(runner, actDelay)),
    tasks: {
      extract: createExtractTask({
        db,
        store,
        people,
        runner,
        sender,
        timeZone: cfg.timeZone,
        onPromises: reminderHook(reminders, cfg.followupDays),
      }),
      // Messages are always cards until C14 (send it for me) is built, in both modes.
      draft: createDraftTask({ ...followupDeps, runner, proposals: proposalService }),
      ...(agent && { agent: agent.task }),
      sync: createSyncTask({ store, people, reader, sender, syncCap, delay: demo ? () => Promise.resolve() : humanDelay, timeZone: cfg.timeZone }),
    },
    afterConnect: (job) => {
      queueExtract(store, job);
    },
  });

  const server = createServer(createApiHandler({ store, authToken: cfg.authToken }));
  server.listen(cfg.port, cfg.host, () => {
    console.log(`auto-connect listening on ${cfg.host}:${String(cfg.port)}`);
  });

  let working = false;
  const tick = setInterval(() => {
    void scheduler.tick();
    if (working) return;
    working = true;
    worker
      .runUntilIdle()
      .catch((e: unknown) => {
        console.error("worker error", e);
      })
      .finally(() => {
        working = false;
      });
  }, cfg.pollIntervalMs);

  // Every timed job lives in the database-backed scheduler, so a restart or a sleeping laptop loses nothing (C10).
  const scheduler = createScheduler({
    meta: store,
    timeZone: cfg.timeZone,
    quietStart: cfg.quietStart,
    quietEnd: cfg.quietEnd,
    chores: [
      digestChore(followupDeps),
      staleChore({ store, people, sender }),
      syncChore({ store, people, syncCap, timeZone: cfg.timeZone }),
      { name: "weekly_summary", hourLocal: 9, weekday: 1, proactive: true, run: () => channel.sendWeeklySummary() },
    ],
  });

  if (adapter) {
    void adapter.run({ onMessage: (m) => channel.handleMessage(m), onTap: (t) => channel.handleTap(t) }, abort.signal);
  }

  const stop = (): void => {
    abort.abort();
    clearInterval(tick);
    void agent?.bridge.close();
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
