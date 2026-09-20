import { violation } from "./helpers.ts";
import { isHex64, isPlainObject } from "./helpers.ts";
import { JUDGMENT_STATUSES, validateJudgmentShape } from "./judgment-schema.ts";
import type { CriticJudgment, ReviewPacket, ValidationResult, Violation } from "./types.ts";

export function validateJudgment({ judgment, packet }: { judgment: unknown; packet: ReviewPacket }): ValidationResult {
  const violations: Violation[] = validateJudgmentShape(judgment);
  if (!isPlainObject(judgment)) {
    return { valid: false, violations };
  }
  if (isHex64(judgment.packetSha256) && judgment.packetSha256 !== packet.packetSha256) {
    violations.push({
      rule: "judgment.binding.packetSha256",
      detail: `judgment is bound to ${judgment.packetSha256} but the reviewed packet is ${packet.packetSha256}`
    });
  }
  violations.push(...deriveLogicalViolations(judgment as unknown as CriticJudgment, packet));
  return { valid: violations.length === 0, violations };
}

function deriveLogicalViolations(judgment: CriticJudgment, packet: ReviewPacket): Violation[] {
  const violations: Violation[] = [];
  const status = judgment.status;
  if (!JUDGMENT_STATUSES.includes(status)) {
    return violations;
  }
  const findings = Array.isArray(judgment.findings) ? judgment.findings : [];
  const claims = Array.isArray(judgment.unsupportedOrAmbiguousClaims) ? judgment.unsupportedOrAmbiguousClaims : [];
  const evidenceChecked = Array.isArray(judgment.evidenceChecked) ? judgment.evidenceChecked : [];
  const returnTo = judgment.criticRouting?.returnTo;
  // Array elements are validated for objectness by validateJudgmentShape,
  // but deriveLogicalViolations must never dereference a non-object: the
  // gate fails closed with violations, it never throws.
  const isPass = (entry: unknown): boolean => isPlainObject(entry) && entry.result === "PASS";

  if (status === "APPROVED") {
    if (findings.length > 0) {
      violations.push({
        rule: "judgment.contradiction.approvedWithFinding",
        detail: `${findings.length} finding(s) accompany APPROVED; findings are for material problems, so a proportionate approval records none`
      });
    }
    if (claims.length > 0) {
      violations.push({
        rule: "judgment.contradiction.approvedWithUnsupportedClaim",
        detail: `${claims.length} unsupported or ambiguous claim(s) accompany APPROVED`
      });
    }
    if (evidenceChecked.some((entry) => !isPass(entry))) {
      violations.push({
        rule: "judgment.contradiction.approvedWithUnpassedJudgmentEvidence",
        detail: "evidenceChecked contains FAIL or NOT_RUN alongside APPROVED"
      });
    }
    if (packet.checkEvidence.some((entry) => entry.exitStatus !== 0 || entry.timedOut)) {
      violations.push({
        rule: "judgment.contradiction.approvedWithFailedPacketEvidence",
        detail: "packet checkEvidence contains a failed or timed-out command alongside APPROVED"
      });
    }
    if (returnTo !== "Landing") {
      violations.push({
        rule: "judgment.contradiction.approvedReturnTo",
        detail: `APPROVED must return to Landing, got ${String(returnTo)}`
      });
    }
  }

  if (status !== "APPROVED" && returnTo === "Landing") {
    violations.push({
      rule: "judgment.contradiction.nonApprovedReturnToLanding",
      detail: `${status} cannot route to Landing`
    });
  }

  if (status === "ESCALATE" && returnTo !== "Human") {
    violations.push({
      rule: "judgment.contradiction.escalateReturnTo",
      detail: `ESCALATE must return to Human, got ${String(returnTo)}`
    });
  }

  if (status === "LOOP" && findings.length === 0) {
    violations.push({
      rule: "judgment.contradiction.loopWithoutFindings",
      detail: "LOOP requires at least one worker-repairable finding"
    });
  }

  if (
    (status === "BLOCKED" || status === "ESCALATE") &&
    findings.length === 0 &&
    claims.length === 0 &&
    evidenceChecked.every(isPass)
  ) {
    violations.push({
      rule: "judgment.contradiction.nonApprovalWithoutReason",
      detail: `${status} requires a finding, an unsupported claim, or non-PASS checked evidence`
    });
  }

  return violations;
}

export function invalidResult(violations: Violation[]): ValidationResult {
  return { valid: false, violations };
}

export { violation };
