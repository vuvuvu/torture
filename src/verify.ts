import { phaseProvenanceProblem } from "./adapters/reviewer/claude.ts";
import { BUNDLED_REVIEWER_RUNTIMES, recordedSelection } from "./adapters/reviewer/resolve.ts";
import { CRITIC_SETTINGS } from "./core/critic-configuration.ts";
import { isPlainObject, violation } from "./core/helpers.ts";
import { canonicalize } from "./core/canonical.ts";
import { LEGACY_PACKET_VERSION, PACKET_VERSION, SNAPSHOT_PACKET_VERSION } from "./core/types.ts";
import { deriveRoute, type RouteDerivation } from "./core/derive-route.ts";
import { validatePacket } from "./core/packet-schema.ts";
import { isSnapshotReceipt, receiptAtLeast, validateReceiptShape, type SupportedReceiptVersion } from "./core/receipt-schema.ts";
import { outputAgreesWithJudgment } from "./core/recorded-output.ts";
import { validateJudgment } from "./core/validate-judgment.ts";
import type { CriticConfigurationRecord, JudgmentStatus, ReviewPacket, RuntimeExecution, ValidationResult, Violation } from "./core/types.ts";

export interface VerifyReceiptInput {
  receipt: unknown;
  packet: unknown;
}

export interface VerifyOutcome {
  verified: boolean;
  violations: Violation[];
}

function equalStringArrays(left: unknown, right: unknown): boolean {
  return Array.isArray(left) && Array.isArray(right) &&
    left.length === right.length && left.every((entry, index) => entry === right[index]);
}

// The validity flag and the ordered rule ids are the recorded decision.
// Violation detail is diagnostic wording, which governance leaves free to
// change between releases, so it is not compared: a reworded message must not
// make an older receipt look altered.
function equalValidation(left: ValidationResult, right: ValidationResult): boolean {
  return left.valid === right.valid &&
    left.violations.length === right.violations.length &&
    left.violations.every((entry, index) => {
      const other = right.violations[index];
      return other !== undefined && entry.rule === other.rule;
    });
}

function recordedValidation(value: Record<string, unknown>): ValidationResult {
  return value.validation as unknown as ValidationResult;
}

function compareRoute(receipt: Record<string, unknown>, derived: RouteDerivation, violations: Violation[]): void {
  if (receipt.route !== derived.route) {
    violations.push(violation("verify.route", `receipt records route ${JSON.stringify(receipt.route)}, re-derivation yields ${JSON.stringify(derived.route)}`));
  }
  if (receipt.routeReason !== derived.routeReason) {
    violations.push(
      violation(
        "verify.routeReason",
        `receipt records routeReason ${JSON.stringify(receipt.routeReason)}, re-derivation yields ${JSON.stringify(derived.routeReason)}`
      )
    );
  }
}

// Receipt 1.6 records the requested model and effort twice: as the request and
// in the flags of the invocation. For a bundled runtime the two must say the
// same. A receipt without flags whose reviewer did not complete built no
// invocation, so there is nothing to compare. This is consistency within the
// receipt; it says nothing about the model a provider served.
function compareRequestedConfiguration(boundary: Record<string, unknown>, violations: Violation[]): void {
  const runtime = boundary.runtime;
  if (!isPlainObject(runtime) || !Array.isArray(runtime.invocationFlags) || !isPlainObject(runtime.execution)) return;
  if (runtime.invocationFlags.length === 0 && runtime.execution.status !== "completed") return;
  const passed = recordedSelection(runtime.runtime, runtime.invocationFlags as string[]);
  if (passed === null) return;
  const requested = (boundary.configuration as CriticConfigurationRecord).requested;
  for (const setting of CRITIC_SETTINGS) {
    const request = requested[setting];
    const expected = request.state === "requested" ? [request.value] : [];
    if (!equalStringArrays(passed[setting], expected)) {
      violations.push(violation(
        `verify.binding.configuration.requested.${setting}`,
        `receipt records ${JSON.stringify(request)}, its invocation flags pass ${JSON.stringify(passed[setting])}`
      ));
    }
  }
}

// The packet versions the kernels writing each receipt version produced.
// Packet 1.1 and receipt 1.4 arrived in one commit (8ac85cc), so no earlier
// receipt describes a packet with obligations and no later one a packet
// without. A mixed pair was edited, and would otherwise be read under rules
// neither kernel had: a packet relabelled 1.0 needs no obligation verdicts,
// and a receipt relabelled 1.2 need not have observed the workspace.
function packetVersionFor(version: SupportedReceiptVersion, snapshot: boolean): string {
  if (!receiptAtLeast(version, "1.4")) return LEGACY_PACKET_VERSION;
  return snapshot ? SNAPSHOT_PACKET_VERSION : PACKET_VERSION;
}

