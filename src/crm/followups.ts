import { z } from "zod";
import type { CrmChat } from "../channel/channel.js";
import type { Button, Reply, Sender } from "../channel/types.js";
import type { ProposalService } from "../proposals/service.js";
import type { Runner } from "../runner/types.js";
import type { Chore } from "../schedule/scheduler.js";
import type { PeopleStore, Person } from "../store/people.js";
import type { Lang, Store } from "../store/store.js";
import type { TaskHandler } from "../worker/worker.js";
import type { Applied } from "./extract.js";
import { dueDate, DIGEST_BUTTONS, renderDigest, reminderText, type Reminder, type Reminders } from "./reminders.js";
import { localDate } from "./time.js";
import { canonicalUrl } from "./url.js";

/**
 * Follow-up nudges (ADR-0016, C11). Everything here talks to the owner only: the Sender has no
 * recipient parameter, so there is no way to address a contact. Drafted messages are shown for the
 * owner to copy and send by hand; the bot never sends them.
 */

const FOLLOWUPS_OFF_KEY = "crm.followups_off";

export interface FollowupDeps {
  store: Store;
  people: PeopleStore;
  reminders: Reminders;
  sender: Sender;
  timeZone: string;
  followupDays: number;
  now?: () => Date;
}

const T = {
  en: {
    draft: "Draft message",
    done: "Done",
    snooze: "Snooze 3d",
    dismiss: "Dismiss",
    openProfile: "Open profile",
    marked: { done: "Marked done.", dismissed: "Dismissed.", snoozed: (d: string) => `Snoozed until ${d}.`, gone: "That follow-up is already closed." },
    drafting: "Drafting a message…",
    drafted: (name: string, text: string) => `Here's a message for ${name}. Copy it and send it yourself:\n\n${text}`,
    draftFailed: "I couldn't draft a message right now. Try again later.",
    off: "Follow-up messages are off. You'll still get pause notices. /followups on turns them back on.",
    on: "Follow-up messages are on. I'll send one digest a day when something is due.",
  },
  fr: {
    draft: "Rédiger un message",
    done: "Fait",
    snooze: "Reporter 3 j",
    dismiss: "Ignorer",
    openProfile: "Ouvrir le profil",
    marked: { done: "Marqué comme fait.", dismissed: "Ignoré.", snoozed: (d: string) => `Reporté au ${d}.`, gone: "Ce suivi est déjà fermé." },
    drafting: "Je rédige un message…",
    drafted: (name: string, text: string) => `Voici un message pour ${name}. Copiez-le et envoyez-le vous-même :\n\n${text}`,
    draftFailed: "Je n'ai pas pu rédiger de message pour l'instant. Réessayez plus tard.",
    off: "Les messages de suivi sont désactivés. Vous recevrez toujours les avis de pause. /followups on les réactive.",
    on: "Les messages de suivi sont activés. Je vous enverrai un résumé par jour quand quelque chose arrive à échéance.",
  },
} as const;

const plain = (text: string, buttons: Button[] = []): Reply => ({ text, urgent: false, buttons });

/** Card for one reminder: what's due, and the four actions. */
export function reminderCard(r: Reminder, lang: Lang): Reply {
  const t = T[lang];
  const id = String(r.id);
  return plain(`${r.personName}: ${r.body} (${reminderText[lang].due(r.dueOn)})`, [
    { label: t.draft, data: `rem:draft:${id}` },
    { label: t.done, data: `rem:done:${id}` },
    { label: t.snooze, data: `rem:snooze:${id}` },
    { label: t.dismiss, data: `rem:dismiss:${id}` },
  ]);
}

/** Up to DIGEST_BUTTONS buttons, one per numbered line, each opening that reminder's card. */
function digestReply(items: Reminder[], today: string, lang: Lang): Reply {
  const { text, numbered } = renderDigest(items, today, lang);
  return plain(
    text,
    numbered.slice(0, DIGEST_BUTTONS).map((r, i) => ({ label: `${String(i + 1)}. ${r.personName}`.slice(0, 60), data: `rem:${String(r.id)}` })),
  );
}

export const followupsOff = (store: Store): boolean => store.getMeta(FOLLOWUPS_OFF_KEY) !== undefined;

/** Turns the promises one extraction saved into reminders. Idempotent per note. */
export function reminderHook(reminders: Reminders, followupDays: number) {
  return (person: Person, promises: Applied["promises"]): void => {
    for (const p of promises) reminders.create({ noteId: p.noteId, personId: person.id, dueOn: dueDate(p.metOn, p.dueHint, followupDays) });
  };
}

/** The daily digest chore: one message with everything due, unless the owner turned follow-ups off. */
export function digestChore(deps: FollowupDeps, hourLocal = 9): Chore {
  return {
    name: "followup_digest",
    hourLocal,
    proactive: true,
    async run(at) {
      if (followupsOff(deps.store)) return;
      const today = localDate(at, deps.timeZone);
      const due = deps.reminders.due(today);
      if (due.length === 0) return;
      await deps.sender.send(digestReply(due, today, deps.store.lastJob()?.lang ?? "en"));
    },
  };
}

