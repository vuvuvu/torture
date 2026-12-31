import { LEGACY_PACKET_VERSION, type JudgmentStatus, type ObligationKind, type ObligationResult, type ReviewPacket, type ReviewReceipt, type RoutingRecommendation, type UnsupportedClaim } from "./types.ts";

// What an admitted judgment says beside its findings: its verdict on every
// declared criterion and claim, its overall verdict, and what it says is not
// established. The last is two separate records, both the critic's own and
// neither derived from the other: the claims it listed as unsupported or
// ambiguous, and every declared criterion or claim whose verdict is not PASS. A critic can record these
// without a finding, so findings alone can read as if nothing was wrong.
// Nothing here is added to findings or changes the route.
// Reference: docs/high-level-review.md "Read the result"; pinned by
// tests/critic-configuration.ts and tests/inline-verdict.ts.

export interface JudgedObligation {
  // The verdict's address, as the judgment rules name it: kind:zero-based index.
  id: string;
  obligation: ObligationKind;
  index: number;
  // The declared text, from the packet.
  statement: string;
  result: ObligationResult;
  // The critic's stated reason.
  evidence: string;
}

export type ObligationCounts = Record<"total" | ObligationResult, number>;

// Every verdict, and how many there are of each result. The counts are
// arithmetic on the critic's own labels: no score, and nothing reads them to
// choose a route.
export interface ObligationResults {
  criteria: ObligationCounts;
  claims: ObligationCounts;
  verdicts: JudgedObligation[];
}

// The critic's overall verdict and its reason. It is the critic's proposal;
// the route is still the kernel's, and a source change or a failed reviewer
// can route BLOCKED whatever this says.
export interface CriticVerdict extends RoutingRecommendation {
  status: JudgmentStatus;
}

export interface ClaimView {
  unsupportedClaims: UnsupportedClaim[] | null;
  unmetObligations: JudgedObligation[] | null;
  obligationResults: ObligationResults | null;
  criticVerdict: CriticVerdict | null;
}

/** What a result says before, or without, a verified and admitted judgment. */
export const NO_CLAIM_VIEW: Readonly<ClaimView> = Object.freeze({ unsupportedClaims: null, unmetObligations: null, obligationResults: null, criticVerdict: null });

/** Null, never empty, when the receipt records no admitted judgment. */
export function claimView(receipt: Pick<ReviewReceipt, "judgment" | "validation">, packet: ReviewPacket): ClaimView {
  const { judgment, validation } = receipt;
  if (judgment === null || validation.valid !== true) return { ...NO_CLAIM_VIEW };
  // Packets before 1.1 declare no obligations.
  const verdicts = judgment.obligationVerdicts?.map((verdict) => ({
    id: `${verdict.obligation}:${verdict.index}`,
    obligation: verdict.obligation,
    index: verdict.index,
    statement: declaredStatement(packet, verdict.obligation, verdict.index),
    result: verdict.result,
    evidence: verdict.evidence
  })) ?? null;
  return {
    unsupportedClaims: judgment.unsupportedOrAmbiguousClaims,
    unmetObligations: verdicts === null ? null : verdicts.filter((verdict) => verdict.result !== "PASS"),
    // Coverage is checked only from packet 1.1, so only there is a count of
    // the verdicts also a count of what the packet declares.
    obligationResults: verdicts === null || (packet.version as string) === LEGACY_PACKET_VERSION
      ? null
      : { criteria: countResults(verdicts, "criterion"), claims: countResults(verdicts, "claim"), verdicts },
    criticVerdict: { status: judgment.status, returnTo: judgment.criticRouting.returnTo, reason: judgment.criticRouting.reason }
  };
}

function countResults(verdicts: JudgedObligation[], obligation: ObligationKind): ObligationCounts {
  const counts: ObligationCounts = { total: 0, PASS: 0, FAIL: 0, UNSUPPORTED: 0 };
  for (const verdict of verdicts) {
    if (verdict.obligation !== obligation) continue;
    counts.total += 1;
    counts[verdict.result] += 1;
  }
  return counts;
}

function declaredStatement(packet: ReviewPacket, obligation: ObligationKind, index: number): string {
  if (obligation === "criterion") return packet.acceptanceCriteria[index] ?? "";
  return packet.snapshot?.claims[index]?.quote ?? packet.workerClaims?.[index] ?? "";
}
