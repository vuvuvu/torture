import { canonicalPacketBytes, computeContentSha256, computePacketSha256 } from "./canonical.ts";
import { PACKET_CANONICALIZATION, PACKET_OUTPUT_FORMAT, PACKET_PACKAGE_TYPE, PACKET_VERSION } from "./types.ts";
import { validatePacket } from "./packet-schema.ts";
import { SNAPSHOT_PACKET_VERSION, type SnapshotSubject } from "./types.ts";
import { evaluatePacketBudget } from "./budget.ts";
import type { CheckEvidence, IntentSource, ReviewPacket, SupportingContent, Violation } from "./types.ts";

export interface PacketSubjectInput {
  repo: string;
  base?: string;
  snapshot?: SnapshotSubject;
  candidate: string;
  mission: string;
  acceptanceCriteria: string[];
  intentSource: IntentSource;
  callerRequest: string | null;
  workerClaims: string[];
  knownRisks: string[];
  omittedEvidence: string[];
}

export interface PacketAssemblyInput {
  subject: PacketSubjectInput;
  evidence: {
    candidateTree: string;
    diff?: string;
    diffStat?: string;
    changedFiles?: string[];
    checkEvidence: CheckEvidence[];
    supportingContents: SupportingContent[];
  };
  maxPacketBytes: number;
  createdAt: string;
}

export type PacketAssembly =
  | { ok: true; packet: ReviewPacket }
  | { ok: false; problem: "packet-over-budget"; detail: string; packetBytes: number; maxPacketBytes: number }
  | { ok: false; problem: "packet-self-validation-failed"; violations: Violation[] }
  | { ok: false; problem: "invalid-budget-limit"; detail: string };

// Pure K1 assembly: binds subject and evidence into a self-hashing packet.
// The packet defines the evidence authorised for the critic's judgment.
// Evidence outside it must not be credited as reviewed. This is a protocol
// boundary, not proof that the reviewer process cannot read other files:
// actual read isolation depends on the adapter and is not verified for all
// runtimes. The builder decides no relevance: it packs what the intent and
// the evidence reader admitted, unchanged.
// Reference: docs/integration-protocol.md, "Critic evidence boundary" and
// "Protocol invariants" (I3); docs/trust-model.md, "Reviewer boundary".
export function assemblePacket(input: PacketAssemblyInput): PacketAssembly {
  const { subject, evidence, maxPacketBytes, createdAt } = input;
  if (!Number.isSafeInteger(maxPacketBytes) || maxPacketBytes <= 0) {
    return { ok: false, problem: "invalid-budget-limit", detail: "TORTURE_MAX_PACKET_BYTES is not a positive integer" };
  }
  const packet: ReviewPacket = {
    packageType: PACKET_PACKAGE_TYPE,
    version: subject.snapshot ? SNAPSHOT_PACKET_VERSION : PACKET_VERSION,
    canonicalization: PACKET_CANONICALIZATION,
    packetSha256: "",
    packetBytes: 0,
    maxPacketBytes,
    createdAt,
    // Subject identity: the exact (base, candidate) pair under review.
    repo: subject.repo,
    ...(subject.snapshot ? { snapshot: subject.snapshot } : { base: subject.base }),
    candidate: subject.candidate,
    // Obligations and claims state what must hold, not that it holds.
    // mission and acceptanceCriteria state the intended caller obligation.
    // intentSource declares who wrote them (verbatim-request, harness, or
    // worker-reformulation, a worker's labelled restatement of the
    // request), and callerRequest carries the caller's own words when they
    // were supplied. These fields are recorded as declared; the kernel does
    // not authenticate them, so a valid packet does not prove the caller
    // wrote the obligation. A worker's reformulation must stay labelled
    // worker-reformulation and must never be presented as caller-authored.
    // workerClaims are the worker's untrusted assertions and can never
    // narrow the obligation.
    // The critic cites each criterion and claim by its zero-based position,
    // and validate-judgment.ts checks coverage by position. Never reorder,
    // dedupe, filter or split these arrays here, or every verdict after the
    // change lands on the wrong obligation. No test yet pins that the arrays
    // reach the packet unchanged and in order.
    // Reference: docs/integration-protocol.md, "Actors and authority" and
    // "Review contract"; docs/trust-model.md, "Intent boundary";
    // prompts/critic.md (obligationVerdicts). Whether a reformulated
    // obligation can support an actionable approval is open (D1).
    mission: subject.mission,
    acceptanceCriteria: subject.acceptanceCriteria,
    intentSource: subject.intentSource,
    callerRequest: subject.callerRequest,
    workerClaims: subject.workerClaims,
    // Observed evidence: read from the pinned candidate and recorded check
    // runs, never from what the worker says about them.
    candidateTree: evidence.candidateTree,
    ...(subject.snapshot ? {} : { diff: evidence.diff, diffStat: evidence.diffStat, changedFiles: evidence.changedFiles }),
    checkEvidence: evidence.checkEvidence,
    supportingContents: evidence.supportingContents,
    // Declared review context: evidence only that something was disclosed
    // or unavailable, not that a risk is real or an omission harmless.
    knownRisks: subject.knownRisks,
    omittedEvidence: subject.omittedEvidence,
    reviewInstructions: {
      doNotEditFiles: true,
      outputFormat: PACKET_OUTPUT_FORMAT
    }
  };
  // Any change to the packet's fields or canonical form changes the hashed
  // bytes: it needs a new PACKET_VERSION, and receipts written by earlier
  // kernels must still verify.
  // Reference: check plan "frozen receipts from earlier kernels still
  // verify" (fixtures/receipt-compat).
  packet.packetSha256 = computePacketSha256(packet as unknown as Record<string, unknown>);
  packet.packetBytes = canonicalPacketBytes(packet as unknown as Record<string, unknown>);

  // An over-budget packet stops the run; it is never trimmed to fit.
  // Dropping evidence silently would let the critic judge a smaller change
  // than the one claimed. The caller may omit irrelevant optional context
  // or prepare a smaller coherent review subject, but must not silently
  // narrow the original task or its acceptance criteria. Changing caller
  // obligations requires authority from the surrounding task or explicit
  // delegation; otherwise stop and disclose the limitation. Check output
  // is bounded earlier, with an explicit marker (check-runner.ts).
  // Reference: check plan "an oversized or empty packet is refused".
  const budget = evaluatePacketBudget({ packetBytes: packet.packetBytes, maxBytes: maxPacketBytes });
  if (!budget.admitted) {
    return {
      ok: false,
      problem: "packet-over-budget",
      detail: `packet is ${packet.packetBytes} canonical bytes; the limit is ${maxPacketBytes}.` + (subject.snapshot ? " Snapshot not admitted." : " Split the change into smaller coherent commits and review each separately."),
      packetBytes: packet.packetBytes,
      maxPacketBytes
    };
  }

  // Self-validation before any reviewer spend: a packet the verifier would
  // later reject never reaches a critic. run.ts validates again after the
  // packet is persisted and read back.
  // Reference: check plan "a complete bound packet validates clean" and the
  // packet-validation fixtures.
  const violations = validatePacket(packet);
  if (violations.length > 0) {
    return { ok: false, problem: "packet-self-validation-failed", violations };
  }
  return { ok: true, packet };
}

export { computeContentSha256 };