const DraftPayload = z.object({ reminderId: z.number().int().positive() });

/** The `draft` job handler: one no-tools Claude call using only this person's notes. Shows, never sends. */
export function createDraftTask(
  deps: FollowupDeps & {
    runner: Pick<Runner, "draftFollowUp">;
    /** Handoff cards (ADR-0018): when given, the draft becomes a message card with Copy, Open profile and Done. */
    proposals?: Pick<ProposalService, "proposeAndShow">;
  },
): TaskHandler {
  return async (job) => {
    let payload: unknown;
    try {
      payload = JSON.parse(job.payload ?? "null");
    } catch {
      return { ok: false, failure: "error" };
    }
    const parsed = DraftPayload.safeParse(payload);
    if (!parsed.success) return { ok: false, failure: "error" };
    const r = deps.reminders.get(parsed.data.reminderId);
    if (!r) return { ok: true };
    const notes = deps.people.notesFor(r.personId).map((n) => n.body);
    const res = await deps.runner.draftFollowUp({ name: r.personName, notes, lang: job.lang });
    const t = T[job.lang];
    if (!res.ok) {
      // A missing draft is only an inconvenience: say so once instead of retrying behind the owner's back.
      await deps.sender.send(plain(t.draftFailed));
      return res.failure === "auth_expired" ? { ok: false, failure: "auth_expired" } : { ok: true };
    }
    if (deps.proposals) {
      // Policy checks it (1st degree, 7-day rule, no links the notes don't have); Done also closes the reminder.
      await deps.proposals.proposeAndShow({
        kind: "message",
        text: res.value,
        purpose: "professional_followup",
        personId: r.personId,
        personName: r.personName,
        reminderId: r.id,
        lang: job.lang,
        ownerText: notes.join("\n"),
      });
      return { ok: true };
    }
    // The link button only ever points at a canonical linkedin.com profile, never at a URL from Claude.
    const profile = r.linkedinUrl ? canonicalUrl(r.linkedinUrl) : null;
    await deps.sender.send(plain(t.drafted(r.personName, res.value), profile ? [{ label: t.openProfile, data: "", url: profile }] : []));
    return { ok: true };
  };
}

/** /followups [on|off] and the reminder buttons. */
export function createFollowupChat(deps: FollowupDeps): CrmChat {
  const now = deps.now ?? (() => new Date());
  const lang = (): Lang => deps.store.lastJob()?.lang ?? "en";
  const today = (): string => localDate(now(), deps.timeZone);
  const say = (r: Reply): Promise<void> => deps.sender.send(r);

  return {
    handleText: () => Promise.resolve(),

    async handleCommand(name, args, l) {
      if (name !== "followups" && name !== "suivis") return false;
      const arg = args.toLowerCase();
      if (arg === "off") {
        deps.store.setMeta(FOLLOWUPS_OFF_KEY, "1");
        await say(plain(T[l].off));
      } else if (arg === "on") {
        deps.store.setMeta(FOLLOWUPS_OFF_KEY, undefined);
        await say(plain(T[l].on));
      } else {
        const open = deps.reminders.open();
        if (open.length === 0) await say(plain(reminderText[l].none));
        else {
          const { numbered } = renderDigest(open, today(), l);
          const lines = numbered.map((r, i) => `${String(i + 1)}. ${r.personName}: ${r.body} (${reminderText[l].due(r.dueOn)})`);
          await say(plain([reminderText[l].list(open.length), ...lines].join("\n"), numbered.slice(0, DIGEST_BUTTONS).map((r, i) => ({ label: `${String(i + 1)}. ${r.personName}`.slice(0, 60), data: `rem:${String(r.id)}` }))));
        }
      }
      return true;
    },

    async handleTap(data) {
      const m = /^rem:(?:(draft|done|snooze|dismiss):)?(\d{1,12})$/.exec(data);
      if (!m) return false;
      const id = Number(m[2]);
      const l = lang();
      const t = T[l];
      const r = deps.reminders.get(id);
      if (!r || r.status !== "open") {
        await say(plain(t.marked.gone));
        return true;
      }
      switch (m[1]) {
        case undefined:
          await say(reminderCard(r, l));
          break;
        case "done":
        case "dismiss": {
          deps.reminders.close(id, m[1] === "done" ? "done" : "dismissed");
          await say(plain(m[1] === "done" ? t.marked.done : t.marked.dismissed));
          break;
        }
        case "snooze": {
          deps.reminders.snooze(id, today());
          await say(plain(t.marked.snoozed(deps.reminders.get(id)?.dueOn ?? "")));
          break;
        }
        case "draft": {
          // Queued like any other job: one Chrome profile, paced Claude calls (ADR-0005). Never a connect.
          deps.store.enqueue({ kind: "draft", query: `draft follow-up #${String(id)}`, lang: l, payload: JSON.stringify({ reminderId: id }) });
          await say(plain(t.drafting));
          break;
        }
      }
      return true;
    },
  };
}
