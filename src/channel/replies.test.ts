import { describe, expect, it } from "vitest";
import type { Job, JobStatus } from "../store/store.js";
import { renderReply } from "./replies.js";

const job = (status: JobStatus, extra: Partial<Job> = {}): Job => ({
  id: 7,
  query: "Jane Doe, PM at Shopify",
  note: null,
  status,
  confidence: null,
  linkedinUrl: "https://www.linkedin.com/in/jane",
  candidates: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  pushedAt: null,
  attempts: 0,
  ...extra,
});

const candidates = [
  { name: "Jane Doe", headline: "PM at Shopify", url: "https://www.linkedin.com/in/jane1" },
  { name: "Jane Doe", headline: "Designer", url: "https://www.linkedin.com/in/jane2" },
  { name: "Jane D.", headline: "CEO", url: "https://www.linkedin.com/in/jane3" },
  { name: "Jane Dow", headline: "Dev", url: "https://www.linkedin.com/in/jane4" },
];

const statuses: JobStatus[] = [
  "queued",
  "connected",
  "already_connected",
  "pending",
  "needs_confirmation",
  "checkpoint",
  "cap_reached",
  "paused",
  "error",
];

describe("renderReply", () => {
  for (const lang of ["en", "fr"] as const) {
    for (const s of statuses) {
      it(`snapshot ${s} ${lang}`, () => {
        const j = job(s, s === "needs_confirmation" ? { candidates } : {});
        expect(renderReply(j, lang)).toMatchSnapshot();
      });
    }
  }

  it("caps candidate buttons at 3 and encodes job and index", () => {
    const r = renderReply(job("needs_confirmation", { candidates }), "en");
    expect(r.buttons.map((b) => b.data)).toEqual(["confirm:7:0", "confirm:7:1", "confirm:7:2"]);
  });

  it("marks only checkpoint urgent", () => {
    expect(renderReply(job("checkpoint"), "en").urgent).toBe(true);
    expect(renderReply(job("error"), "en").urgent).toBe(false);
  });
});
