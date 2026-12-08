import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inTransaction } from "../store/db.js";
import type { PeopleStore } from "../store/people.js";
import { parseCsv } from "./csv.js";
import { canonicalUrl, type ProfileUrl } from "./url.js";

/**
 * Import of LinkedIn's official Connections.csv (ADR-0016, C9). Reads LinkedIn zero times. Two phases,
 * like `git diff` before `git commit`: `previewImport` parses and counts without writing, and only the
 * owner's Import tap runs `applyImport`, in one transaction.
 *
 * Email addresses in the export are never read or stored: the CRM doesn't need them (data minimisation).
 */

/** The export is a few MB at most; anything bigger is not a Connections.csv. */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export interface ImportRow {
  line: number;
  url: ProfileUrl;
  name: string;
  company: string | null;
  title: string | null;
  /** YYYY-MM-DD from "Connected On", when present and readable. */
  connectedOn: string | null;
}

export interface BrokenRow {
  line: number;
  reason: "no_url" | "not_a_profile" | "no_name" | "too_long" | "unterminated_quote";
}

export type ParseResult =
  | { ok: true; rows: ImportRow[]; broken: BrokenRow[]; duplicates: number }
  | { ok: false; error: "no_header" | "too_many_rows" | "empty" };

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** "05 Dec 2026" -> "2026-12-05"; anything else -> null. */
export function parseConnectedOn(value: string): string | null {
  const m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})$/.exec(value.trim());
  const month = m?.[2] ? MONTHS[m[2].toLowerCase()] : undefined;
  if (!m?.[1] || !m[3] || !month) return null;
  return `${m[3]}-${month}-${m[1].padStart(2, "0")}`;
}

const norm = (h: string): string => h.trim().toLowerCase();
const clean = (v: string | undefined): string => (v ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Finds the header by its "First Name" column (the file may start with a "Notes:" preamble), maps columns
 * by name (so a reordered file still works), and checks every row. Only first name, last name and URL are
 * required: company and position disappear from exports after 2026-12-20.
 */
export function parseConnections(text: string): ParseResult {
  const csv = parseCsv(text);
  if (csv.tooManyRecords) return { ok: false, error: "too_many_rows" };
  if (csv.records.length === 0) return { ok: false, error: "empty" };
  const headerAt = csv.records.findIndex((r) => r.fields.some((f) => norm(f) === "first name"));
  const header = csv.records[headerAt]?.fields.map(norm);
  if (!header) return { ok: false, error: "no_header" };
  const col = (name: string): number => header.indexOf(name);
  const first = col("first name");
  const last = col("last name");
  const url = col("url");
  if (last < 0 || url < 0) return { ok: false, error: "no_header" };
  const company = col("company");
  const position = col("position");
  const connectedOn = col("connected on");

  const rows: ImportRow[] = [];
  const broken: BrokenRow[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const rec of csv.records.slice(headerAt + 1)) {
    const f = rec.fields;
    const rawUrl = clean(f[url]);
    if (!rawUrl) {
      broken.push({ line: rec.line, reason: "no_url" });
      continue;
    }
    const profile = canonicalUrl(rawUrl);
    if (!profile) {
      broken.push({ line: rec.line, reason: "not_a_profile" });
      continue;
    }
    const name = `${clean(f[first])} ${clean(f[last])}`.trim();
    if (!name) {
      broken.push({ line: rec.line, reason: "no_name" });
      continue;
    }
    if (rec.truncated || name.length > 200) {
      broken.push({ line: rec.line, reason: "too_long" });
      continue;
    }
    if (seen.has(profile)) {
      duplicates++;
      continue;
    }
    seen.add(profile);
    rows.push({
      line: rec.line,
      url: profile,
      name,
      company: company >= 0 ? clean(f[company]) || null : null,
      title: position >= 0 ? clean(f[position]) || null : null,
      connectedOn: connectedOn >= 0 ? parseConnectedOn(clean(f[connectedOn])) : null,
    });
  }
  if (csv.unterminatedAt !== null) broken.push({ line: csv.unterminatedAt, reason: "unterminated_quote" });
  return { ok: true, rows, broken, duplicates };
}

export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export interface Preview {
  sha256: string;
  rows: ImportRow[];
  broken: BrokenRow[];
  duplicates: number;
  /** People not in the CRM yet. */
  added: number;
  /** People already in the CRM (details merged, nothing blanked). */
  updated: number;
  /** Of those, invites the bot sent that this file proves were accepted. */
  nowConnected: number;
}

export type PreviewResult = { ok: true; preview: Preview } | { ok: false; error: "already_imported" | "too_big" | "not_utf8" | "no_header" | "too_many_rows" | "empty" };

/** Phase one: parse and count. Writes nothing. */
export function previewImport(db: DatabaseSync, people: PeopleStore, bytes: Uint8Array): PreviewResult {
  if (bytes.byteLength > MAX_IMPORT_BYTES) return { ok: false, error: "too_big" };
  const hash = sha256(bytes);
  if (db.prepare("SELECT 1 FROM imports WHERE sha256 = ?").get(hash)) return { ok: false, error: "already_imported" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, error: "not_utf8" };
  }
  const parsed = parseConnections(text);
  if (!parsed.ok) return parsed;
  let added = 0;
  let updated = 0;
  let nowConnected = 0;
  for (const row of parsed.rows) {
    const known = people.findByUrl(row.url);
    if (!known) added++;
    else {
      updated++;
      if (known.connectionState === "invited" || known.connectionState === "stale") nowConnected++;
    }
  }
  return { ok: true, preview: { sha256: hash, rows: parsed.rows, broken: parsed.broken, duplicates: parsed.duplicates, added, updated, nowConnected } };
}

/**
 * Phase two, after the owner taps Import: one transaction, so a failure halfway leaves no half-import.
 * Everyone in the file is a 1st-degree connection, so each becomes `connected` through nextState().
 */
export function applyImport(db: DatabaseSync, people: PeopleStore, preview: Preview, now: Date): { added: number; updated: number } {
  return inTransaction(db, () => {
    // Checked again inside the transaction: two taps on Import must not import twice.
    if (db.prepare("SELECT 1 FROM imports WHERE sha256 = ?").get(preview.sha256)) return { added: 0, updated: 0 };
    let added = 0;
    let updated = 0;
    for (const row of preview.rows) {
      const existed = people.findByUrl(row.url) !== undefined;
      const person = people.upsertPerson({ linkedinUrl: row.url, name: row.name, company: row.company, title: row.title, source: "import" });
      people.applySignal(person.id, "seen_connected", row.connectedOn ? `${row.connectedOn}T00:00:00.000Z` : now.toISOString());
      if (existed) updated++;
      else added++;
    }
    db.prepare("INSERT INTO imports (sha256, rows_read, people_added, people_updated, imported_at) VALUES (?, ?, ?, ?, ?)").run(
      preview.sha256,
      preview.rows.length,
      added,
      updated,
      now.toISOString(),
    );
    return { added, updated };
  });
}
