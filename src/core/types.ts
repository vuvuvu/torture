// Unit 1-2: Review subject and evidence boundary.

export interface DeclaredCheck {
  command: string;
  timeoutMs?: number;
}

export interface SupportingFileSelector {
  path: string;
  startLine?: number;
  endLine?: number;
}

export interface ReviewIntent {
  intentVersion: "1";
  repo: string;
  base: string;
  candidate: string;
  mission: string;
  acceptanceCriteria: string[];
  checks: DeclaredCheck[];
  supportingFiles?: SupportingFileSelector[];
  knownRisks?: string[];
  omittedEvidence?: string[];
}

export type SupportingSelection =
  | { kind: "full-file" }
  | { kind: "line-range"; startLine: number; endLine: number };

export interface CheckEvidence {
  command: string;
  commit: string;
  cwd: string;
  exitStatus: number;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface SupportingContent {
  path: string;
  selection: SupportingSelection;
  content: string;
  includedContentSha256: string;
}

export interface EvidenceSet {
  diff: string;
  diffStat: string;
  changedFiles: string[];
  checkEvidence: CheckEvidence[];
  supportingContents: SupportingContent[];
}

export interface ReviewInstructions {
  doNotEditFiles: true;
  outputFormat: "ReviewJudgment";
}

export const PACKET_PACKAGE_TYPE = "torture-packet";
export const PACKET_VERSION = "1.0";
export const PACKET_OUTPUT_FORMAT = "ReviewJudgment";
export const PACKET_CANONICALIZATION =
  "packetSha256 is the SHA-256 of the UTF-8 JSON serialization of this packet with object keys recursively sorted and the self-referential packetSha256 and packetBytes fields excluded; packetBytes is the byte length of that canonical form, not of the pretty-printed file";

export interface ReviewPacket {
  packageType: typeof PACKET_PACKAGE_TYPE;
  version: typeof PACKET_VERSION;
  canonicalization: typeof PACKET_CANONICALIZATION;
  packetSha256: string;
  packetBytes: number;
  maxPacketBytes: number;
  createdAt: string;
  repo: string;
  base: string;
  candidate: string;
  mission: string;
  acceptanceCriteria: string[];
  diff: string;
  diffStat: string;
  changedFiles: string[];
  checkEvidence: CheckEvidence[];
  supportingContents: SupportingContent[];
  knownRisks: string[];
  omittedEvidence: string[];
  reviewInstructions: ReviewInstructions;
}

// Unit 3: Reviewer boundary.

export interface IsolationEvidence {
  contractVersion: string;
  trustLevel: string;
  strongIsolationEquivalent: boolean;
  backend: string;
  gaps: string[];
  [key: string]: unknown;
}

export interface RuntimeProbe {
  runtime: string;
  binaryPath: string | null;
  version: string | null;
  authenticated: boolean | "unknown";
  admitted: boolean;
  warnings: string[];
  errors: string[];
}

export interface RuntimeUsageSummary {
  source: string;
  status: "captured" | "unavailable" | "invalid";
  [key: string]: unknown;
}

// Unit 4: Judgment.

export const JUDGMENT_PACKAGE_TYPE = "torture-judgment";
export const JUDGMENT_VERSION = "1.0";

export type JudgmentStatus = "APPROVED" | "LOOP" | "BLOCKED" | "ESCALATE";
export type FindingSeverity = "critical" | "major" | "minor";
export type FaultDomain =
  | "IMPLEMENTATION_DEFECT"
  | "EVIDENCE_GAP"
  | "SPEC_AMBIGUITY"
  | "SCHEMA_OR_HARNESS_DEFECT"
  | "CRITIC_ERROR"
  | "ENVIRONMENT_FAILURE"
  | "UNCLASSIFIED";
export type Confidence = "LOW" | "MEDIUM" | "HIGH" | "UNKNOWN";
export type EvidenceResult = "PASS" | "FAIL" | "NOT_RUN";
export type ClaimStatus = "AMBIGUOUS" | "UNSUPPORTED";
export type ReturnTo = "Worker" | "Planner" | "Human" | "Landing";

export interface Finding {
  severity: FindingSeverity;
  faultDomain: FaultDomain;
  confidence: Confidence;
  issue: string;
  evidence: string;
  requiredAction: string;
  requiredEvidence: string;
  suggestedResolution: string;
}

export interface EvidenceCheck {
  label: string;
  result: EvidenceResult;
  notes: string;
}

export interface UnsupportedClaim {
  claim: string;
  status: ClaimStatus;
  requiredResolution: string;
}

export interface RoutingRecommendation {
  returnTo: ReturnTo;
  reason: string;
}

export interface CriticJudgment {
  packageType: typeof JUDGMENT_PACKAGE_TYPE;
  version: typeof JUDGMENT_VERSION;
  packetSha256: string;
  status: JudgmentStatus;
  findings: Finding[];
  evidenceChecked: EvidenceCheck[];
  unsupportedOrAmbiguousClaims: UnsupportedClaim[];
  criticRouting: RoutingRecommendation;
}

// Unit 5: Deterministic validation.

export interface Violation {
  rule: string;
  detail: string;
}

export interface ValidationResult {
  valid: boolean;
  violations: Violation[];
}

// Unit 6: Route and receipt.

export type Route = JudgmentStatus;

export interface ReceiptSubject {
  repo: string;
  base: string;
  candidate: string;
  mission: string;
  acceptanceCriteria: string[];
}

export interface EvidenceIdentity {
  packetSha256: string;
  packetBytes: number | null;
}

export type RuntimeFailureReason =
  | "nonzero-exit"
  | "signalled"
  | "timed-out"
  | "spawn-failed"
  | "adapter-error";

export type RuntimeExecution =
  | {
      status: "completed";
      failureReason: null;
      exitStatus: 0;
      signal: null;
      errorCode: null;
    }
  | {
      status: "failed";
      failureReason: RuntimeFailureReason;
      exitStatus: number | null;
      signal: string | null;
      errorCode: string | null;
    };

export interface RuntimeProvenance {
  runtime: string;
  version: string | null;
  admitted: boolean;
  invocationFlags: string[];
  execution: RuntimeExecution;
  stderrBounded: string;
  outputBounded: string;
}

export interface ReviewerBoundary {
  runtime: RuntimeProvenance | null;
  isolation: IsolationEvidence | null;
  usage: RuntimeUsageSummary | null;
  skipReason?: string;
}

export interface MutationCheck {
  checked: boolean;
  changed: boolean;
  reason?: string;
}

export interface ReviewReceipt {
  packageType: "torture-receipt";
  version: "1.3";
  kernelVersion: string;
  receiptId: string;
  createdAt: string;
  subject: ReceiptSubject;
  evidenceIdentity: EvidenceIdentity;
  reviewerBoundary: ReviewerBoundary;
  judgment: CriticJudgment | null;
  validation: ValidationResult;
  route: Route;
  routeReason: string;
  mutationCheck: MutationCheck;
}
