import type { CheckEvidence, DeclaredCheck, EvidenceSet, SupportingContent, SupportingFileSelector } from "../core/types.ts";

// Port: reads the subject's evidence. Git is one adapter; CI artifacts or
// in-memory evidence are conceivable others (restruct §1B).
export interface RangeProblem {
  label: string;
  problem: string;
  detail: string;
}

export interface SubjectRef {
  repo: string;
  base: string;
  candidate: string;
}

export interface EvidenceRequest extends SubjectRef {
  checks: DeclaredCheck[];
  supportingFiles: SupportingFileSelector[];
}

export type EvidenceOutcome =
  | { ok: true; evidence: EvidenceSet }
  | { ok: false; problem: string; detail?: string };

// One closed observation of the prepared review workspace. The
// kernel sees only these facts — Git commands stay inside adapters.
export interface ObservedWorkspace {
  kind: "observed";
  repoRoot: string;
  head: string;
  clean: boolean;
  status: string;
}

export interface UnavailableWorkspaceObservation {
  kind: "unavailable";
  reason: string;
  detail?: string;
}

export type WorkspaceObservation = ObservedWorkspace | UnavailableWorkspaceObservation;

export interface SnapshotReaderPort {
  validateRange(subject: SubjectRef): { ok: boolean; problems: RangeProblem[] };
  readEvidence(request: EvidenceRequest): EvidenceOutcome;
  observeWorkspace(repo: string): WorkspaceObservation;
}

export type { CheckEvidence, SupportingContent, DeclaredCheck };
