/**
 * Handoff cards (ADR-0018, A3): the one card every external action ends in. It shows exactly what will
 * happen and gives the owner the tools to do it themselves: Copy text, Open profile, then Done.
 */
import type { Button, Lang, Reply } from "../channel/types.js";
import { canonicalUrl } from "../crm/url.js";
import type { Proposal } from "./store.js";

/** Telegram's copy_text limit. Longer text is sent as its own message, which can be long-pressed to copy. */
export const COPY_MAX = 256;
/** LinkedIn's post composer. The only non-profile URL a card ever opens. */
export const POST_COMPOSER_URL = "https://www.linkedin.com/feed/?shareActive=true";

export const CARD_TEXT = {
  en: {
    invite: (name: string) => `Invite ${name} on LinkedIn`,
    note: (n: string) => `Note: “${n}”`,
    noNote: "No note.",
    message: (name: string) => `Message for ${name}:`,
    post: "Post for LinkedIn:",
    above: "Long-press the message above to copy it.",
    how: "Send it yourself in LinkedIn, then tap Done.",
    copyNote: "Copy note",
    copyText: "Copy text",
    openProfile: "Open profile",
    openLinkedIn: "Open LinkedIn",
    done: "Done ✓",
    edit: "Edit",
    skip: "Skip",
    recorded: { connect: (n: string) => `Recorded: invite to ${n}.`, message: (n: string) => `Recorded: message to ${n}.`, post: "Recorded: post." },
    skipped: "Skipped. Nothing was recorded.",
    already: "Already recorded.",
    replaced: "That card was replaced by a newer one.",
    expired: "That card expired. Ask me again if you still want it.",
    gone: "That card is no longer active.",
    editHow: "Send me the new text. For an invite, send “no note” to drop the note.",
    denied: (why: string) => `I can't prepare that: ${why}`,
  },
  fr: {
    invite: (name: string) => `Inviter ${name} sur LinkedIn`,
    note: (n: string) => `Note : « ${n} »`,
    noNote: "Sans note.",
    message: (name: string) => `Message pour ${name} :`,
    post: "Publication pour LinkedIn :",
    above: "Appuyez longuement sur le message ci-dessus pour le copier.",
    how: "Envoyez-le vous-même sur LinkedIn, puis touchez Fait.",
    copyNote: "Copier la note",
    copyText: "Copier le texte",
    openProfile: "Ouvrir le profil",
    openLinkedIn: "Ouvrir LinkedIn",
    done: "Fait ✓",
    edit: "Modifier",
    skip: "Passer",
    recorded: { connect: (n: string) => `Noté : invitation à ${n}.`, message: (n: string) => `Noté : message à ${n}.`, post: "Noté : publication." },
    skipped: "Passé. Rien n'a été noté.",
    already: "Déjà noté.",
    replaced: "Cette carte a été remplacée par une plus récente.",
    expired: "Cette carte a expiré. Redemandez-moi si vous la voulez toujours.",
    gone: "Cette carte n'est plus active.",
    editHow: "Envoyez-moi le nouveau texte. Pour une invitation, envoyez « sans note » pour retirer la note.",
    denied: (why: string) => `Je ne peux pas préparer ça : ${why}`,
  },
} as const;

/**
 * The card, as one or two messages. The link button only ever opens a canonical linkedin.com profile (or
 * the post composer), never a URL that came from Claude or a web page.
 */
export function renderCard(p: Proposal, lang: Lang = p.lang): Reply[] {
  const t = CARD_TEXT[lang];
  const name = p.personName ?? "?";
  const text = p.text.trim();
  const long = text.length > COPY_MAX;
  const lines: string[] = [];
  const buttons: Button[] = [];

  if (p.kind === "connect") {
    lines.push(t.invite(name), text ? t.note(text) : t.noNote);
    if (text && !long) buttons.push({ label: t.copyNote, data: "", copy: text });
  } else {
    lines.push(p.kind === "message" ? t.message(name) : t.post);
    lines.push("", long ? t.above : text);
    if (!long) buttons.push({ label: t.copyText, data: "", copy: text });
  }
  lines.push("", t.how);

  const profile = p.linkedinUrl ? canonicalUrl(p.linkedinUrl) : null;
  if (p.kind === "post") buttons.push({ label: t.openLinkedIn, data: "", url: POST_COMPOSER_URL });
  else if (profile) buttons.push({ label: t.openProfile, data: "", url: profile });
  const id = String(p.id);
  buttons.push({ label: t.done, data: `pr:done:${id}` }, { label: t.edit, data: `pr:edit:${id}` }, { label: t.skip, data: `pr:skip:${id}` });

  const card: Reply = { text: lines.join("\n"), urgent: false, buttons };
  return long ? [{ text, urgent: false, buttons: [] }, card] : [card];
}
