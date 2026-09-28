import { isHex64, isPlainObject, violation } from "./helpers.ts";
import {
  JUDGMENT_PACKAGE_TYPE,
  JUDGMENT_VERSION,
  type ClaimStatus,
  type Confidence,
  type CriticJudgment,
  type EvidenceResult,
  type FaultDomain,
  type FindingSeverity,
  type JudgmentStatus,
  type ObligationKind,
  type ObligationResult,
  type ReturnTo,
  type Violation
} from "./types.ts";

export const JUDGMENT_STATUSES: readonly JudgmentStatus[] = ["APPROVED", "LOOP", "BLOCKED", "ESCALATE"];
const SEVERITIES: readonly FindingSeverity[] = ["critical", "major", "minor"];
const FAULT_DOMAINS: readonly FaultDomain[] = [
  "IMPLEMENTATION_DEFECT",
  "EVIDENCE_GAP",
  "SPEC_AMBIGUITY",
  "SCHEMA_OR_HARNESS_DEFECT",
  "CRITIC_ERROR",
  "ENVIRONMENT_FAILURE",
  "UNCLASSIFIED"
];
const CONFIDENCES: readonly Confidence[] = ["LOW", "MEDIUM", "HIGH", "UNKNOWN"];
const EVIDENCE_RESULTS: readonly EvidenceResult[] = ["PASS", "FAIL", "NOT_RUN"];
const CLAIM_STATUSES: readonly ClaimStatus[] = ["AMBIGUOUS", "UNSUPPORTED"];
const OBLIGATION_KINDS: readonly ObligationKind[] = ["criterion", "claim"];
const OBLIGATION_RESULTS: readonly ObligationResult[] = ["PASS", "FAIL", "UNSUPPORTED"];
const RETURN_TO: readonly ReturnTo[] = ["Worker", "Planner", "Human", "Landing"];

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

function requireEnum(object: Record<string, unknown>, key: string, allowed: readonly string[], rule: string, violations: Violation[]): void {
  if (!allowed.includes(object[key] as string)) {
    violations.push(violation(rule, `expected one of ${JSON.stringify(allowed)}, got ${JSON.stringify(object[key])}`));
  }
}

function requireArray(object: Record<string, unknown>, key: string, rule: string, violations: Violation[]): boolean {
  if (!Array.isArray(object[key])) {
    violations.push(violation(rule, "must be an array"));
    return false;
  }
  return true;
}

export function validateJudgmentShape(judgment: unknown): Violation[] {
  const violations: Violation[] = [];
  if (!isPlainObject(judgment)) {
    violations.push(violation("judgment.schema.type", "judgment must be a JSON object"));
    return violations;
  }
  requireConst(judgment, "packageType", JUDGMENT_PACKAGE_TYPE, "judgment.schema.packageType", violations);
  requireConst(judgment, "version", JUDGMENT_VERSION, "judgment.schema.version", violations);
  if (!isHex64(judgment.packetSha256)) {
    violations.push(violation("judgment.schema.packetSha256", "must be 64 lowercase hex characters"));
  }
  requireEnum(judgment, "status", JUDGMENT_STATUSES, "judgment.schema.status", violations);
  validateFindings(judgment, violations);
  validateEvidenceChecked(judgment, violations);
  validateClaims(judgment, violations);
  validateObligationVerdicts(judgment, violations);
  validateRouting(judgment, violations);
  return violations;
}

// Shape only. Whether verdicts are required, and whether they cover every
// declared obligation, depends on the packet (validate-judgment.ts).
function validateObligationVerdicts(judgment: Record<string, unknown>, violations: Violation[]): void {
  if (judgment.obligationVerdicts === undefined) return;
  if (!requireArray(judgment, "obligationVerdicts", "judgment.schema.obligationVerdicts", violations)) return;
  (judgment.obligationVerdicts as unknown[]).forEach((entry, index) => {
    const at = `judgment.obligationVerdicts.${index}`;
    if (!isPlainObject(entry)) {
      violations.push(violation(at, "entry must be a JSON object"));
      return;
    }
    requireEnum(entry, "obligation", OBLIGATION_KINDS, `${at}.obligation`, violations);
    if (!Number.isSafeInteger(entry.index) || (entry.index as number) < 0) {
      violations.push(violation(`${at}.index`, "must be a non-negative integer"));
    }
    requireEnum(entry, "result", OBLIGATION_RESULTS, `${at}.result`, violations);
    requireNonEmptyString(entry, "evidence", `${at}.evidence`, violations);
  });
}

function validateFindings(judgment: Record<string, unknown>, violations: Violation[]): void {
  if (!requireArray(judgment, "findings", "judgment.schema.findings", violations)) return;
  (judgment.findings as unknown[]).forEach((entry, index) => {
    const at = `judgment.finding.${index}`;
    if (!isPlainObject(entry)) {
      violations.push(violation(at, "finding must be a JSON object"));
      return;
    }
    requireEnum(entry, "severity", SEVERITIES, `${at}.severity`, violations);
    requireEnum(entry, "faultDomain", FAULT_DOMAINS, `${at}.faultDomain`, violations);
    requireEnum(entry, "confidence", CONFIDENCES, `${at}.confidence`, violations);
    for (const key of ["issue", "evidence", "requiredAction", "requiredEvidence", "suggestedResolution"] as const) {
      requireNonEmptyString(entry, key, `${at}.${key}`, violations);
    }
  });
}

function validateEvidenceChecked(judgment: Record<string, unknown>, violations: Violation[]): void {
  if (!requireArray(judgment, "evidenceChecked", "judgment.schema.evidenceChecked", violations)) return;
  (judgment.evidenceChecked as unknown[]).forEach((entry, index) => {
    const at = `judgment.evidenceChecked.${index}`;
    if (!isPlainObject(entry)) {
      violations.push(violation(at, "entry must be a JSON object"));
      return;
    }
    requireNonEmptyString(entry, "label", `${at}.label`, violations);
    requireEnum(entry, "result", EVIDENCE_RESULTS, `${at}.result`, violations);
    if (typeof entry.notes !== "string") {
      violations.push(violation(`${at}.notes`, "must be a string"));
    }
  });
}

function validateClaims(judgment: Record<string, unknown>, violations: Violation[]): void {
  if (!requireArray(judgment, "unsupportedOrAmbiguousClaims", "judgment.schema.unsupportedOrAmbiguousClaims", violations)) return;
  (judgment.unsupportedOrAmbiguousClaims as unknown[]).forEach((entry, index) => {
    const at = `judgment.unsupportedOrAmbiguousClaims.${index}`;
    if (!isPlainObject(entry)) {
      violations.push(violation(at, "entry must be a JSON object"));
      return;
    }
    requireNonEmptyString(entry, "claim", `${at}.claim`, violations);
    requireEnum(entry, "status", CLAIM_STATUSES, `${at}.status`, violations);
    requireNonEmptyString(entry, "requiredResolution", `${at}.requiredResolution`, violations);
  });
}

function validateRouting(judgment: Record<string, unknown>, violations: Violation[]): void {
  const routing = judgment.criticRouting;
  if (!isPlainObject(routing)) {
    violations.push(violation("judgment.schema.criticRouting", "must be a JSON object"));
    return;
  }
  requireEnum(routing, "returnTo", RETURN_TO, "judgment.criticRouting.returnTo", violations);
  requireNonEmptyString(routing, "reason", "judgment.criticRouting.reason", violations);
}

export function judgmentIsCriticJudgment(judgment: unknown): judgment is CriticJudgment {
  return isPlainObject(judgment) && judgment.packageType === JUDGMENT_PACKAGE_TYPE;
}
