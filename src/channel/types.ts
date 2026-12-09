import type { NoticeKind } from "../runner/types.js";
import type { Job } from "../store/store.js";

export type { Lang } from "../store/store.js";

export interface Button {
  label: string;
  /** Opaque callback payload returned on tap. */
  data: string;
  /** Makes it a link button instead: opens this https URL, no callback (e.g. "Open profile"). */
  url?: string;
  /** Makes it a copy button instead: one tap puts this text on the clipboard (Telegram copy_text, ≤ 256 chars). */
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
  /** A file the owner sent (e.g. Connections.csv). Not downloaded until something asks for it. */
  document?: InboundDocument;
}

export interface InboundDocument {
  fileName: string;
  /** Size Telegram reports, checked before downloading. */
  size: number;
  /** Fetches the bytes, refusing anything over maxBytes. */
  download(maxBytes: number): Promise<Uint8Array>;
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
  sendWeeklySummary(): Promise<void>;
  /** Wired later by the API/worker: runs confirm for the tapped candidate. */
  onConfirm: (jobId: number, linkedinUrl: string) => void | Promise<void>;
}
