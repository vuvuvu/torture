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

// Who authored the caller-owned intent (mission and acceptance criteria).
// A harness may let one model both implement and describe work, so the
// kernel cannot prove authorship; it records the declared source and never
// upgrades it. A worker's restatement stays a worker reformulation.
export type IntentSource = "verbatim-request" | "harness" | "worker-reformulation";
export const INTENT_SOURCES: readonly IntentSource[] = ["verbatim-request", "harness", "worker-reformulation"];

export interface SnapshotSubject {
  repository: string;
  commit: string;
  tree: string;
  claims: { speaker: string; path: string; line: number; quote: string; qualifications: string; criterion: number }[];
  requiredByCriterion: string[][];
  files: (SupportingFileSelector & { commit: string; blob: string; includedContentSha256: string })[];
}

export interface ReviewIntent {
  intentVersion: "2" | "3";
  snapshot?: SnapshotSubject;
  repo: string;
  base?: string;
  candidate: string;
  // Caller-owned obligation: what was required.
  mission: string;
  acceptanceCriteria: string[];
  intentSource: IntentSource;
  // The caller's own words, verbatim, when available.
  callerRequest?: string;
  // Worker-owned, explicit, untrusted: what the worker says it accomplished.
  workerClaims: string[];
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
  // Tree id of the candidate commit: the stable identity of the reviewed
  // content, independent of when a temporary review commit was made.
  candidateTree: string;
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
export const PACKET_VERSION = "1.1";
export const SNAPSHOT_PACKET_VERSION = "1.2";
// Packets written before caller intent and worker claims were separated.
export const LEGACY_PACKET_VERSION = "1.0";
export const PACKET_OUTPUT_FORMAT = "ReviewJudgment";
export const PACKET_CANONICALIZATION =
  "packetSha256 is the SHA-256 of the UTF-8 JSON serialization of this packet with object keys recursively sorted and the self-referential packetSha256 and packetBytes fields excluded; packetBytes is the byte length of that canonical form, not of the pretty-printed file";

export interface ReviewPacket {
  packageType: typeof PACKET_PACKAGE_TYPE;
  version: typeof PACKET_VERSION | typeof SNAPSHOT_PACKET_VERSION;
  snapshot?: SnapshotSubject;
  canonicalization: typeof PACKET_CANONICALIZATION;
  packetSha256: string;
  packetBytes: number;
  maxPacketBytes: number;
  createdAt: string;
  repo: string;
  base?: string;
  candidate: string;
  mission: string;
  acceptanceCriteria: string[];
  intentSource: IntentSource;
  callerRequest: string | null;
  workerClaims: string[];
  candidateTree: string;
  diff?: string;
  diffStat?: string;
  changedFiles?: string[];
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

// One verdict per declared obligation, addressed by packet-controlled
// position, counted from 0: acceptanceCriteria[index], and workerClaims[index]
// or, in a snapshot packet, snapshot.claims[index]. Text names one as
// `criterion:0` or `claim:0`, never "criterion 1".
export type ObligationKind = "criterion" | "claim";
export type ObligationResult = "PASS" | "FAIL" | "UNSUPPORTED";

export interface ObligationVerdict {
  obligation: ObligationKind;
  index: number;
  result: ObligationResult;
  evidence: string;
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
  // Required when the packet declares obligations (packet 1.1).
  obligationVerdicts?: ObligationVerdict[];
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
  base?: string;
  snapshot?: SnapshotSubject;
  candidate: string;
  mission: string;
  acceptanceCriteria: string[];
  // Present from receipt 1.4: candidate tree identity, caller-intent
  // provenance and worker claims.
  candidateTree?: string;
  intentSource?: IntentSource;
  callerRequest?: string | null;
  workerClaims?: string[];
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

// The critic's model and reasoning effort (receipt 1.6). `requested` is the
// caller's selection, forwarded unchanged. `reported` is only what the runtime's
// own output said it used: unknown when it said nothing, never filled in from
// the request. A runtime's report is not proof of what the provider served.
export type CriticSetting = "model" | "effort";

export type CriticConfiguration = Partial<Record<CriticSetting, string>>;

export type RequestedSetting = { state: "omitted" } | { state: "requested"; value: string };

export type ReportedSetting =
  | { state: "unknown"; reason: string }
  | { state: "observed"; values: string[]; source: string };

export type ReportedConfiguration = Record<CriticSetting, ReportedSetting>;

export interface CriticConfigurationRecord {
  requested: Record<CriticSetting, RequestedSetting>;
  reported: ReportedConfiguration;
}

export interface ReviewerBoundary {
  runtime: RuntimeProvenance | null;
  isolation: IsolationEvidence | null;
  usage: RuntimeUsageSummary | null;
  // Present from receipt 1.6; null when no reviewer runtime is recorded.
  configuration: CriticConfigurationRecord | null;
  skipReason?: string;
  phases?: Record<string, unknown>;
}

export interface MutationCheck {
  checked: boolean;
  changed: boolean;
  reason?: string;
}

// Receipt 1.4: which critic policy judged the packet. sha256 of the exact
// prompt and output schema the selected runtime handed the reviewer, after
// adapter transformation. In the prompt, the packet's own packetSha256 is
// replaced by the literal "<packetSha256>" so one policy hashes the same
// across packets. null when no reviewer invocation was built. Verification
// checks shape only: an older policy is not invalid, only different.
export interface PolicyIdentity {
  effectiveCriticPromptSha256: string;
  effectiveJudgmentSchemaSha256: string;
}

export interface ReviewReceipt {
  packageType: "torture-receipt";
  version: "1.6" | "1.7";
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
  policyIdentity?: PolicyIdentity | null;
}
