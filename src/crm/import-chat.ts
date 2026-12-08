import type { DatabaseSync } from "node:sqlite";
import type { CrmChat } from "../channel/channel.js";
import type { InboundDocument, Reply, Sender } from "../channel/types.js";
import type { PeopleStore } from "../store/people.js";
import type { Lang } from "../store/store.js";
import { applyImport, MAX_IMPORT_BYTES, previewImport, type Preview, type PreviewResult } from "./import.js";

/** A preview waits this long for the Import tap; after that the owner sends the file again. */
export const PREVIEW_TTL_MS = 30 * 60_000;

type Failure = Extract<PreviewResult, { ok: false }>["error"] | "not_csv" | "download_failed";

const T = {
  en: {
    preview: (p: Preview) =>
      `This file has ${String(p.rows.length)} connections: ${String(p.added)} new, ${String(p.updated)} I already know` +
      (p.nowConnected ? `, of which ${String(p.nowConnected)} accepted an invite I sent` : "") +
      "." +
      (p.broken.length ? `\nSkipping ${String(p.broken.length)} unreadable row${p.broken.length === 1 ? "" : "s"} (line ${p.broken.slice(0, 5).map((b) => String(b.line)).join(", ")}).` : "") +
      (p.duplicates ? `\n${String(p.duplicates)} duplicate row${p.duplicates === 1 ? "" : "s"} counted once.` : "") +
      "\nImport them?",
    import: "Import",
    cancel: "Cancel",
    done: (a: number, u: number) => `Imported: ${String(a)} new, ${String(u)} updated. Dedupe now knows your whole network.`,
    cancelled: "Cancelled. Nothing was imported.",
    expired: "That preview expired. Send the file again.",
    errors: {
      already_imported: "I've already imported this exact file.",
      too_big: `That file is too big for a Connections.csv (over ${String(MAX_IMPORT_BYTES / 1024 / 1024)} MB).`,
      not_utf8: "I can't read that file. Send the Connections.csv from LinkedIn's data export as it is.",
      no_header: "That doesn't look like LinkedIn's Connections.csv: I can't find the First Name, Last Name and URL columns.",
      too_many_rows: "That file has more rows than a LinkedIn network can have, so I didn't read it.",
      empty: "That file is empty.",
      not_csv: "I can only import LinkedIn's Connections.csv. Send it as a file.",
      download_failed: "I couldn't download that file from Telegram. Try sending it again.",
    } satisfies Record<Failure, string>,
  },
  fr: {
    preview: (p: Preview) =>
      `Ce fichier contient ${String(p.rows.length)} relations : ${String(p.added)} nouvelles, ${String(p.updated)} déjà connues` +
      (p.nowConnected ? `, dont ${String(p.nowConnected)} ont accepté une invitation envoyée` : "") +
      "." +
      (p.broken.length ? `\nJ'ignore ${String(p.broken.length)} ligne${p.broken.length === 1 ? "" : "s"} illisible${p.broken.length === 1 ? "" : "s"} (ligne ${p.broken.slice(0, 5).map((b) => String(b.line)).join(", ")}).` : "") +
      (p.duplicates ? `\n${String(p.duplicates)} doublon${p.duplicates === 1 ? "" : "s"} compté${p.duplicates === 1 ? "" : "s"} une fois.` : "") +
      "\nLes importer ?",
    import: "Importer",
    cancel: "Annuler",
    done: (a: number, u: number) => `Importé : ${String(a)} nouvelles, ${String(u)} mises à jour. Le dédoublonnage connaît maintenant tout votre réseau.`,
    cancelled: "Annulé. Rien n'a été importé.",
    expired: "Cet aperçu a expiré. Renvoyez le fichier.",
    errors: {
      already_imported: "J'ai déjà importé ce fichier.",
      too_big: `Ce fichier est trop gros pour un Connections.csv (plus de ${String(MAX_IMPORT_BYTES / 1024 / 1024)} Mo).`,
      not_utf8: "Je n'arrive pas à lire ce fichier. Envoyez le Connections.csv de l'export LinkedIn tel quel.",
      no_header: "Ça ne ressemble pas au Connections.csv de LinkedIn : je ne trouve pas les colonnes First Name, Last Name et URL.",
      too_many_rows: "Ce fichier a plus de lignes qu'un réseau LinkedIn ne peut en avoir, je ne l'ai pas lu.",
      empty: "Ce fichier est vide.",
      not_csv: "Je ne peux importer que le Connections.csv de LinkedIn. Envoyez-le comme fichier.",
      download_failed: "Je n'ai pas pu télécharger ce fichier depuis Telegram. Réessayez.",
    } satisfies Record<Failure, string>,
  },
} as const;

export interface ImportChatDeps {
  db: DatabaseSync;
  people: PeopleStore;
  sender: Sender;
  now?: () => Date;
}

const plain = (text: string, buttons: Reply["buttons"] = []): Reply => ({ text, urgent: false, buttons });

/**
 * The Telegram side of C9. The file is read into memory and never written to disk, so there is no
 * downloaded copy to delete. The parsed preview waits in memory for the Import tap (a restart drops it,
 * which only means sending the file again).
 */
export function createImportChat(deps: ImportChatDeps): CrmChat {
  const now = deps.now ?? (() => new Date());
  let pending: { preview: Preview; lang: Lang; at: number } | undefined;
  const say = (r: Reply): Promise<void> => deps.sender.send(r);

  return {
    handleText: () => Promise.resolve(),
    handleCommand: () => Promise.resolve(false),

    async handleDocument(doc: InboundDocument, lang: Lang) {
      const t = T[lang];
      if (!/\.csv$/i.test(doc.fileName)) return say(plain(t.errors.not_csv));
      if (doc.size > MAX_IMPORT_BYTES) return say(plain(t.errors.too_big));
      let bytes: Uint8Array;
      try {
        bytes = await doc.download(MAX_IMPORT_BYTES);
      } catch (e) {
        console.error("import download failed:", e instanceof Error ? e.message : e);
        return say(plain(t.errors.download_failed));
      }
      const result = previewImport(deps.db, deps.people, bytes);
      if (!result.ok) return say(plain(t.errors[result.error]));
      pending = { preview: result.preview, lang, at: now().getTime() };
      // Twelve hex characters of the hash tie the tap to this exact preview, well under Telegram's 64 bytes.
      const tag = result.preview.sha256.slice(0, 12);
      return say(plain(t.preview(result.preview), [
        { label: t.import, data: `imp:go:${tag}` },
        { label: t.cancel, data: `imp:no:${tag}` },
      ]));
    },

    async handleTap(data) {
      const m = /^imp:(go|no):([0-9a-f]{12})$/.exec(data);
      if (!m) return false;
      const current = pending;
      const lang = current?.lang ?? "en";
      if (!current || current.preview.sha256.slice(0, 12) !== m[2] || now().getTime() - current.at > PREVIEW_TTL_MS) {
        pending = undefined;
        await say(plain(T[lang].expired));
        return true;
      }
      pending = undefined;
      if (m[1] === "no") {
        await say(plain(T[lang].cancelled));
        return true;
      }
      const { added, updated } = applyImport(deps.db, deps.people, current.preview, now());
      await say(plain(T[lang].done(added, updated)));
      return true;
    },
  };
}
