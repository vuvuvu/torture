import { canonicalPacketBytes, computeContentSha256, computePacketSha256 } from "./canonical.ts";
import { isHex64, isPlainObject, violation } from "./helpers.ts";
import { snapshotViolations } from "./snapshot.ts";
import {
  PACKET_CANONICALIZATION,
  PACKET_OUTPUT_FORMAT,
  PACKET_PACKAGE_TYPE,
  INTENT_SOURCES,
  LEGACY_PACKET_VERSION,
  SNAPSHOT_PACKET_VERSION,
  PACKET_VERSION,
  type ReviewPacket,
  type Violation
} from "./types.ts";

function requireConst(object: Record<string, unknown>, key: string, expected: unknown, rule: string, violations: Violation[]): void {
  if (object[key] !== expected) {
    violations.push(violation(rule, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(object[key])}`));
  }
}

function requireNonEmptyString(object: Record<string, unknown>, key: string, rule: string, violations: Violation[]): void {
  if (typeof object[key] !== "string" || (object[key] as string).length === 0) {
    violations.push(violation(rule, "must be a non-empty string"));
  }
}

function requireStringArray(object: Record<string, unknown>, key: string, rule: string, violations: Violation[]): void {
  const value = object[key];
  if (!Array.isArray(value)) {
    violations.push(violation(rule, "must be an array of strings"));
    return;
  }
  value.forEach((entry, index) => {
    if (typeof entry !== "string" || entry.length === 0) {
      violations.push(violation(rule, `${key}[${index}] must be a non-empty string`));
    }
  });
}

function requireGitSha(object: Record<string, unknown>, key: string, rule: string, violations: Violation[]): void {
  const value = object[key];
  if (typeof value !== "string" || !/^[0-9a-f]{40,64}$/.test(value)) {
    violations.push(violation(rule, "must be a 40+ character lowercase hex git object id"));
  }
}

function requirePositiveInteger(object: Record<string, unknown>, key: string, rule: string, violations: Violation[]): void {
  const value = object[key];
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    violations.push(violation(rule, "must be a positive integer"));
  }
}

function validateCheckEvidence(packet: Record<string, unknown>, violations: Violation[]): void {
  const entries = packet.checkEvidence;
  if (!Array.isArray(entries)) {
    violations.push(violation("packet.schema.checkEvidence", "must be an array"));
    return;
  }
  entries.forEach((entry, index) => {
    const at = `packet.checkEvidence.${index}`;
    if (!isPlainObject(entry)) {
      violations.push(violation(at, "entry must be a JSON object"));
      return;
    }
    requireNonEmptyString(entry, "command", `${at}.command`, violations);
    requireNonEmptyString(entry, "commit", `${at}.commit`, violations);
    requireNonEmptyString(entry, "cwd", `${at}.cwd`, violations);
    if (isPlainObject(entry) && typeof entry.commit === "string" && entry.commit !== packet.candidate) {
      violations.push(violation("packet.checkEvidence.commitMismatch", `checkEvidence commit ${entry.commit} does not match packet candidate ${packet.candidate}`));
    }
    if (!Number.isSafeInteger(entry.exitStatus)) {
      violations.push(violation(`${at}.exitStatus`, "must be an integer exit status"));
    }
    if (typeof entry.timedOut !== "boolean") {
      violations.push(violation(`${at}.timedOut`, "must be a boolean"));
    }
    if (!Number.isSafeInteger(entry.durationMs) || (entry.durationMs as number) < 0) {
      violations.push(violation(`${at}.durationMs`, "must be a non-negative integer"));
    }
    for (const key of ["stdout", "stderr"] as const) {
      if (typeof entry[key] !== "string") {
        violations.push(violation(`${at}.${key}`, "must be a string"));
      }
    }
  });
}

function validateSelection(selection: unknown, at: string, violations: Violation[]): void {
  if (!isPlainObject(selection)) {
    violations.push(violation(at, "must be a JSON object"));
    return;
  }
  if (selection.kind === "full-file") return;
  if (selection.kind === "line-range") {
    const startLine = selection.startLine;
    const endLine = selection.endLine;
    if (
      !Number.isSafeInteger(startLine) || (startLine as number) < 1 ||
      !Number.isSafeInteger(endLine) || (endLine as number) < (startLine as number)
    ) {
      violations.push(violation(`${at}.lines`, "line-range requires 1 <= startLine <= endLine"));
    }
    return;
  }
  violations.push(violation(`${at}.kind`, 'must be "full-file" or "line-range"'));
}

function validateSupportingContents(packet: Record<string, unknown>, violations: Violation[]): void {
  const entries = packet.supportingContents;
  if (!Array.isArray(entries)) {
    violations.push(violation("packet.schema.supportingContents", "must be an array"));
    return;
  }
  entries.forEach((entry, index) => {
    const at = `packet.supportingContents.${index}`;
    if (!isPlainObject(entry)) {
      violations.push(violation(at, "entry must be a JSON object"));
      return;
    }
    requireNonEmptyString(entry, "path", `${at}.path`, violations);
    if (typeof entry.content !== "string") {
      violations.push(violation(`${at}.content`, "must be a string"));
    }
    validateSelection(entry.selection, `${at}.selection`, violations);
    if (typeof entry.content === "string" && isHex64(entry.includedContentSha256)) {
      if (computeContentSha256(entry.content) !== entry.includedContentSha256) {
        violations.push(violation(`packet.binding.supportingContent.${index}`, "includedContentSha256 does not match the included content"));
      }
    } else if (!isHex64(entry.includedContentSha256)) {
      violations.push(violation(`${at}.includedContentSha256`, "must be 64 lowercase hex characters"));
    }
  });
}

function validateReviewInstructions(packet: Record<string, unknown>, violations: Violation[]): void {
  const instructions = packet.reviewInstructions;
  if (!isPlainObject(instructions)) {
    violations.push(violation("packet.schema.reviewInstructions", "must be a JSON object"));
    return;
  }
  requireConst(instructions, "doNotEditFiles", true, "packet.reviewInstructions.doNotEditFiles", violations);
  requireConst(instructions, "outputFormat", PACKET_OUTPUT_FORMAT, "packet.reviewInstructions.outputFormat", violations);
}

export function validatePacketShape(packet: unknown): Violation[] {
  const violations: Violation[] = [];
  if (!isPlainObject(packet)) {
    violations.push(violation("packet.schema.type", "packet must be a JSON object"));
    return violations;
  }
  requireConst(packet, "packageType", PACKET_PACKAGE_TYPE, "packet.schema.packageType", violations);
  const snapshot = packet.version === SNAPSHOT_PACKET_VERSION;
  if (snapshot) violations.push(...snapshotViolations(packet, true));
  else if ("snapshot" in packet) violations.push(violation("packet.schema.snapshot", "Wrong packet version"));
  else if (packet.version !== PACKET_VERSION && packet.version !== LEGACY_PACKET_VERSION) {
    violations.push(violation("packet.schema.version", `expected ${JSON.stringify(PACKET_VERSION)} or ${JSON.stringify(LEGACY_PACKET_VERSION)}, got ${JSON.stringify(packet.version)}`));
  }
  requireConst(packet, "canonicalization", PACKET_CANONICALIZATION, "packet.schema.canonicalization", violations);
  if (!isHex64(packet.packetSha256)) {
    violations.push(violation("packet.schema.packetSha256", "must be 64 lowercase hex characters"));
  }
  requireNonEmptyString(packet, "createdAt", "packet.schema.createdAt", violations);
  requireNonEmptyString(packet, "repo", "packet.schema.repo", violations);
  if (!snapshot) requireGitSha(packet, "base", "packet.schema.base", violations);
  requireGitSha(packet, "candidate", "packet.schema.candidate", violations);
  // Intent text and check commands stay non-empty here, not
  // non-whitespace as intent admission now requires: verify runs this
  // validator, and packets written before that admission rule must keep
  // verifying. A stricter packet rule would need a new packet version.
  // Reference: fixtures/receipt-compat/v1.4/blank-intent-content;
  // docs/governance.md, GOV-08.
  requireNonEmptyString(packet, "mission", "packet.schema.mission", violations);
  const criteria = packet.acceptanceCriteria;
  if (!Array.isArray(criteria) || criteria.length === 0) {
    violations.push(violation("packet.schema.acceptanceCriteria", "must be a non-empty array of strings"));
  } else {
    criteria.forEach((entry, index) => {
      if (typeof entry !== "string" || entry.length === 0) {
        violations.push(violation("packet.schema.acceptanceCriteria", `criterion:${index} must be a non-empty string`));
      }
    });
  }
  // Packet 1.1 separates caller-owned intent from worker-owned claims;
  // legacy 1.0 packets predate that split and carry neither field.
  if (packet.version === PACKET_VERSION || snapshot) {
    if (!INTENT_SOURCES.includes(packet.intentSource as never)) {
      violations.push(violation("packet.schema.intentSource", `must be one of ${JSON.stringify(INTENT_SOURCES)}`));
    }
    if (packet.callerRequest !== null && (typeof packet.callerRequest !== "string" || packet.callerRequest.length === 0)) {
      violations.push(violation("packet.schema.callerRequest", "must be a non-empty string or null"));
    }
    if (packet.intentSource === "verbatim-request" && typeof packet.callerRequest !== "string") {
      violations.push(violation("packet.schema.callerRequest", 'intentSource "verbatim-request" requires the verbatim callerRequest'));
    }
    const claims = packet.workerClaims;
    if (!Array.isArray(claims) || (!snapshot && claims.length === 0)) {
      violations.push(violation("packet.schema.workerClaims", "must be a non-empty array of strings"));
    } else {
      requireStringArray(packet, "workerClaims", "packet.schema.workerClaims", violations);
    }
    requireGitSha(packet, "candidateTree", "packet.schema.candidateTree", violations);
  }
  if (!snapshot) validateChange(packet, violations);
  validateCheckEvidence(packet, violations);
  validateSupportingContents(packet, violations);
  requireStringArray(packet, "knownRisks", "packet.schema.knownRisks", violations);
  requireStringArray(packet, "omittedEvidence", "packet.schema.omittedEvidence", violations);
  validateReviewInstructions(packet, violations);
  requirePositiveInteger(packet, "packetBytes", "packet.schema.packetBytes", violations);
  requirePositiveInteger(packet, "maxPacketBytes", "packet.schema.maxPacketBytes", violations);
  return violations;
}

function validateChange(packet: Record<string, unknown>, violations: Violation[]): void {
  requireNonEmptyString(packet, "diff", "packet.schema.diff", violations);
  if (typeof packet.diffStat !== "string") {
    violations.push(violation("packet.schema.diffStat", "must be a string"));
  }
  const changedFiles = packet.changedFiles;
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    violations.push(violation("packet.schema.changedFiles", "must be a non-empty array of strings"));
  } else {
    changedFiles.forEach((entry, index) => {
      if (typeof entry !== "string" || entry.length === 0) {
        violations.push(violation("packet.schema.changedFiles", `changedFiles[${index}] must be a non-empty string`));
      }
    });
  }
}

export function validatePacket(packet: unknown): Violation[] {
  const violations = validatePacketShape(packet);
  if (!isPlainObject(packet)) {
    return violations;
  }
  if (isHex64(packet.packetSha256)) {
    const computed = computePacketSha256(packet);
    if (computed !== packet.packetSha256) {
      violations.push(violation("packet.binding.packetSha256", `expected ${computed}, got ${packet.packetSha256}`));
    }
  }
  if (Number.isSafeInteger(packet.packetBytes)) {
    const canonicalBytes = canonicalPacketBytes(packet);
    if (packet.packetBytes !== canonicalBytes) {
      violations.push(violation("packet.binding.packetBytes", `expected ${canonicalBytes} canonical bytes, got ${packet.packetBytes}`));
    }
  }
  return violations;
}

export function packetIsReviewPacket(packet: unknown): packet is ReviewPacket {
  return isPlainObject(packet) && packet.packageType === PACKET_PACKAGE_TYPE;
}
