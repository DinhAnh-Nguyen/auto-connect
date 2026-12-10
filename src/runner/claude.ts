import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ActOutcome, ProfileOutcome, Relation, Runner, RunnerFailure, RunnerResult, SearchOutcome, SendOutcome } from "./types.js";

export const CLAUDE_TIMEOUT_MS = 4 * 60_000;

/** Env vars that would make `claude -p` bill an API account instead of the owner's Pro login. */
export const API_BILLING_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"] as const;

/** The child env without API billing vars, so `claude -p` can only use the Pro subscription login (ADR-0001). */
export function claudeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const blocked = new Set<string>(API_BILLING_VARS);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !blocked.has(name)));
}

/** Model for every `claude -p` step. CLAUDE_MODEL wins; sonnet keeps a request near 90 s (ADR-0013). */
export function claudeModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_MODEL?.trim() || "sonnet";
}

/** Tools each step may use; `claude -p` denies any tool not listed. */
export const RESOLVE_TOOLS = "WebSearch,WebFetch";
export const ACT_TOOLS = "mcp__playwright__*";
/** Login probe: open one page and read it. No click, type or evaluate tools, no wildcard. */
export const PROBE_TOOLS = "mcp__playwright__browser_navigate,mcp__playwright__browser_snapshot";

/** The repo folder. Browser steps run with this as cwd so mcp.json's relative profile path always lands in the same place. */
export const REPO_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** The bot's one browser profile, relative to the repo folder (matches --user-data-dir in mcp.json). */
export const BROWSER_PROFILE_NAME = ".browser-profile";
export const BROWSER_PROFILE_DIR = join(REPO_DIR, BROWSER_PROFILE_NAME);

/** The repo's own MCP config (Playwright, persistent profile, headless). Browser steps use only this, never the user's global Claude config. */
export const MCP_CONFIG_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "mcp.json");

/** Arguments for one `claude -p` step. Browser steps get the repo MCP config in strict mode. */
export function claudeArgs(prompt: string, tools: string, model: string = claudeModel()): string[] {
  return [
    "-p", prompt, "--output-format", "json", "--model", model,
    ...(tools ? ["--allowedTools", tools] : []),
    ...(tools.includes("mcp__playwright__") ? ["--mcp-config", MCP_CONFIG_PATH, "--strict-mcp-config"] : []),
  ];
}

/**
 * The claude binary. CLAUDE_BIN wins. On Windows, execFile cannot run the npm `claude.cmd` shim,
 * so fall back to the native exe inside the global npm package.
 */
