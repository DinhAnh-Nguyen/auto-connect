import { execFile } from "node:child_process";
import type { ActOutcome, Runner, RunnerFailure, RunnerResult } from "./types.js";

export const CLAUDE_TIMEOUT_MS = 4 * 60_000;

const RESOLVE_PROMPT = (query: string, note: string | null): string =>
  `Find the LinkedIn profile of the person described below using web search only. Do not open LinkedIn. ` +
  `Return ONLY JSON: {"candidates":[{"name","title","company","linkedinUrl","rubric":{"nameMatch":"exact|partial|none",` +
  `"companyMatch":"match|unknown|mismatch","titleContextMatch":"match|unknown|mismatch","uniqueResult":boolean}}]}.\n` +
  `Query: ${query}${note ? `\nContext: ${note}` : ""}`;

const ACT_PROMPT = (url: string, note: string | null): string =>
  `Using the Playwright MCP browser, open ${url}. If the page shows a login wall, captcha, or security checkpoint, ` +
  `do not click anything and reply CHECKPOINT. If the profile shows a "1st" badge or has no Connect button because ` +
  `you are already connected, do not click and reply ALREADY_CONNECTED. If it shows Pending, reply PENDING. ` +
  `Otherwise click Connect (it may be under More), ` +
  (note ? `choose "Add a note" and enter: ${note}` : `choose "Send without a note"`) +
  `, send it, and reply CONNECTED once the button shows Pending. Reply with exactly one of ` +
  `CONNECTED, PENDING, ALREADY_CONNECTED, CHECKPOINT.`;

/** Maps claude's output/error text to a failure kind, or undefined when it is not a known failure. */
export function classifyFailure(text: string): RunnerFailure | undefined {
  if (/rate.?limit|usage limit|429|overloaded/i.test(text)) return "rate_limit";
  if (/not logged in|please run \/login|authentication|invalid api key|401|oauth/i.test(text)) return "auth_expired";
  return undefined;
}

/** Unclassified failures are never retried: re-driving the browser blindly is unsafe. */
export function failureFromOutput(text: string): RunnerFailure {
  return classifyFailure(text) ?? "error";
}

/** Parses the act reply; anything unrecognised is treated as a checkpoint so the worker stops safely. */
export function parseActReply(text: string): ActOutcome {
  const t = text.toUpperCase();
  if (t.includes("CHECKPOINT")) return "checkpoint";
  if (t.includes("ALREADY_CONNECTED")) return "already_connected";
  if (t.includes("CONNECTED")) return "connected";
  if (t.includes("PENDING")) return "pending";
  return "checkpoint";
}

function runClaude(prompt: string, timeoutMs: number): Promise<RunnerResult<string>> {
  return new Promise((resolve) => {
    execFile(
      "claude",
      ["-p", prompt, "--output-format", "json"],
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err && "killed" in err && err.killed) { resolve({ ok: false, failure: "timeout" }); return; }
        let result = "";
        let isError = Boolean(err);
        try {
          const parsed = JSON.parse(stdout) as { result?: unknown; is_error?: unknown };
          result = typeof parsed.result === "string" ? parsed.result : "";
          isError = isError || parsed.is_error === true;
        } catch {
          isError = true;
        }
        if (isError) {
          resolve({ ok: false, failure: failureFromOutput(`${result}\n${stderr}\n${stdout}`) }); return;
        }
        resolve({ ok: true, value: result });
      },
    );
  });
}

/** Real runner: shells out to `claude -p --output-format json`. Not exercised in tests. */
export function createClaudeRunner(timeoutMs = CLAUDE_TIMEOUT_MS): Runner {
  return {
    async resolve(job) {
      const res = await runClaude(RESOLVE_PROMPT(job.query, job.note), timeoutMs);
      if (!res.ok) return res;
      // Claude may wrap the JSON in prose or a code fence; keep the outermost object.
      const start = res.value.indexOf("{");
      const end = res.value.lastIndexOf("}");
      return { ok: true, value: start >= 0 && end > start ? res.value.slice(start, end + 1) : res.value };
    },
    async act({ linkedinUrl, note }) {
      const res = await runClaude(ACT_PROMPT(linkedinUrl, note), timeoutMs);
      return res.ok ? { ok: true, value: parseActReply(res.value) } : res;
    },
  };
}
