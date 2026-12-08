import type { Job } from "../store/store.js";

/** Transient ("timeout", "rate_limit") or fatal ("auth_expired", unclassified "error") ways a `claude -p` call can fail. */
export type RunnerFailure = "timeout" | "rate_limit" | "auth_expired" | "error";

export type RunnerResult<T> = { ok: true; value: T } | { ok: false; failure: RunnerFailure };

/** LinkedIn people search result: resolve-shaped JSON, or a checkpoint. */
export type SearchOutcome = { kind: "results"; json: string } | { kind: "checkpoint" };

/** What Act saw on the profile page. */
export type ActOutcome = "connected" | "pending" | "already_connected" | "checkpoint";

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
  /**
   * Reads the owner's connect request and returns raw JSON about the meeting (event, topics, promises),
   * parsed by crm/extract.ts. No tools: it can only read the text it is given (ADR-0016).
   */
  extractMemory(input: { message: string; today: string }): Promise<RunnerResult<string>>;
  /**
   * Drafts a short follow-up message to someone from what the owner's notes say about them (no tools).
   * Shown to the owner to copy; the bot never sends it (ADR-0016).
   */
  draftFollowUp(input: { name: string; notes: string[]; lang: "en" | "fr" }): Promise<RunnerResult<string>>;
  /** Opens the profile with Playwright MCP and clicks Connect, adding the note only if given. */
  act(input: { linkedinUrl: string; note: string | null }): Promise<RunnerResult<ActOutcome>>;
}

/** What one read of the Sent invitations page saw. */
export type SentInvitationsOutcome = { kind: "page"; profileUrls: string[] } | { kind: "checkpoint" };

/**
 * Read-only LinkedIn access for acceptance sync (ADR-0016, C12). One method, backed only by PROBE_TOOLS
 * (navigate + snapshot): it cannot click, type or run code in the page.
 */
export interface LinkedInReader {
  /** Opens the Sent invitations page once and lists the profile links it shows without scrolling. */
  sentInvitations(): Promise<RunnerResult<SentInvitationsOutcome>>;
}

/** Pauses and holds that need an owner message beyond the job's own status. */
export type NoticeKind = "claude_logged_out" | "usage_limit";

/** Called with the job in its final status for this run; the Telegram channel (#7) implements it. */
export interface Reporter {
  notify(job: Job): Promise<void>;
  /** Tells the owner why the queue paused or a job is held back, with what to do (the job's language is used). */
  notice?(kind: NoticeKind, job: Job): Promise<void>;
}
