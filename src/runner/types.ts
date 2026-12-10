import type { Job } from "../store/store.js";

/** Transient ("timeout", "rate_limit") or fatal ("auth_expired", unclassified "error") ways a `claude -p` call can fail. */
export type RunnerFailure = "timeout" | "rate_limit" | "auth_expired" | "error";

export type RunnerResult<T> = { ok: true; value: T } | { ok: false; failure: RunnerFailure };

/** LinkedIn people search result: resolve-shaped JSON, or a checkpoint. */
export type SearchOutcome = { kind: "results"; json: string } | { kind: "checkpoint" };

/** What Act saw on the profile page. */
export type ActOutcome = "connected" | "pending" | "already_connected" | "checkpoint";

/** How the owner is related to a profile, read without clicking anything. */
export type Relation = "connected" | "pending" | "none";

/** A read-only look at one profile: the relation plus a short summary for "Summarize profile". */
export type ProfileOutcome = { kind: "profile"; relation: Relation; summary: string } | { kind: "checkpoint" };

/** What happened when the bot tried to send a follow-up message. */
export type SendOutcome = "sent" | "not_connected" | "checkpoint";

/** Wraps `claude -p`. Tests use a fake. */
export interface Runner {
  /** Returns the raw resolve JSON (parsed by parseResolveOutput). */
  resolve(job: Pick<Job, "query" | "note">): Promise<RunnerResult<string>>;
  /**
   * Fallback when web search finds no confident match (ADR-0012): one LinkedIn people search in the
   * logged-in browser, read only. Returns resolve-shaped JSON, or "checkpoint" if LinkedIn challenged.
   */
  searchLinkedIn(job: Pick<Job, "query" | "note">): Promise<RunnerResult<SearchOutcome>>;
  /** Drafts a short invitation note (no tools) for the owner to approve; never sent without approval. */
  draftNote(input: {
    query: string;
    name: string;
    title: string | null;
    /** The owner's edit instruction ("instead, just say ...") and the draft it applies to. */
    instruction?: string;
    previous?: string | null;
  }): Promise<RunnerResult<string>>;
  /** Opens the profile with Playwright MCP and clicks Connect, adding the note only if given. */
  act(input: { linkedinUrl: string; note: string | null }): Promise<RunnerResult<ActOutcome>>;
  /** Opens one profile, read only (navigate and snapshot tools, nothing that clicks), and reports relation + summary. */
  readProfile(input: { linkedinUrl: string }): Promise<RunnerResult<ProfileOutcome>>;
  /** Drafts a short follow-up message (no tools) for the owner to approve; never sent without a Send tap. */
  draftMessage(input: {
    query: string;
    name: string;
    title: string | null;
    summary: string | null;
    instruction?: string;
    previous?: string | null;
  }): Promise<RunnerResult<string>>;
  /** Opens the profile, clicks Message and sends the approved text exactly. */
  sendMessage(input: { linkedinUrl: string; text: string }): Promise<RunnerResult<SendOutcome>>;
}

/** Pauses and holds that need an owner message beyond the job's own status. */
export type NoticeKind = "claude_logged_out" | "usage_limit";

/** Called with the job in its final status for this run; the Telegram channel (#7) implements it. */
export interface Reporter {
  notify(job: Job): Promise<void>;
  /** Tells the owner why the queue paused or a job is held back, with what to do (the job's language is used). */
  notice?(kind: NoticeKind, job: Job): Promise<void>;
}
