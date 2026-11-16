import type { DoctorArgs, DoctorOutcome } from "./doctor.ts";
import type { PrepareSubjectRequest, PrepareSubjectOutcome } from "./prepare-subject.ts";
import type { CycleOptions, CycleOutcome } from "./run.ts";
import type { HandoffInput, HandoffOutcome } from "./handoff.ts";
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
}

/** The actual prepared scope, shown before any checks or critic invocation. */
export interface ReviewScope {
  token: string;
  source: string;
  base: string;
  originalCandidate: string;
  candidate: string;
  candidateTree: string;
  temporaryCommit: boolean;
  changedFiles: string[];
  includedUntracked: string[];
  omittedEvidence: string[];
  /** SHA-256 of the canonical caller semantics this token was issued for. */
  inputSha256: string;
  ignoredFiles: string;
}

/** Named existing stages and bounded interaction/I/O seams for testing. */
export interface ReviewDependencies {
  doctor?: (args: DoctorArgs) => DoctorOutcome;
  prepare?: (request: PrepareSubjectRequest) => PrepareSubjectOutcome;
  cycle?: (options: CycleOptions) => CycleOutcome;
  handoff?: (input: HandoffInput) => HandoffOutcome;
  cleanup?: (input: CleanupSubjectInput) => CleanupSubjectOutcome;
  acceptScope?: (scope: ReviewScope) => boolean | Promise<boolean>;
  writeJson?: (file: string, value: unknown) => void;
  signal?: AbortSignal;
}

export interface ReviewOutcome {
  exitCode: number;
  result: Record<string, unknown>;
}
