import { validateConfigurationRecord } from "./critic-configuration.ts";
import { isHex64, isPlainObject, violation } from "./helpers.ts";
import type { Violation } from "./types.ts";

// 1.7 is read-only history: only the removed two-process experiment wrote it, and
// a review writes 1.6. Reference: src/verify-staged-receipt.ts.
export const RECEIPT_VERSIONS = ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7"] as const;
export type SupportedReceiptVersion = (typeof RECEIPT_VERSIONS)[number];

export function receiptAtLeast(version: SupportedReceiptVersion, minimum: SupportedReceiptVersion): boolean {
  return RECEIPT_VERSIONS.indexOf(version) >= RECEIPT_VERSIONS.indexOf(minimum);
}

// Receipt 1.5 is always a snapshot review and earlier versions never are.
// From 1.6 one version covers both kinds, and the subject says which.
export function isSnapshotReceipt(version: SupportedReceiptVersion, subject: Record<string, unknown>): boolean {
  return version === "1.5" || (receiptAtLeast(version, "1.6") && "snapshot" in subject);
}

const INTENT_SOURCE_VALUES = ["verbatim-request", "harness", "worker-reformulation"] as const;

export interface ReceiptShapeResult {
  receipt: Record<string, unknown> | null;
  version: SupportedReceiptVersion | null;
  violations: Violation[];
}

const ROUTES = ["APPROVED", "LOOP", "BLOCKED", "ESCALATE"] as const;
const USAGE_STATUSES = ["captured", "unavailable", "invalid"] as const;
const RUNTIME_FAILURE_REASONS = ["nonzero-exit", "signalled", "timed-out", "spawn-failed", "adapter-error"] as const;

function requireNonEmptyString(
  object: Record<string, unknown>,
  key: string,
  rule: string,
  violations: Violation[]
): void {
  if (typeof object[key] !== "string" || (object[key] as string).length === 0) {
    violations.push(violation(rule, "must be a non-empty string"));
  }
}

function requireStringArray(value: unknown, rule: string, violations: Violation[], allowEmpty = true): void {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    violations.push(violation(rule, allowEmpty ? "must be an array of strings" : "must be a non-empty array of strings"));
    return;
  }
  value.forEach((entry, index) => {
    if (typeof entry !== "string" || entry.length === 0) {
      violations.push(violation(rule, `${rule.slice(rule.lastIndexOf(".") + 1)}[${index}] must be a non-empty string`));
    }
  });
}

function validateSubject(value: unknown, version: SupportedReceiptVersion, violations: Violation[]): void {
  if (!isPlainObject(value)) {
    violations.push(violation("verify.subject.shape", "subject must be a JSON object"));
    return;
  }
  const snapshot = isSnapshotReceipt(version, value);
  for (const key of ["repo", "base", "candidate", "mission"] as const) {
    if (key === "base" && snapshot) continue;
    requireNonEmptyString(value, key, `verify.subject.${key}`, violations);
  }
  requireStringArray(value.acceptanceCriteria, "verify.subject.acceptanceCriteria", violations, false);
  if (snapshot ? !isPlainObject(value.snapshot) || "base" in value : "snapshot" in value) {
    violations.push(violation("verify.subject.snapshot", "Subject mode and receipt version disagree"));
  }
  if (receiptAtLeast(version, "1.4")) {
    if (typeof value.candidateTree !== "string" || !/^[0-9a-f]{40,64}$/.test(value.candidateTree)) {
      violations.push(violation("verify.subject.candidateTree", "must be a 40+ character lowercase hex git object id"));
    }
    if (!INTENT_SOURCE_VALUES.includes(value.intentSource as (typeof INTENT_SOURCE_VALUES)[number])) {
      violations.push(violation("verify.subject.intentSource", `must be one of ${JSON.stringify(INTENT_SOURCE_VALUES)}`));
    }
    if (value.callerRequest !== null && (typeof value.callerRequest !== "string" || value.callerRequest.length === 0)) {
      violations.push(violation("verify.subject.callerRequest", "must be a non-empty string or null"));
    }
    requireStringArray(value.workerClaims, "verify.subject.workerClaims", violations, snapshot);
  }
}

