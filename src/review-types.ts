import type { DoctorArgs, DoctorOutcome } from "./doctor.ts";
import type { PrepareSubjectRequest, PrepareSubjectOutcome } from "./prepare-subject.ts";
import type { CycleOptions, CycleOutcome, PacketInspector } from "./run.ts";
import type { HandoffInput, HandoffOutcome } from "./handoff.ts";
import type { CriticConfiguration } from "./core/types.ts";
import type { ConfigurationSupport } from "./ports/reviewer-runtime.ts";
import type { CleanupSubjectInput, CleanupSubjectOutcome } from "./cleanup-subject.ts";

/** Caller semantics and command choices. Prepared identities are tool-owned. */
export interface ReviewRequest {
  source?: string;
  base?: string;
  current?: boolean;
  candidate?: string;
  reviewer?: string;
  input?: unknown;
  acceptScope?: string;
  outDir?: string;
  expectVersion?: string;
  maxPacketBytes?: number;
  reviewerTimeoutMs?: number;
  /** Optional critic model and effort, forwarded unchanged; absent, the runtime's defaults apply. */
  reviewerModel?: string;
  reviewerEffort?: string;
  stagedJudgment?: boolean;
  reviewerMaxBudgetUsd?: number;
  /** Bound on the packet inspection wait; only read when inspectPacket is set. Default 600000. */
  inspectPacketTimeoutMs?: number;
}

/**
 * Opt-in packet inspection: shown once per attempt, after the packet is
 * persisted and before the critic. `challenge` is fresh for every attempt,
 * so an answer prepared before the packet existed, or kept from an earlier
 * attempt, cannot accept this one.
 */
export interface PacketInspectionRequest {
  packetPath: string;
  packetSha256: string;
  challenge: string;
  timeoutMs: number;
}

/** Acceptance echoes both values exactly. Anything else is not acceptance. */
export interface PacketInspectionAnswer {
  challenge: string;
  packetSha256: string;
}

/** The actual prepared scope, shown before any checks or critic invocation. */
export interface ReviewScope {
  token: string;
  source: string;
  base?: string;
  snapshot?: import("./core/types.ts").SnapshotSubject;
  originalCandidate: string;
  candidate: string;
  candidateTree: string;
  temporaryCommit: boolean;
  changedFiles?: string[];
  includedUntracked: string[];
  omittedEvidence: string[];
  /** SHA-256 of the canonical caller semantics this token was issued for. */
  inputSha256: string;
  ignoredFiles: string;
  /** The requested critic model and effort, present only when either was supplied. */
  reviewerConfiguration?: CriticConfiguration;
  stagedJudgment?: { mode: "assessment-then-judgment"; timeoutMs: number; maxBudgetUsd: number };
}

/** Named existing stages and bounded interaction/I/O seams for testing. */
export interface ReviewDependencies {
  doctor?: (args: DoctorArgs) => DoctorOutcome;
  prepare?: (request: PrepareSubjectRequest) => PrepareSubjectOutcome;
  checkConfiguration?: (reviewer: string, configuration: CriticConfiguration) => ConfigurationSupport;
  cycle?: (options: CycleOptions) => CycleOutcome;
  handoff?: (input: HandoffInput) => HandoffOutcome;
  cleanup?: (input: CleanupSubjectInput) => CleanupSubjectOutcome;
  acceptScope?: (scope: ReviewScope) => boolean | Promise<boolean>;
  /**
   * Enables the packet inspection pause. Return the echoed answer to accept;
   * null, undefined or false declines. Absent, the default flow is unchanged.
   */
  inspectPacket?: (request: PacketInspectionRequest) =>
    PacketInspectionAnswer | null | undefined | false | Promise<PacketInspectionAnswer | null | undefined | false>;
  /** The inspected cycle used only when inspectPacket is set (tests). */
  inspectedCycle?: (options: CycleOptions, inspect: PacketInspector) => Promise<CycleOutcome>;
  writeJson?: (file: string, value: unknown) => void;
  signal?: AbortSignal;
}

export interface ReviewOutcome {
  exitCode: number;
  result: Record<string, unknown>;
}
