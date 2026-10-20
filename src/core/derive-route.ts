import type { JudgmentStatus, Route, RuntimeExecution } from "./types.ts";

export const ROUTE_EXIT_CODES: Readonly<Record<JudgmentStatus, number>> = Object.freeze({
  APPROVED: 0,
  LOOP: 20,
  BLOCKED: 21,
  ESCALATE: 22
});

export interface RouteDerivation {
  route: Route;
  exitCode: number;
  routeReason: string;
}

export interface RouteDerivationInput {
  validation: { valid: boolean };
  judgment: { status: JudgmentStatus } | null;
  execution: RuntimeExecution | null;
  reviewerAdmitted: boolean;
  mutationCheck: { checked: boolean; changed: boolean };
  skipReason?: string;
}

function blocked(routeReason: string): RouteDerivation {
  return { route: "BLOCKED", exitCode: ROUTE_EXIT_CODES.BLOCKED, routeReason };
}

// The critic proposes a status; this function decides the route (I6). The
// order of the tests below is the route precedence: a source mutation, an
// unobservable workspace, a skipped critic, an unadmitted reviewer, a failed
// critic, or an invalid judgment each yield BLOCKED before the critic's own
// status is considered. verify.ts calls this same function on stored
// artifacts, so a change here also changes how receipts from earlier kernels
// verify.
// Reference: docs/routes.md, "Route precedence";
// docs/integration-protocol.md, "Protocol invariants" (I6, I8); check plan
// "verify re-derives a receipt from its artifacts" and "frozen receipts from
// earlier kernels still verify".
export function deriveRoute({ validation, judgment, execution, reviewerAdmitted, mutationCheck, skipReason }: RouteDerivationInput): RouteDerivation {
  if (mutationCheck.changed) {
    return blocked("critic-time-source-mutation");
  }
  if (execution !== null && !mutationCheck.checked) {
    return blocked("workspace-observation-unavailable");
  }
  if (execution === null) {
    return blocked(skipReason === undefined || skipReason.length === 0 ? "invalid-judgment" : skipReason);
  }
  if (!reviewerAdmitted) {
    return blocked("no-admitted-reviewer");
  }
  if (execution.status === "failed") {
    return blocked(`reviewer-${execution.failureReason}`);
  }
  if (!validation.valid || judgment === null) {
    return blocked("invalid-judgment");
  }
  return {
    route: judgment.status,
    exitCode: ROUTE_EXIT_CODES[judgment.status],
    routeReason: "valid-judgment"
  };
}
