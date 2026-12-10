import type { NoticeKind } from "../runner/types.js";
import type { Job } from "../store/store.js";

export type { Lang } from "../store/store.js";

export interface Button {
  label: string;
  /** Opaque callback payload returned on tap ("" for link and copy buttons). */
  data: string;
  /** Opens this URL instead of calling back. Only ever a canonical linkedin.com/in/ profile. */
  url?: string;
  /** Copies this text to the clipboard on tap (Telegram copy_text, at most 256 characters). */
  copy?: string;
}

export interface Reply {
  text: string;
  urgent: boolean;
  buttons: Button[];
}

/** Outbound transport to the owner's chat. */
export interface Sender {
  send(reply: Reply): Promise<void>;
}

export interface Inbound {
  chatId: string;
  text: string;
  /** Transport-unique message id, used for idempotency. */
  messageId: string;
}

export interface Tap {
  chatId: string;
  data: string;
}

/** A chat channel: inbound message -> job, job status -> reply. Doubles as the worker's reporter. */
export interface Channel {
  handleMessage(msg: Inbound): Promise<void>;
  handleTap(tap: Tap): Promise<void>;
  /** Called by the worker with a job's final status. */
  report(job: Job): Promise<void>;
  /** Tells the owner about a pause or held-back job, with what to do. */
  notice(kind: NoticeKind, job: Job): Promise<void>;
  /** Ends sessions idle for 5 minutes, with a notice. Called on every worker tick. */
  sweepSessions(): Promise<void>;
  /** Wired later by the API/worker: runs confirm for the tapped candidate. */
  onConfirm: (jobId: number, linkedinUrl: string) => void | Promise<void>;
}