function validateEvidenceIdentity(value: unknown, violations: Violation[]): void {
  if (!isPlainObject(value)) {
    violations.push(violation("verify.evidenceIdentity.shape", "evidenceIdentity must be a JSON object"));
    return;
  }
  if (!isHex64(value.packetSha256)) {
    violations.push(violation("verify.evidenceIdentity.packetSha256", "must be 64 lowercase hex characters"));
  }
  if (!Number.isSafeInteger(value.packetBytes) || (value.packetBytes as number) <= 0) {
    violations.push(violation("verify.evidenceIdentity.packetBytes", "must be a positive integer"));
  }
}

function validateExecution(value: unknown, violations: Violation[]): void {
  if (!isPlainObject(value)) {
    violations.push(violation("verify.reviewerBoundary.runtime.execution", "execution must be a JSON object"));
    return;
  }
  if (value.status !== "completed" && value.status !== "failed") {
    violations.push(violation("verify.reviewerBoundary.runtime.execution.status", 'must be "completed" or "failed"'));
  }
  if (value.exitStatus !== null && !Number.isSafeInteger(value.exitStatus)) {
    violations.push(violation("verify.reviewerBoundary.runtime.execution.exitStatus", "must be an integer or null"));
  }
  if (value.signal !== null && (typeof value.signal !== "string" || value.signal.length === 0)) {
    violations.push(violation("verify.reviewerBoundary.runtime.execution.signal", "must be a non-empty string or null"));
  }
  if (value.errorCode !== null && (typeof value.errorCode !== "string" || value.errorCode.length === 0)) {
    violations.push(violation("verify.reviewerBoundary.runtime.execution.errorCode", "must be a non-empty string or null"));
  }
  if (value.status === "completed") {
    if (value.failureReason !== null || value.exitStatus !== 0 || value.signal !== null || value.errorCode !== null) {
      violations.push(
        violation(
          "verify.reviewerBoundary.runtime.execution.consistency",
          "completed execution requires failureReason null, exitStatus 0, signal null, and errorCode null"
        )
      );
    }
    return;
  }
  if (value.status !== "failed") return;
  if (!RUNTIME_FAILURE_REASONS.includes(value.failureReason as (typeof RUNTIME_FAILURE_REASONS)[number])) {
    violations.push(
      violation(
        "verify.reviewerBoundary.runtime.execution.failureReason",
        'must be "nonzero-exit", "signalled", "timed-out", "spawn-failed", or "adapter-error"'
      )
    );
    return;
  }
  if (value.failureReason === "nonzero-exit" && (!Number.isSafeInteger(value.exitStatus) || value.exitStatus === 0)) {
    violations.push(
      violation("verify.reviewerBoundary.runtime.execution.consistency", "nonzero-exit requires a nonzero integer exitStatus")
    );
  }
  if (value.failureReason === "signalled" && (typeof value.signal !== "string" || value.signal.length === 0)) {
    violations.push(violation("verify.reviewerBoundary.runtime.execution.consistency", "signalled requires a non-empty signal"));
  }
  if (value.failureReason === "spawn-failed" && (typeof value.errorCode !== "string" || value.errorCode.length === 0)) {
    violations.push(violation("verify.reviewerBoundary.runtime.execution.consistency", "spawn-failed requires a non-empty errorCode"));
  }
}

