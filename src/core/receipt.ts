import type {
  CriticConfigurationRecord,
  CriticJudgment,
  EvidenceIdentity,
  IsolationEvidence,
  MutationCheck,
  PolicyIdentity,
  ReceiptSubject,
  ReviewPacket,
  ReviewReceipt,
  ReviewerBoundary,
  Route,
  RuntimeProvenance,
  RuntimeUsageSummary,
  ValidationResult
} from "./types.ts";

// The receipt version this kernel writes. Receipt 1.7 adds no field: it marks
// receipts whose judgments were validated under the admitted-citation rule
// (validate-judgment.ts), so earlier receipts keep verifying unchanged.
export const RECEIPT_VERSION_WRITTEN = "1.7" as const;

export interface BuildReceiptInput {
  receiptId: string;
  createdAt: string;
  kernelVersion: string;
  packet: ReviewPacket;
  reviewerBoundary: ReviewerBoundary;
  judgment: CriticJudgment | null;
  validation: ValidationResult;
  route: Route;
  routeReason: string;
  mutationCheck: MutationCheck;
  policyIdentity: PolicyIdentity | null;
}

// K5: one authority, many views. The receipt is the cycle's authoritative
// result; reports, briefs, and displays are projections of it.
export function buildReceipt(input: BuildReceiptInput): ReviewReceipt {
  const { packet, reviewerBoundary, judgment, validation, route, routeReason, mutationCheck } = input;
  const subject: ReceiptSubject = {
    repo: packet.repo,
    ...(packet.snapshot ? { snapshot: packet.snapshot } : { base: packet.base }),
    candidate: packet.candidate,
    mission: packet.mission,
    acceptanceCriteria: packet.acceptanceCriteria,
    candidateTree: packet.candidateTree,
    intentSource: packet.intentSource,
    callerRequest: packet.callerRequest,
    workerClaims: packet.workerClaims
  };
  const evidenceIdentity: EvidenceIdentity = {
    packetSha256: packet.packetSha256,
    packetBytes: packet.packetBytes
  };
  return {
    packageType: "torture-receipt",
    version: RECEIPT_VERSION_WRITTEN,
    kernelVersion: input.kernelVersion,
    receiptId: input.receiptId,
    createdAt: input.createdAt,
    subject,
    evidenceIdentity,
    reviewerBoundary,
    judgment,
    validation,
    route,
    routeReason,
    mutationCheck,
    policyIdentity: input.policyIdentity
  };
}

export function skippedReviewerBoundary(skipReason: string): ReviewerBoundary {
  return {
    runtime: null,
    isolation: null,
    usage: null,
    configuration: null,
    skipReason
  };
}

export function provenanceToBoundary({
  provenance,
  isolation,
  usage,
  configuration
}: {
  provenance: RuntimeProvenance;
  isolation: IsolationEvidence | null;
  usage: RuntimeUsageSummary | null;
  configuration: CriticConfigurationRecord;
}): ReviewerBoundary {
  return { runtime: provenance, isolation, usage, configuration };
}