export function claudeBin(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (env.CLAUDE_BIN) return env.CLAUDE_BIN;
  if (platform === "win32" && env.APPDATA) {
    const exe = join(env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    if (existsSync(exe)) return exe;
  }
  return "claude";
}

const RESOLVE_PROMPT = (query: string, note: string | null): string =>
  `Find the LinkedIn profile of the person described below using web search only. Do not open LinkedIn. ` +
  `Return ONLY JSON: {"candidates":[{"name","title","company","linkedinUrl","rubric":{"nameMatch":"exact|partial|none",` +
  `"companyMatch":"match|unknown|mismatch","titleContextMatch":"match|unknown|mismatch","uniqueResult":boolean}}]}.\n` +
  `The query may be a free-form chat message: pull out the name, company or school, and where we met; ignore greetings.\n` +
  `Query: ${query}${note ? `\nContext: ${note}` : ""}`;

const SEARCH_PROMPT = (query: string, note: string | null): string =>
  `Using the Playwright MCP browser (already logged in to LinkedIn), find the person described below. Read only: ` +
  `never click Connect, Follow, Message or any button that acts. First pull out their name and their company or school ` +
  `from the request (it may be a chat message; ignore greetings). Open exactly one page: ` +
  `https://www.linkedin.com/search/results/people/?keywords=<name and company or school, URL-encoded>. ` +
  `Read the top results only; do not open profiles or paginate. If you see a login wall, captcha or security check, ` +
  `stop and reply exactly CHECKPOINT. Otherwise return ONLY JSON: {"candidates":[{"name","title","company","linkedinUrl",` +
  `"rubric":{"nameMatch":"exact|partial|none","companyMatch":"match|unknown|mismatch",` +
  `"titleContextMatch":"match|unknown|mismatch","uniqueResult":boolean}}]} with up to 3 candidates; ` +
  `linkedinUrl must be the https://www.linkedin.com/in/... profile link; uniqueResult is true only if exactly one result fits.\n` +
  `Request: ${query}${note ? `\nContext: ${note}` : ""}`;

/** Keeps the outermost JSON object; Claude may wrap it in prose or a code fence. */
function extractJson(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

/** A JSON object means results, even if the text mentions "checkpoint"; otherwise only a CHECKPOINT reply is one. */
export function parseSearchReply(text: string): SearchOutcome {
  const json = extractJson(text);
  if (json.startsWith("{")) return { kind: "results", json };
  return /^\W*CHECKPOINT\W*$/i.test(text.trim()) ? { kind: "checkpoint" } : { kind: "results", json };
}

/** LinkedIn caps invitation notes at 200 characters on free accounts. */
export const NOTE_MAX = 200;

const DRAFT_PROMPT = (
  query: string,
  name: string,
  title: string | null,
  instruction?: string,
  previous?: string | null,
): string =>
  `Write a LinkedIn connection note from me to ${name}${title ? ` (${title})` : ""}. Use only what my request says ` +
  `about how we met; do not invent details. Friendly, first person, no hashtags or emojis, in the language of the request, ` +
  `at most ${String(NOTE_MAX)} characters. Do not use any tools. Reply with the note text only.\n` +
  `My request: ${query}` +
  (previous ? `\nPrevious draft: ${previous}` : "") +
  (instruction
    ? `\nMy instruction for the note: ${instruction}\nFollow it exactly. If it gives the exact wording, use that wording and nothing else.`
    : "");

/** Strips quotes Claude may wrap around the note and cuts it to NOTE_MAX at a word boundary. */
export function cleanNote(text: string): string {
  const t = text.trim().replace(/^["'“”]+|["'“”]+$/g, "").trim();
  if (t.length <= NOTE_MAX) return t;
  const cut = t.slice(0, NOTE_MAX);
  const space = cut.lastIndexOf(" ");
  return (space > NOTE_MAX / 2 ? cut.slice(0, space) : cut).trim();
}

const ACT_PROMPT = (url: string, note: string | null): string =>
  `Using the Playwright MCP browser, open ${url}. If the page shows a login wall, captcha, or security checkpoint, ` +
  `do not click anything and reply CHECKPOINT. If the profile shows a "1st" badge or has no Connect button because ` +
  `you are already connected, do not click and reply ALREADY_CONNECTED. If it shows Pending, reply PENDING. ` +
  `Otherwise click Connect (it may be under More), ` +
  (note
    ? `choose "Add a note" and type the note between <note> tags exactly, character for character. ` +
      `It is final and approved: do not edit, shorten or reinterpret it. <note>${note}</note>`
    : `choose "Send without a note"`) +
  `, send it, and reply CONNECTED once the button shows Pending. Reply with exactly one of ` +
  `CONNECTED, PENDING, ALREADY_CONNECTED, CHECKPOINT.`;

/** Read-only profile check: navigate and snapshot only, so it cannot click anything. */
const PROFILE_PROMPT = (url: string): string =>
  `Using the Playwright MCP browser, open ${url} and read the page. Do not click anything. If you see a login wall, ` +
  `captcha or security check, reply exactly CHECKPOINT. Otherwise return ONLY JSON: {"relation":"connected|pending|none",` +
  `"summary":"..."}. relation is "connected" if the profile shows a 1st-degree badge or a Message button and no Connect, ` +
  `"pending" if it shows Pending, else "none". summary is at most 5 short lines from the page only, no guesses: ` +
  `current role and company, past roles or school, location, and one thing worth mentioning in a conversation.`;

/** A JSON object with a known relation means a profile; anything else is treated as a checkpoint, to stop safely. */
export function parseProfileReply(text: string): ProfileOutcome {
  try {
    const raw = JSON.parse(extractJson(text)) as { relation?: unknown; summary?: unknown };
    const relations: Relation[] = ["connected", "pending", "none"];
    const relation = relations.find((r) => r === raw.relation);
    if (relation) return { kind: "profile", relation, summary: typeof raw.summary === "string" ? raw.summary.trim() : "" };
  } catch {
    // fall through
  }
  return { kind: "checkpoint" };
}

/** Our own limit for follow-up messages: short is better, and LinkedIn's own limit is far above it. */
export const MESSAGE_MAX = 600;

const MESSAGE_PROMPT = (i: Parameters<Runner["draftMessage"]>[0]): string =>
  `Write a short LinkedIn follow-up message from me to ${i.name}${i.title ? ` (${i.title})` : ""}, who is already a ` +
  `connection. Use only what my request and their profile say; do not invent details. Friendly, first person, no ` +
  `hashtags, no links unless I give one, not salesy, in the language of the request, at most ${String(MESSAGE_MAX)} ` +
  `characters. Do not use any tools. Reply with the message text only.\nMy request: ${i.query}` +
  (i.summary ? `\nTheir profile: ${i.summary}` : "") +
  (i.previous ? `\nPrevious draft: ${i.previous}` : "") +
  (i.instruction ? `\nMy instruction: ${i.instruction}\nFollow it exactly. If it gives the exact wording, use that wording.` : "");

/** Strips wrapping quotes and cuts to MESSAGE_MAX at a word boundary. */
export function cleanMessage(text: string): string {
  const t = text.trim().replace(/^["'“”]+|["'“”]+$/g, "").trim();
  if (t.length <= MESSAGE_MAX) return t;
  const cut = t.slice(0, MESSAGE_MAX);
  const space = cut.lastIndexOf(" ");
  return (space > MESSAGE_MAX / 2 ? cut.slice(0, space) : cut).trim();
}

const SEND_PROMPT = (url: string, text: string): string =>
  `Using the Playwright MCP browser, open ${url}. If the page shows a login wall, captcha or security checkpoint, do not ` +
  `click anything and reply CHECKPOINT. If there is no Message button because we are not 1st-degree connections, do ` +
  `not click anything and reply NOT_CONNECTED. Otherwise click Message, type the message between <message> tags ` +
  `exactly, character for character; it is final and approved, do not edit it. <message>${text}</message> ` +
  `Click Send once, check it appears in the conversation, and reply SENT. Reply with exactly one of SENT, NOT_CONNECTED, CHECKPOINT.`;

/** Anything unrecognised is a checkpoint, so the queue stops instead of guessing. */
export function parseSendReply(text: string): SendOutcome {
  const t = text.toUpperCase();
  if (t.includes("CHECKPOINT")) return "checkpoint";
  if (t.includes("NOT_CONNECTED")) return "not_connected";
  if (t.includes("SENT")) return "sent";
  return "checkpoint";
}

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

function runClaude(prompt: string, tools: string, timeoutMs: number): Promise<RunnerResult<string>> {
  return new Promise((resolve) => {
    execFile(
      claudeBin(),
      claudeArgs(prompt, tools),
      { cwd: REPO_DIR, env: claudeEnv(), timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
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
          console.error("claude -p failed:", err?.message ?? "", stderr.slice(0, 500), result.slice(0, 500));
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
      const res = await runClaude(RESOLVE_PROMPT(job.query, job.note), RESOLVE_TOOLS, timeoutMs);
      return res.ok ? { ok: true, value: extractJson(res.value) } : res;
    },
    async searchLinkedIn(job) {
      const res = await runClaude(SEARCH_PROMPT(job.query, job.note), ACT_TOOLS, timeoutMs);
      if (!res.ok) return res;
      return { ok: true, value: parseSearchReply(res.value) };
    },
    async draftNote({ query, name, title, instruction, previous }) {
      const res = await runClaude(DRAFT_PROMPT(query, name, title, instruction, previous), "", 60_000);
      if (!res.ok) return res;
      const note = cleanNote(res.value);
      return note ? { ok: true, value: note } : { ok: false, failure: "error" };
    },
    async act({ linkedinUrl, note }) {
      const res = await runClaude(ACT_PROMPT(linkedinUrl, note), ACT_TOOLS, timeoutMs);
      return res.ok ? { ok: true, value: parseActReply(res.value) } : res;
    },
    async readProfile({ linkedinUrl }) {
      const res = await runClaude(PROFILE_PROMPT(linkedinUrl), PROBE_TOOLS, timeoutMs);
      return res.ok ? { ok: true, value: parseProfileReply(res.value) } : res;
    },
    async draftMessage(input) {
      const res = await runClaude(MESSAGE_PROMPT(input), "", 60_000);
      if (!res.ok) return res;
      const text = cleanMessage(res.value);
      return text ? { ok: true, value: text } : { ok: false, failure: "error" };
    },
    async sendMessage({ linkedinUrl, text }) {
      const res = await runClaude(SEND_PROMPT(linkedinUrl, text), ACT_TOOLS, timeoutMs);
      return res.ok ? { ok: true, value: parseSendReply(res.value) } : res;
    },
  };
}