function validateRuntime(value: unknown, version: SupportedReceiptVersion, violations: Violation[]): void {
  if (value === null) return;
  if (!isPlainObject(value)) {
    violations.push(violation("verify.reviewerBoundary.runtime", "runtime must be a JSON object or null"));
    return;
  }
  requireNonEmptyString(value, "runtime", "verify.reviewerBoundary.runtime.runtime", violations);
  if (value.version !== null && typeof value.version !== "string") {
    violations.push(violation("verify.reviewerBoundary.runtime.version", "must be a string or null"));
  }
  if (typeof value.admitted !== "boolean") {
    violations.push(violation("verify.reviewerBoundary.runtime.admitted", "must be a boolean"));
  }
  requireStringArray(value.invocationFlags, "verify.reviewerBoundary.runtime.invocationFlags", violations);
  if (receiptAtLeast(version, "1.2")) {
    validateExecution(value.execution, violations);
  } else if (value.exitStatus !== null && !Number.isSafeInteger(value.exitStatus)) {
    violations.push(violation("verify.reviewerBoundary.runtime.exitStatus", "must be an integer or null"));
  }
  for (const key of ["stderrBounded", "outputBounded"] as const) {
    if (typeof value[key] !== "string") {
      violations.push(violation(`verify.reviewerBoundary.runtime.${key}`, "must be a string"));
    }
  }
}

function validateIsolation(value: unknown, violations: Violation[]): void {
  if (value === null) return;
  if (!isPlainObject(value)) {
    violations.push(violation("verify.reviewerBoundary.isolation", "isolation must be a JSON object or null"));
    return;
  }
  for (const key of ["contractVersion", "trustLevel", "backend"] as const) {
    requireNonEmptyString(value, key, `verify.reviewerBoundary.isolation.${key}`, violations);
  }
  if (typeof value.strongIsolationEquivalent !== "boolean") {
    violations.push(violation("verify.reviewerBoundary.isolation.strongIsolationEquivalent", "must be a boolean"));
  }
  requireStringArray(value.gaps, "verify.reviewerBoundary.isolation.gaps", violations);
}

function validateUsage(value: unknown, violations: Violation[]): void {
  if (value === null) return;
  if (!isPlainObject(value)) {
    violations.push(violation("verify.reviewerBoundary.usage", "usage must be a JSON object or null"));
    return;
  }
  requireNonEmptyString(value, "source", "verify.reviewerBoundary.usage.source", violations);
  if (!USAGE_STATUSES.includes(value.status as (typeof USAGE_STATUSES)[number])) {
    violations.push(violation("verify.reviewerBoundary.usage.status", 'must be "captured", "unavailable", or "invalid"'));
  }
}

function validateReviewerBoundary(value: unknown, version: SupportedReceiptVersion, violations: Violation[]): void {
  if (!isPlainObject(value)) {
    violations.push(violation("verify.reviewerBoundary.shape", "reviewerBoundary must be a JSON object"));
    return;
  }
  if (version === "1.7" ? !isPlainObject(value.phases) : value.phases !== undefined) violations.push(violation("verify.reviewerBoundary.phases", "version 1.7 requires phase provenance; legacy receipts cannot claim it"));
  validateRuntime(value.runtime, version, violations);
  validateIsolation(value.isolation, violations);
  validateUsage(value.usage, violations);
  if (receiptAtLeast(version, "1.6")) {
    if (value.runtime === null) {
      if (value.configuration !== null) {
        violations.push(violation("verify.reviewerBoundary.configuration", "must be null when no reviewer runtime is recorded"));
      }
    } else {
      validateConfigurationRecord(value.configuration, violations);
    }
  } else if ("configuration" in value) {
    violations.push(violation("verify.reviewerBoundary.configuration", `receipt ${version} predates the configuration record; 1.6 introduced it`));
  }
  if (value.skipReason !== undefined && (typeof value.skipReason !== "string" || value.skipReason.length === 0)) {
    violations.push(violation("verify.reviewerBoundary.skipReason", "must be a non-empty string when present"));
  }
}

function validateRecordedValidation(value: unknown, violations: Violation[]): void {
  if (!isPlainObject(value)) {
    violations.push(violation("verify.validation.shape", "validation must be a JSON object"));
    return;
  }
  if (typeof value.valid !== "boolean") {
    violations.push(violation("verify.validation.valid", "must be a boolean"));
  }
  if (!Array.isArray(value.violations)) {
    violations.push(violation("verify.validation.violations", "must be an array"));
    return;
  }
  value.violations.forEach((entry, index) => {
    if (!isPlainObject(entry)) {
      violations.push(violation("verify.validation.violations", `violations[${index}] must be a JSON object`));
      return;
    }
    requireNonEmptyString(entry, "rule", "verify.validation.violations.rule", violations);
    requireNonEmptyString(entry, "detail", "verify.validation.violations.detail", violations);
  });
}

