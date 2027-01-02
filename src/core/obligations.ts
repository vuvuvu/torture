import type { ObligationKind, ReviewPacket } from "./types.ts";

export interface DeclaredObligation {
  obligation: ObligationKind;
  index: number;
}

/**
 * Every obligation a packet declares: each acceptance criterion, then each
 * claim. A change packet's claims are `workerClaims`; a snapshot packet's are
 * `snapshot.claims`, and its `workerClaims` is empty.
 *
 * The critic is given this list and the validator requires it, so the two
 * cannot disagree about which verdicts are owed.
 * Reference: prompts/critic.md (obligationVerdicts); validate-judgment.ts.
 */
export function declaredObligations(packet: ReviewPacket): DeclaredObligation[] {
  const entries = (obligation: ObligationKind, declared: unknown): DeclaredObligation[] =>
    Array.isArray(declared) ? declared.map((_, index) => ({ obligation, index })) : [];
  return [
    ...entries("criterion", packet.acceptanceCriteria),
    ...entries("claim", packet.snapshot?.claims ?? packet.workerClaims)
  ];
}

/** A derived checklist pairing each verdict address with its exact packet text. */
export function requiredVerdictsFile(packet: ReviewPacket): string {
  const claims = packet.snapshot?.claims === undefined ? "workerClaims" : "snapshot.claims";
  const list = declaredObligations(packet).map(({ obligation, index }) => ({
    id: `${obligation}:${index}`,
    obligation, index,
    statement: obligation === "criterion" ? packet.acceptanceCriteria[index]
      : packet.snapshot?.claims[index]?.quote ?? packet.workerClaims[index],
    statedIn: `${obligation === "criterion" ? "acceptanceCriteria" : claims}[${index}]`
  }));
  return `${JSON.stringify(list, null, 2)}\n`;
}
