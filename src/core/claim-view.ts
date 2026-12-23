import type { ObligationKind, ObligationResult, ReviewPacket, ReviewReceipt, UnsupportedClaim } from "./types.ts";

// What an admitted judgment says is not established, beside its findings. Two
// separate records, both the critic's own and neither derived from the other:
// the claims it listed as unsupported or ambiguous, and every declared
// criterion or claim whose verdict is not PASS. A critic can record these
// without a finding, so findings alone can read as if nothing was wrong.
// Nothing here is added to findings or changes the route.
// Reference: docs/high-level-review.md "Read the result"; pinned by
// tests/critic-configuration.ts.

export interface UnmetObligation {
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

export interface ClaimView {
  unsupportedClaims: UnsupportedClaim[] | null;
  unmetObligations: UnmetObligation[] | null;
}

/** Null, never empty, when the receipt records no admitted judgment. */
export function claimView(receipt: Pick<ReviewReceipt, "judgment" | "validation">, packet: ReviewPacket): ClaimView {
  const { judgment, validation } = receipt;
  if (judgment === null || validation.valid !== true) return { unsupportedClaims: null, unmetObligations: null };
  return {
    unsupportedClaims: judgment.unsupportedOrAmbiguousClaims,
    // Packets before 1.1 declare no obligations.
    unmetObligations: judgment.obligationVerdicts === undefined ? null : judgment.obligationVerdicts
      .filter((verdict) => verdict.result !== "PASS")
      .map((verdict) => ({
        id: `${verdict.obligation}:${verdict.index}`,
        obligation: verdict.obligation,
        index: verdict.index,
        statement: declaredStatement(packet, verdict.obligation, verdict.index),
        result: verdict.result,
        evidence: verdict.evidence
      }))
  };
}

function declaredStatement(packet: ReviewPacket, obligation: ObligationKind, index: number): string {
  if (obligation === "criterion") return packet.acceptanceCriteria[index] ?? "";
  return packet.snapshot?.claims[index]?.quote ?? packet.workerClaims?.[index] ?? "";
}