function validateMutationCheck(value: unknown, violations: Violation[]): void {
  if (!isPlainObject(value)) {
    violations.push(violation("verify.mutationCheck.shape", "mutationCheck must be a JSON object"));
    return;
  }
  if (typeof value.checked !== "boolean") {
    violations.push(violation("verify.mutationCheck.checked", "must be a boolean"));
  }
  if (typeof value.changed !== "boolean") {
    violations.push(violation("verify.mutationCheck.changed", "must be a boolean"));
  }
  if (value.reason !== undefined && (typeof value.reason !== "string" || value.reason.length === 0)) {
    violations.push(violation("verify.mutationCheck.reason", "must be a non-empty string when present"));
  }
  if (value.changed === true && value.checked !== true) {
    violations.push(violation("verify.mutationCheck.consistency", "changed can be true only when checked is true"));
  }
}

function validatePolicyIdentity(receipt: Record<string, unknown>, violations: Violation[]): void {
  const value = receipt.policyIdentity;
  if (value === null) {
    if (receipt.judgment !== null && receipt.judgment !== undefined) {
      violations.push(violation("verify.policyIdentity.missing", "a receipt carrying a judgment must record the critic policy identity"));
    }
    return;
  }
  if (!isPlainObject(value)) {
    violations.push(violation("verify.policyIdentity.shape", "policyIdentity must be a JSON object or null"));
    return;
  }
  for (const key of ["effectiveCriticPromptSha256", "effectiveJudgmentSchemaSha256"]) {
    if (typeof value[key] !== "string" || !/^[0-9a-f]{64}$/.test(value[key] as string)) {
      violations.push(violation(`verify.policyIdentity.${key}`, "must be a 64 character lowercase hex sha256"));
    }
  }
}

export function validateReceiptShape(value: unknown): ReceiptShapeResult {
  const violations: Violation[] = [];
  if (!isPlainObject(value)) {
    violations.push(violation("verify.receipt.type", "receipt must be a JSON object"));
    return { receipt: null, version: null, violations };
  }
  if (value.packageType !== "torture-receipt") {
    violations.push(violation("verify.receipt.packageType", `expected "torture-receipt", got ${JSON.stringify(value.packageType)}`));
  }
  const version = RECEIPT_VERSIONS.find((supported) => supported === value.version);
  if (version === undefined) {
    violations.push(violation("verify.receipt.version", `expected receipt ${RECEIPT_VERSIONS[0]} through ${RECEIPT_VERSIONS.at(-1)}, got ${JSON.stringify(value.version)}`));
    return { receipt: value, version: null, violations };
  }
  if (version !== "1.0") {
    requireNonEmptyString(value, "kernelVersion", "verify.receipt.kernelVersion", violations);
  }
  requireNonEmptyString(value, "receiptId", "verify.receipt.receiptId", violations);
  requireNonEmptyString(value, "createdAt", "verify.receipt.createdAt", violations);
  if (!ROUTES.includes(value.route as (typeof ROUTES)[number])) {
    violations.push(violation("verify.receipt.route", "must be APPROVED, LOOP, BLOCKED, or ESCALATE"));
  }
  requireNonEmptyString(value, "routeReason", "verify.receipt.routeReason", violations);
  if (value.judgment !== null && !isPlainObject(value.judgment)) {
    violations.push(violation("verify.judgment.type", "judgment must be a JSON object or null"));
  }
  validateSubject(value.subject, version, violations);
  validateEvidenceIdentity(value.evidenceIdentity, violations);
  validateReviewerBoundary(value.reviewerBoundary, version, violations);
  validateRecordedValidation(value.validation, violations);
  validateMutationCheck(value.mutationCheck, violations);
  if (receiptAtLeast(version, "1.4")) {
    validatePolicyIdentity(value, violations);
  }
  return { receipt: value, version, violations };
}
