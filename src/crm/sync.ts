import type { Reply, Sender } from "../channel/types.js";
import type { LinkedInReader } from "../runner/types.js";
import type { Chore } from "../schedule/scheduler.js";
import type { PeopleStore, Person } from "../store/people.js";
import type { Lang, Store } from "../store/store.js";
import type { TaskHandler } from "../worker/worker.js";
import { followupsOff } from "./followups.js";
import { STALE_AFTER_DAYS } from "./state.js";
import { localDate } from "./time.js";
import { canonicalUrl } from "./url.js";

/**
 * Acceptance sync (ADR-0016, C12): at most SYNC_CAP (0 or 1) read-only views of the Sent invitations
 * page a day, to learn which invites were accepted without visiting anyone's profile. Ships with
 * SYNC_CAP=0 until the spike in docs/spike-notes.md has been run on the real account.
 */

export type SyncResult =
  /** Zero links while invites are pending: the read failed, so nothing changes. */
  | { kind: "empty_read" }
  /** None of our pending invites is on the page: no watermark, so nothing can be concluded. */
  | { kind: "no_watermark" }
  | { kind: "applied"; accepted: Person[] };

/**
 * The watermark rule. The page shows only the newest invites. Among our pending invites that ARE on the
 * page, the oldest one's send time is the watermark: every pending invite sent after it would be on the
 * page if it were still pending, so if it's missing it was accepted. Invites sent before the watermark may
 * simply be below the fold, so they stay as they are. (Like seeing only the top of a pile of letters.)
 */
export function applySentPage(people: PeopleStore, profileUrls: readonly string[], nowIso: string): SyncResult {
  const pending = people.byState(["invited", "stale"]);
  const onPage = new Set(profileUrls.map(canonicalUrl).filter((u) => u !== null));
  if (onPage.size === 0) return pending.length ? { kind: "empty_read" } : { kind: "applied", accepted: [] };
  const urlOf = (p: Person) => (p.linkedinUrl === null ? null : canonicalUrl(p.linkedinUrl));
  const seen = pending.filter((p) => {
    const url = urlOf(p);
    return url !== null && onPage.has(url);
  });
  const stamps = seen.map((p) => p.invitedAt).filter((t) => t !== null);
  if (stamps.length === 0) return pending.length ? { kind: "no_watermark" } : { kind: "applied", accepted: [] };
  const watermark = stamps.reduce((a, b) => (a < b ? a : b));
  const accepted: Person[] = [];
  for (const p of pending) {
    const url = urlOf(p);
    if (url === null || onPage.has(url) || p.invitedAt === null || p.invitedAt <= watermark) continue;
    if (people.applySignal(p.id, "missing_from_sent", nowIso)) accepted.push(p);
  }
  return { kind: "applied", accepted };
}

const EMPTY_NOTICE_KEY = "crm.sync_empty_noticed";
const SYNC_DAY_KEY = "crm.sync_day";

const T = {
  en: {
    accepted: (names: string) => `Accepted your invite: ${names}.`,
    empty: "I looked at your Sent invitations page and it came back empty, which doesn't match the invites I know are pending. I changed nothing and will try again tomorrow.",
    stale: (names: string) => `Still pending after ${String(STALE_AFTER_DAYS)} days: ${names}. If you want, withdraw them by hand on LinkedIn; I never withdraw invites.`,
  },
  fr: {
    accepted: (names: string) => `Ont accepté votre invitation : ${names}.`,
    empty: "J'ai consulté votre page d'invitations envoyées et elle était vide, ce qui ne correspond pas aux invitations que je sais en attente. Je n'ai rien changé et je réessaierai demain.",
    stale: (names: string) => `Toujours en attente après ${String(STALE_AFTER_DAYS)} jours : ${names}. Si vous voulez, retirez-les vous-même sur LinkedIn ; je ne retire jamais d'invitation.`,
  },
} as const;

const plain = (text: string): Reply => ({ text, urgent: false, buttons: [] });
const names = (ps: Person[]): string => ps.map((p) => p.name || "?").join(", ");

export interface SyncDeps {
  store: Store;
  people: PeopleStore;
  reader: LinkedInReader;
  sender: Sender;
  /** 0 = off. The reader is never called when it is 0. */
  syncCap: number;
  /** The same random pre-browser delay Act uses (5-15 s in production). */
  delay: () => Promise<void>;
  timeZone: string;
  now?: () => Date;
}

/** The `sync` job handler. Rails in code: the cap, the delay, and a checkpoint pauses the whole queue. */
export function createSyncTask(deps: SyncDeps): TaskHandler {
  const now = deps.now ?? (() => new Date());
  return async (job) => {
    if (deps.syncCap <= 0) return { ok: true };
    const today = localDate(now(), deps.timeZone);
    // The cap is enforced here, not only by the chore: a second sync job on the same day reads nothing.
    if (deps.store.getMeta(SYNC_DAY_KEY) === today) return { ok: true };
    if (deps.people.byState(["invited", "stale"]).length === 0) return { ok: true };
    deps.store.setMeta(SYNC_DAY_KEY, today);
    await deps.delay();
    const read = await deps.reader.sentInvitations();
    if (!read.ok) return { ok: false, failure: read.failure };
    if (read.value.kind === "checkpoint") return { ok: false, failure: "checkpoint" };
    const result = applySentPage(deps.people, read.value.profileUrls, now().toISOString());
    const lang: Lang = job.lang;
    if (result.kind === "empty_read") {
      // Told once until a read works again, so a broken page doesn't nag every day.
      if (deps.store.getMeta(EMPTY_NOTICE_KEY) === undefined) {
        deps.store.setMeta(EMPTY_NOTICE_KEY, today);
        await deps.sender.send(plain(T[lang].empty));
      }
      return { ok: true };
    }
    deps.store.setMeta(EMPTY_NOTICE_KEY, undefined);
    if (result.kind === "applied" && result.accepted.length) await deps.sender.send(plain(T[lang].accepted(names(result.accepted))));
    return { ok: true };
  };
}

/** Daily: queue one sync job when the cap allows and an invite is pending. Not proactive by itself. */
export function syncChore(deps: Pick<SyncDeps, "store" | "people" | "syncCap" | "timeZone">, hourLocal = 10): Chore {
  return {
    name: "acceptance_sync",
    hourLocal,
    proactive: false,
    run(at) {
      if (deps.syncCap <= 0 || deps.people.byState(["invited", "stale"]).length === 0) return Promise.resolve();
      const today = localDate(at, deps.timeZone);
      deps.store.enqueue({ kind: "sync", query: `acceptance sync ${today}`, idempotencyKey: `sync:${today}`, lang: deps.store.lastJob()?.lang ?? "en" });
      return Promise.resolve();
    },
  };
}

/** Daily, local only (no LinkedIn): invites pending for 21 days become stale, and the owner hears once. */
export function staleChore(deps: Pick<SyncDeps, "store" | "people" | "sender">, hourLocal = 9): Chore {
  return {
    name: "stale_invites",
    hourLocal,
    proactive: true,
    async run(at) {
      const cutoff = new Date(at.getTime() - STALE_AFTER_DAYS * 24 * 60 * 60_000).toISOString();
      const aged = deps.people
        .byState(["invited"])
        .filter((p) => p.invitedAt !== null && p.invitedAt <= cutoff && deps.people.applySignal(p.id, "aged_out", at.toISOString()));
      if (aged.length && !followupsOff(deps.store)) {
        await deps.sender.send(plain(T[deps.store.lastJob()?.lang ?? "en"].stale(names(aged))));
      }
    },
  };
}
