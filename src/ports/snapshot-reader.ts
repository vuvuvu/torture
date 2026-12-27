import type { CheckCapturePort } from "./evidence-capture.ts";
import type { CheckEvidence, DeclaredCheck, EvidenceSet, SupportingContent, SupportingFileSelector } from "../core/types.ts";

// Port: reads the subject's evidence. Git is one adapter; other evidence
// sources can be added as additional adapters.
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

// Asked once, after everything but check evidence has been read and
// validated and before the first declared check runs. It is handed exactly
// the values the evidence set will carry. A refusal ends the capture with
// that problem, and no check runs; null goes on.
export type BeforeChecks<Captured> = (captured: Captured) => { problem: string; detail: string } | null;

export interface EvidenceRequest extends SubjectRef {
  checks: DeclaredCheck[];
  supportingFiles: SupportingFileSelector[];
  // Optional: a reader that never asks only costs the early refusal, since
  // the assembled packet is still held to the limit.
  beforeChecks?: BeforeChecks<Omit<EvidenceSet, "checkEvidence">>;
  // Optional: where each check's raw output is kept as it ends. It never
  // changes the evidence returned.
  capture?: CheckCapturePort;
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