// Consumer-side verification re-derives artifact consistency only. It does
// not authenticate the reviewer or prove that recorded events occurred.
export function verifyReceipt(input: VerifyReceiptInput): VerifyOutcome {
  const receiptShape = validateReceiptShape(input.receipt);
  const violations = [...receiptShape.violations];

  if (receiptShape.receipt === null) {
    return { verified: false, violations };
  }
  if (receiptShape.version === null) {
    return { verified: false, violations };
  }

  const receipt = receiptShape.receipt;
  const packet = input.packet;
  if (!isPlainObject(packet)) {
    violations.push(violation("verify.packet.type", "packet must be a JSON object"));
    return { verified: false, violations };
  }
  const packetSchemaViolations = validatePacket(packet);
  for (const entry of packetSchemaViolations) {
    violations.push(violation("verify.packet.schema", `${entry.rule}: ${entry.detail}`));
  }

  // Semantic checks may safely dereference receipt and packet fields only
  // after both structures pass their complete shape validation.
  if (violations.length > 0) {
    return { verified: false, violations };
  }

  const subject = receipt.subject as Record<string, unknown>;
  for (const key of ["repo", "base", "candidate", "mission"] as const) {
    if (subject[key] !== packet[key]) {
      violations.push(
        violation(
          `verify.binding.subject.${key}`,
          `receipt records ${JSON.stringify(subject[key])}, packet records ${JSON.stringify(packet[key])}`
        )
      );
    }
  }
  const snapshot = isSnapshotReceipt(receiptShape.version, subject);
  if (snapshot !== (packet.version === SNAPSHOT_PACKET_VERSION) || (snapshot && canonicalize(subject.snapshot) !== canonicalize(packet.snapshot))) {
    violations.push(violation("verify.binding.subject.snapshot", "Snapshot mode or evidence manifest differs"));
  }
  const packetVersion = packetVersionFor(receiptShape.version, snapshot);
  if (packet.version !== packetVersion) {
    violations.push(violation(
      "verify.binding.packetVersion",
      `receipt ${receiptShape.version} was only written for packet ${packetVersion}, got packet ${JSON.stringify(packet.version)}`
    ));
  }
  if (receiptAtLeast(receiptShape.version, "1.4")) {
    for (const key of ["candidateTree", "intentSource", "callerRequest"] as const) {
      if (subject[key] !== packet[key]) {
        violations.push(violation(`verify.binding.subject.${key}`, `receipt records ${JSON.stringify(subject[key])}, packet records ${JSON.stringify(packet[key])}`));
      }
    }
    if (!equalStringArrays(subject.workerClaims, packet.workerClaims)) {
      violations.push(violation("verify.binding.subject.workerClaims", `receipt records ${JSON.stringify(subject.workerClaims)}, packet records ${JSON.stringify(packet.workerClaims)}`));
    }
  }
  if (!equalStringArrays(subject.acceptanceCriteria, packet.acceptanceCriteria)) {
    violations.push(
      violation(
        "verify.binding.subject.acceptanceCriteria",
        `receipt records ${JSON.stringify(subject.acceptanceCriteria)}, packet records ${JSON.stringify(packet.acceptanceCriteria)}`
      )
    );
  }

  const identity = receipt.evidenceIdentity as Record<string, unknown>;
  if (identity.packetSha256 !== packet.packetSha256) {
    violations.push(
      violation(
        "verify.binding.packetSha256",
        `receipt binds ${JSON.stringify(identity.packetSha256)}, packet declares ${JSON.stringify(packet.packetSha256)}`
      )
    );
  }
  if (identity.packetBytes !== packet.packetBytes) {
    violations.push(
      violation(
        "verify.binding.packetBytes",
        `receipt binds ${JSON.stringify(identity.packetBytes)} bytes, packet declares ${JSON.stringify(packet.packetBytes)}`
      )
    );
  }

  const reviewerBoundary = receipt.reviewerBoundary as Record<string, unknown>;
  // Only over a well-formed receipt; a malformed one is already refused above.
  if (receiptAtLeast(receiptShape.version, "1.6") && receiptShape.violations.length === 0) {
    compareRequestedConfiguration(reviewerBoundary, violations);
  }
  if (receiptShape.version === "1.7") {
    const runtime = reviewerBoundary.runtime as Record<string, unknown> | null;
    const problem = phaseProvenanceProblem(reviewerBoundary.phases, packet as unknown as ReviewPacket, receipt.judgment, runtime?.invocationFlags, receipt.policyIdentity);
    if (runtime?.runtime !== "claude" || problem !== null) violations.push(violation("verify.binding.phases", problem ?? "two-phase provenance requires Claude"));
  }
  const validation = recordedValidation(receipt);
  const mutationCheck = receipt.mutationCheck as Record<string, unknown>;
  const judgment = receipt.judgment;

  // Schema 1.2 and 1.3 share the modern structural re-derivation. For 1.2,
  // preserve the historical interpretation by treating its mutation check
  // as available. Schema 1.3 derives directly from its recorded checked and
  // changed facts.
  const observedExit = receiptAtLeast(receiptShape.version, "1.3");
  const modernVersion = receiptShape.version === "1.2" || observedExit;
  const routeMutationCheck = {
    checked: observedExit ? mutationCheck.checked === true : true,
    changed: mutationCheck.changed === true
  };
  if (
    observedExit &&
    reviewerBoundary.runtime !== null &&
    mutationCheck.checked !== true &&
    mutationCheck.reason !== "workspace-observation-unavailable"
  ) {
    violations.push(violation("verify.mutationCheck.reason", "an unavailable post-review observation must record workspace-observation-unavailable"));
  }

  if (judgment === null) {
    if (receipt.route !== "BLOCKED") {
      violations.push(violation("verify.skip.route", `a receipt without a judgment must route BLOCKED, got ${JSON.stringify(receipt.route)}`));
    }
    if (validation.valid !== false) {
      violations.push(violation("verify.skip.validation", "a receipt without a judgment must record validation.valid = false"));
    }
    if (reviewerBoundary.runtime === null && typeof reviewerBoundary.skipReason !== "string") {
      violations.push(violation("verify.skip.reviewer", "a skipped review must record a non-empty skipReason"));
    }
    if (modernVersion) {
      const runtime = reviewerBoundary.runtime;
      const execution = runtime === null
        ? null
        : (runtime as Record<string, unknown>).execution as RuntimeExecution;
      compareRoute(
        receipt,
        deriveRoute({
          validation,
          judgment: null,
          execution,
          reviewerAdmitted: runtime !== null && (runtime as Record<string, unknown>).admitted === true,
          mutationCheck: routeMutationCheck,
          skipReason: typeof reviewerBoundary.skipReason === "string" ? reviewerBoundary.skipReason : undefined
        }),
        violations
      );
    }
    return { verified: violations.length === 0, violations };
  }

  if (reviewerBoundary.runtime === null) {
    violations.push(violation("verify.reviewer.runtime", "a receipt with a judgment must record reviewer runtime provenance"));
  }

  // Receipts from 1.3 on, the versions whose adapters are in this
  // repository's history. A runtime of another name may record other text.
  const recorded = reviewerBoundary.runtime as Record<string, unknown> | null;
  if (
    observedExit && recorded !== null && BUNDLED_REVIEWER_RUNTIMES.includes(recorded.runtime as string) &&
    !outputAgreesWithJudgment(recorded.outputBounded as string, judgment as Record<string, unknown>)
  ) {
    violations.push(violation("verify.binding.judgment.output", "the judgment differs from the reviewer output the receipt records"));
  }

  const derivedValidation = validateJudgment({ judgment, packet: packet as unknown as ReviewPacket });
  if (!equalValidation(validation, derivedValidation)) {
    violations.push(
      violation(
        "verify.judgment.validation",
        `recorded validation does not match current re-validation: ${JSON.stringify(derivedValidation)}`
      )
    );
  }

  if (modernVersion) {
    const runtime = reviewerBoundary.runtime;
    const execution = runtime === null
      ? null
      : (runtime as Record<string, unknown>).execution as RuntimeExecution;
    compareRoute(
      receipt,
      deriveRoute({
        validation: derivedValidation,
        judgment: judgment as { status: JudgmentStatus },
        execution,
        reviewerAdmitted: runtime !== null && (runtime as Record<string, unknown>).admitted === true,
        mutationCheck: routeMutationCheck
      }),
      violations
    );
  } else {
    const mutationChanged = mutationCheck.changed === true;
    const expectedRoute = mutationChanged || !derivedValidation.valid
      ? "BLOCKED"
      : (judgment as Record<string, unknown>).status;
    const expectedReason = mutationChanged
      ? "critic-time-source-mutation"
      : derivedValidation.valid
        ? "valid-judgment"
        : "invalid-judgment";
    if (receipt.route !== expectedRoute) {
      violations.push(violation("verify.route", `receipt records route ${JSON.stringify(receipt.route)}, re-derivation yields ${JSON.stringify(expectedRoute)}`));
    }
    if (receipt.routeReason !== expectedReason) {
      violations.push(violation("verify.routeReason", `receipt records routeReason ${JSON.stringify(receipt.routeReason)}, re-derivation yields ${JSON.stringify(expectedReason)}`));
    }
  }

  return { verified: violations.length === 0, violations };
}
