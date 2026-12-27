import type { CycleOutcome } from "./run.ts";

// Stable structured boundary for CLI callers. Undefined properties are
// omitted by JSON.stringify, matching the command output.
export function buildRunCommandOutput(outcome: CycleOutcome): Record<string, unknown> {
  return {
    prepared: outcome.prepared,
    prepareOnly: outcome.prepareOnly,
    route: outcome.route,
    reviewerInvocation: outcome.reviewerInvocation,
    exitCode: outcome.exitCode,
    routeReason: outcome.routeReason,
    problem: outcome.problem,
    detail: outcome.detail,
    violations: outcome.violations,
    packetSha256: outcome.packetSha256,
    packetPath: outcome.packetPath,
    receiptPath: outcome.receiptPath,
    receipt: outcome.receipt,
    receiptPersistence: outcome.receiptPersistence,
    evidenceCapture: outcome.evidenceCapture
  };
}
