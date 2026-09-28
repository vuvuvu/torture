import { canonicalPacketBytes, computeContentSha256, computePacketSha256 } from "./canonical.ts";
import { PACKET_CANONICALIZATION, PACKET_OUTPUT_FORMAT, PACKET_PACKAGE_TYPE, PACKET_VERSION } from "./types.ts";
import { validatePacket } from "./packet-schema.ts";
import { evaluatePacketBudget } from "./budget.ts";
import type { CheckEvidence, IntentSource, ReviewPacket, SupportingContent, Violation } from "./types.ts";

export interface PacketSubjectInput {
  repo: string;
  base: string;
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
    diff: string;
    diffStat: string;
    changedFiles: string[];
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
export function assemblePacket(input: PacketAssemblyInput): PacketAssembly {
  const { subject, evidence, maxPacketBytes, createdAt } = input;
  if (!Number.isSafeInteger(maxPacketBytes) || maxPacketBytes <= 0) {
    return { ok: false, problem: "invalid-budget-limit", detail: "TORTURE_MAX_PACKET_BYTES is not a positive integer" };
  }
  const packet: ReviewPacket = {
    packageType: PACKET_PACKAGE_TYPE,
    version: PACKET_VERSION,
    canonicalization: PACKET_CANONICALIZATION,
    packetSha256: "",
    packetBytes: 0,
    maxPacketBytes,
    createdAt,
    repo: subject.repo,
    base: subject.base,
    candidate: subject.candidate,
    mission: subject.mission,
    acceptanceCriteria: subject.acceptanceCriteria,
    intentSource: subject.intentSource,
    callerRequest: subject.callerRequest,
    workerClaims: subject.workerClaims,
    candidateTree: evidence.candidateTree,
    diff: evidence.diff,
    diffStat: evidence.diffStat,
    changedFiles: evidence.changedFiles,
    checkEvidence: evidence.checkEvidence,
    supportingContents: evidence.supportingContents,
    knownRisks: subject.knownRisks,
    omittedEvidence: subject.omittedEvidence,
    reviewInstructions: {
      doNotEditFiles: true,
      outputFormat: PACKET_OUTPUT_FORMAT
    }
  };
  packet.packetSha256 = computePacketSha256(packet as unknown as Record<string, unknown>);
  packet.packetBytes = canonicalPacketBytes(packet as unknown as Record<string, unknown>);

  const budget = evaluatePacketBudget({ packetBytes: packet.packetBytes, maxBytes: maxPacketBytes });
  if (!budget.admitted) {
    return {
      ok: false,
      problem: "packet-over-budget",
      detail: `packet is ${packet.packetBytes} canonical bytes; the limit is ${maxPacketBytes}. Split the change into smaller coherent commits and review each separately.`,
      packetBytes: packet.packetBytes,
      maxPacketBytes
    };
  }

  const violations = validatePacket(packet);
  if (violations.length > 0) {
    return { ok: false, problem: "packet-self-validation-failed", violations };
  }
  return { ok: true, packet };
}

export { computeContentSha256 };
