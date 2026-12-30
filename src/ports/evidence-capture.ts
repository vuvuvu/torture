// Port: keeps what a cycle observed, apart from what it admits. A capture is
// written as each check or the critic returns, before anything is decoded,
// parsed or refused, so a later refusal or storage failure does not lose what
// already ran. Nothing here reaches the packet, the critic or the receipt,
// and no method throws: a failed write is an entry in the summary.
// Reference: docs/high-level-review.md "What is captured".

export interface CapturedCheckRun {
  index: number;
  command: string;
  candidate: string;
  cwd: string;
  startedAt: string;
  durationMs: number;
  // cancelled and not-contained stop the cycle; the output is what the
  // stream files held when the command was stopped.
  outcome: "exited" | "timed-out" | "cancelled" | "not-contained";
  // As a packet would record it. Null when it was not established.
  exitStatus: number | null;
  timedOut: boolean;
  signal: string | null;
  errorCode: string | null;
}

/** Open for reading and writing, so an oversized file can be cut in place. */
export interface RawCheckOutput { stdoutFd: number; stderrFd: number; rawDirectory: string }

/** The part of the capture the check runner uses. */
export interface CheckCapturePort {
  /** Called once, before the first check. A failure means no check may run. */
  open(): { ok: true } | { ok: false; detail: string };
  /**
   * Copies both raw streams, then their record, and leaves the raw files as
   * they are. False means the copy failed: call retryCheck once nothing else
   * needs the whole files.
   */
  saveCheck(run: CapturedCheckRun, raw: RawCheckOutput): boolean;
  /**
   * After saveCheck returned false. Cuts each raw file in place to the
   * retention limit, which can free the space the copy lacked, then stores
   * the check once more. It never runs the check again. Returns the names in
   * rawDirectory that hold the only copy and must stay; none when stored.
   */
  retryCheck(run: CapturedCheckRun, raw: RawCheckOutput): string[];
}

export interface CriticCallIdentity {
  phase?: "assessment" | "judgment";
  sessionId?: string;
  runtime: string;
  version: string | null;
  packetSha256: string;
  packetPath: string;
  startedAt: string;
}

/** What came back from the reviewer adapter. Null bytes were never obtained. */
export interface CriticReturn {
  durationMs: number;
  execution: Record<string, unknown>;
  stdout: Uint8Array | null;
  stderr: Uint8Array | null;
  // The adapter gave decoded text only, so invalid UTF-8 may already be lost.
  decodedOnly: boolean;
  // The runtime's output passed the pipe limit and the rest was never read.
  outputTruncated: boolean;
  /** Where the runtime was told to write its final answer. It may not exist. */
  outputPath: string;
}

/**
 * One stream of a check that could not be stored. bytes and sha256 are of the
 * whole output; parts are what temporaryPath holds of it: the range starting
 * at offset in the output is at fileOffset in the file. missing: the file is
 * not there. unmeasured: it could not be read, so nothing is claimed about it;
 * file, when present, was left as it is and may be over the limit. error on
 * another state: the file was not cut, because that would have lost more.
 */
export type TemporaryStream =
  | {
      state: "whole" | "truncated" | "missing"; bytes: number; sha256: string; omittedBytes: number;
      parts: { file: string; fileOffset: number; offset: number; bytes: number }[]; error?: string;
    }
  | { state: "unmeasured"; error: string; file?: string };

export interface CaptureEntry {
  // "check:0", "admission", "critic-started", "critic", "unpersisted-receipt"
  record: string;
  // persisted: everything that was obtained is stored. truncated: a stated
  // limit left bytes out. missing: the record is stored, and says which
  // output was never obtained. failed: some or all could not be stored; path,
  // when present, is a record that says which.
  state: "persisted" | "truncated" | "missing" | "failed";
  path?: string;
  detail?: string;
  /** On a failed check entry: how the check ended, since no record says it. */
  check?: CapturedCheckRun;
  /** A directory with raw output that could not be stored in the capture. */
  temporaryPath?: string;
  /** What is left of each stream of a check that could not be stored. */
  temporaryStreams?: { stdout: TemporaryStream; stderr: TemporaryStream };
  /** Files a failed write left behind. Each may be incomplete. */
  partialFiles?: string[];
}

export interface EvidenceCaptureSummary {
  /** persisted only when every entry is. It says nothing about admission. */
  state: "persisted" | "incomplete";
  directory: string;
  entries: CaptureEntry[];
}

export interface EvidenceCapturePort extends CheckCapturePort {
  saveAdmission(admission: Record<string, unknown>): void;
  saveCriticStarted(identity: CriticCallIdentity): void;
  saveCriticReturn(identity: CriticCallIdentity, returned: CriticReturn): void;
  saveUnpersistedReceipt(receipt: unknown): void;
  /** Undefined when nothing was executed, so nothing was captured. */
  summary(): EvidenceCaptureSummary | undefined;
}
