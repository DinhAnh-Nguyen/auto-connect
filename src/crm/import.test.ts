import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { InboundDocument, Reply } from "../channel/types.js";
import { migrate } from "../store/migrations.js";
import { openPeopleStore } from "../store/people.js";
import { openStore } from "../store/store.js";
import { createWorker } from "../worker/worker.js";
import { crmRunnerStub } from "../runner/testing.js";
import { parseCsv } from "./csv.js";
import { createImportChat, PREVIEW_TTL_MS } from "./import-chat.js";
import { applyImport, MAX_IMPORT_BYTES, parseConnectedOn, parseConnections, previewImport } from "./import.js";

const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

function setup() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  let now = new Date("2026-12-08T15:00:00Z");
  const people = openPeopleStore(db, () => now);
  const store = openStore({ path: ":memory:", db, now: () => now });
  const sent: Reply[] = [];
  const chat = createImportChat({ db, people, sender: { send: (r) => { sent.push(r); return Promise.resolve(); } }, now: () => now });
  const doc = (name: string, bytes: Uint8Array = fixture(name)): InboundDocument => ({ fileName: name, size: bytes.byteLength, download: () => Promise.resolve(bytes) });
  return { db, people, store, sent, chat, doc, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

describe("parseCsv", () => {
  it("handles quoted commas, doubled quotes, newlines in quotes, CRLF and a BOM", () => {
    const r = parseCsv('﻿a,"b, c","say ""hi"""\r\n"multi\nline",x,\r\n');
    expect(r.records.map((x) => x.fields)).toEqual([["a", "b, c", 'say "hi"'], ["multi\nline", "x", ""]]);
    expect(r.unterminatedAt).toBeNull();
  });

  it("reports an unterminated quote instead of throwing", () => {
    const r = parseCsv('a,b\nc,"never closed');
    expect(r.records.map((x) => x.fields)).toEqual([["a", "b"]]);
    expect(r.unterminatedAt).toBe(2);
  });

  it("is bounded: long fields are cut and flagged, extra records are not read", () => {
    const r = parseCsv(`${"x".repeat(50)},y\n1\n2\n3`, { maxField: 10, maxFields: 32, maxRecords: 2 });
    expect(r.records[0]).toMatchObject({ truncated: true, fields: ["x".repeat(10), "y"] });
    expect(r.records).toHaveLength(2);
    expect(r.tooManyRecords).toBe(true);
  });
});

describe("parseConnections", () => {
  it("finds the header after the Notes preamble and keeps quoted values whole", () => {
    const r = parseConnections(fixture("connections-preamble.csv").toString("utf8"));
    if (!r.ok) throw new Error(r.error);
    expect(r.rows).toHaveLength(6);
    expect(r.rows[1]).toMatchObject({ name: "John Smith", company: "Smith, Jones & Co", connectedOn: "2026-12-01" });
    expect(r.rows[3]).toMatchObject({ title: 'Head of "Growth"' });
    expect(r.rows[2]).toMatchObject({ name: "André Dupont", url: "https://www.linkedin.com/in/andre-dupont/" });
    // Email is in the file but never read.
    expect(JSON.stringify(r.rows)).not.toContain("@example.com");
  });

  it("works without a preamble, without company/title, and with reordered columns", () => {
    for (const name of ["connections-plain.csv", "connections-no-company.csv", "connections-reordered.csv"]) {
      const r = parseConnections(fixture(name).toString("utf8"));
      expect(r.ok, name).toBe(true);
    }
    const r = parseConnections(fixture("connections-no-company.csv").toString("utf8"));
    expect(r.ok && r.rows[0]).toMatchObject({ name: "Grace Taylor", company: null, title: null });
    const re = parseConnections(fixture("connections-reordered.csv").toString("utf8"));
    expect(re.ok && re.rows[0]).toMatchObject({ name: "Kate Moore", company: "Acme Corp", connectedOn: "2026-12-06" });
  });

  it("reports broken rows by line and keeps the good ones", () => {
    const r = parseConnections(fixture("connections-broken.csv").toString("utf8"));
    if (!r.ok) throw new Error(r.error);
    expect(r.rows.map((x) => x.name)).toEqual(["Jane Doe"]);
    expect(r.broken).toEqual([
      { line: 6, reason: "no_url" },
      { line: 7, reason: "not_a_profile" },
      { line: 8, reason: "unterminated_quote" },
    ]);
  });

  it("refuses a file without the expected columns", () => {
    expect(parseConnections("name,email\nJane,j@example.com")).toEqual({ ok: false, error: "no_header" });
  });

  it("reads LinkedIn's date format", () => {
    expect(parseConnectedOn("05 Dec 2026")).toBe("2026-12-05");
    expect(parseConnectedOn("5 December 2026")).toBe("2026-12-05");
    expect(parseConnectedOn("2026-12-05")).toBeNull();
  });
});

describe("import (C9)", () => {
  it("previews without writing, then imports in one go", async () => {
    const s = setup();
    await s.chat.handleDocument?.(s.doc("connections-preamble.csv"), "en");
    expect(s.people.findByName("jane")).toEqual([]);
    expect(s.sent.at(-1)?.text).toBe("This file has 6 connections: 6 new, 0 I already know.\nImport them?");
    const go = s.sent.at(-1)?.buttons[0]?.data ?? "";
    expect(go).toMatch(/^imp:go:[0-9a-f]{12}$/);
    expect(await s.chat.handleTap(go)).toBe(true);
    expect(s.sent.at(-1)?.text).toBe("Imported: 6 new, 0 updated. Dedupe now knows your whole network.");
    expect(s.people.findByName("jane")[0]).toMatchObject({ connectionState: "connected", source: "import", connectedAt: "2026-12-05T00:00:00.000Z" });
  });

  it("an invited person in the file becomes connected, and the preview says so", async () => {
    const s = setup();
    s.store.recordMet({ linkedinUrl: "https://www.linkedin.com/in/jane-doe/", name: "Jane Doe", jobId: 1, status: "pending" });
    await s.chat.handleDocument?.(s.doc("connections-preamble.csv"), "en");
    expect(s.sent.at(-1)?.text).toContain("5 new, 1 I already know, of which 1 accepted an invite I sent");
    await s.chat.handleTap(s.sent.at(-1)?.buttons[0]?.data ?? "");
    expect(s.people.findByUrl("https://www.linkedin.com/in/jane-doe/")?.connectionState).toBe("connected");
  });

  it("the same file twice is 'already imported'; Import tapped twice imports once", async () => {
    const s = setup();
    await s.chat.handleDocument?.(s.doc("connections-plain.csv"), "en");
    const go = s.sent.at(-1)?.buttons[0]?.data ?? "";
    await s.chat.handleTap(go);
    await s.chat.handleTap(go);
    expect(s.sent.at(-1)?.text).toBe("That preview expired. Send the file again.");
    await s.chat.handleDocument?.(s.doc("connections-plain.csv"), "en");
    expect(s.sent.at(-1)?.text).toBe("I've already imported this exact file.");
    const p = previewImport(s.db, s.people, fixture("connections-preamble.csv"));
    if (!p.ok) throw new Error(p.error);
    applyImport(s.db, s.people, p.preview, new Date());
    expect(applyImport(s.db, s.people, p.preview, new Date())).toEqual({ added: 0, updated: 0 });
  });

  it("Cancel and an expired preview import nothing", async () => {
    const s = setup();
    await s.chat.handleDocument?.(s.doc("connections-plain.csv"), "en");
    await s.chat.handleTap(s.sent.at(-1)?.buttons[1]?.data ?? "");
    expect(s.sent.at(-1)?.text).toBe("Cancelled. Nothing was imported.");
    await s.chat.handleDocument?.(s.doc("connections-plain.csv"), "en");
    s.advance(PREVIEW_TTL_MS + 1);
    await s.chat.handleTap(s.sent.at(-1)?.buttons[0]?.data ?? "");
    expect(s.people.findByName("david")).toEqual([]);
  });

  it("refuses non-CSV names, oversized files and non-UTF-8 bytes without downloading more than allowed", async () => {
    const s = setup();
    await s.chat.handleDocument?.(s.doc("notes.txt", Buffer.from("x")), "en");
    expect(s.sent.at(-1)?.text).toMatch(/only import/);
    let downloaded = false;
    await s.chat.handleDocument?.({ fileName: "big.csv", size: MAX_IMPORT_BYTES + 1, download: () => { downloaded = true; return Promise.resolve(new Uint8Array()); } }, "en");
    expect(downloaded).toBe(false);
    expect(s.sent.at(-1)?.text).toMatch(/too big/);
    await s.chat.handleDocument?.(s.doc("bad.csv", Uint8Array.from([0xff, 0xfe, 0x00])), "en");
    expect(s.sent.at(-1)?.text).toMatch(/can't read/);
  });

  it("after import, a connect request for an imported person is already_connected: no Act, no cap", async () => {
    const s = setup();
    const p = previewImport(s.db, s.people, fixture("connections-plain.csv"));
    if (!p.ok) throw new Error(p.error);
    applyImport(s.db, s.people, p.preview, new Date());
    let acted = 0;
    const worker = createWorker({
      store: s.store,
      runner: {
        ...crmRunnerStub,
        resolve: () => Promise.resolve({ ok: true, value: JSON.stringify({ candidates: [{ name: "David Miller", linkedinUrl: "https://ca.linkedin.com/in/David-Miller", rubric: { nameMatch: "exact", companyMatch: "match", titleContextMatch: "match", uniqueResult: true } }] }) }),
        searchLinkedIn: () => Promise.reject(new Error("no search")),
        draftNote: () => Promise.reject(new Error("no draft")),
        act: () => { acted++; return Promise.resolve({ ok: true, value: "connected" }); },
      },
      reporter: { notify: () => Promise.resolve() },
      delay: () => Promise.resolve(),
      threshold: 0.85,
      dailyCap: 5,
    });
    const job = s.store.enqueue({ query: "connect me with David Miller from Acme", note: "" });
    await worker.runUntilIdle();
    expect(s.store.getJob(job.id)?.status).toBe("already_connected");
    expect(acted).toBe(0);
    expect(s.store.capUsedToday()).toBe(0);
  });
});
