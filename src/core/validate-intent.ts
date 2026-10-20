import { isGitSha, isPlainObject, violation } from "./helpers.ts";
import { INTENT_SOURCES, type DeclaredCheck, type ReviewIntent, type SupportingFileSelector, type Violation } from "./types.ts";

// Shape validation of declared review intent. It keeps the intended caller
// obligation (mission, acceptanceCriteria, callerRequest) separate from the
// worker's untrusted workerClaims, which cannot narrow that obligation.
// intentSource declares provenance (verbatim, harness, or worker reformulation);
// this validator checks shape, not authorship or delegated task authority.
// The intent-provenance decision D1 remains open.
// schemas/intent.schema.json must accept and refuse exactly what this
// function does; change both together. Unknown keys are deliberately
// ignored by both, and a required string is refused only when it is empty:
// a whitespace-only mission, criterion, claim or check command passes.
// Reference: docs/trust-model.md, "Intent boundary"; docs/calling-torture.md,
// "Intent"; check plan "intent schema mirrors validateIntent on every probe
// case" (fixtures/intent/intent-parity-cases.json).
export function validateIntent(intent: unknown): Violation[] {
  const violations: Violation[] = [];
  if (!isPlainObject(intent)) {
    violations.push(violation("intent.schema.type", "intent must be a JSON object"));
    return violations;
  }
  if (intent.intentVersion === "1") {
    violations.push(violation(
      "intent.schema.intentVersion",
      'intent version "1" merged caller intent and worker claims into one field; use version "2" with intentSource and workerClaims'
    ));
  } else if (intent.intentVersion !== "2") {
    violations.push(violation("intent.schema.intentVersion", 'expected "2"'));
  }
  if (typeof intent.repo !== "string" || (intent.repo as string).length === 0) {
    violations.push(violation("intent.schema.repo", "must be a non-empty path"));
  }
  for (const key of ["base", "candidate"] as const) {
    if (!isGitSha(intent[key])) {
      violations.push(violation(`intent.schema.${key}`, "must be a 40+ character lowercase hex git object id"));
    }
  }
  if (typeof intent.mission !== "string" || (intent.mission as string).length === 0) {
    violations.push(violation("intent.schema.mission", "must be a standalone non-empty mission"));
  }
  const criteria = intent.acceptanceCriteria;
  if (!Array.isArray(criteria) || criteria.length === 0) {
    violations.push(violation("intent.schema.acceptanceCriteria", "must be a non-empty array of strings"));
  } else if (criteria.some((entry) => typeof entry !== "string" || entry.length === 0)) {
    violations.push(violation("intent.schema.acceptanceCriteria", "every criterion must be a non-empty string"));
  }
  if (!INTENT_SOURCES.includes(intent.intentSource as never)) {
    violations.push(violation("intent.schema.intentSource", `must be one of ${JSON.stringify(INTENT_SOURCES)}`));
  }
  if (intent.callerRequest !== undefined && (typeof intent.callerRequest !== "string" || intent.callerRequest.length === 0)) {
    violations.push(violation("intent.schema.callerRequest", "must be a non-empty string when present"));
  }
  if (intent.intentSource === "verbatim-request" && (typeof intent.callerRequest !== "string" || intent.callerRequest.length === 0)) {
    violations.push(violation("intent.schema.callerRequest", 'intentSource "verbatim-request" requires the verbatim callerRequest'));
  }
  const claims = intent.workerClaims;
  if (!Array.isArray(claims) || claims.length === 0) {
    violations.push(violation("intent.schema.workerClaims", "must be a non-empty array of the worker's explicit claims"));
  } else if (claims.some((entry) => typeof entry !== "string" || entry.length === 0)) {
    violations.push(violation("intent.schema.workerClaims", "every claim must be a non-empty string"));
  }
  const checks = intent.checks;
  if (!Array.isArray(checks) || checks.length === 0) {
    violations.push({
      rule: "intent.schema.checks",
      detail: "at least one declared check is required; declare the command that proves the change"
    });
  } else {
    (checks as unknown[]).forEach((check, index) => {
      if (!isPlainObject(check) || typeof check.command !== "string" || check.command.length === 0) {
        violations.push(violation("intent.schema.checks", `check ${index} must declare a command string`));
      }
    });
  }
  const supportingFiles = intent.supportingFiles ?? [];
  if (!Array.isArray(supportingFiles)) {
    violations.push(violation("intent.schema.supportingFiles", "must be an array"));
  } else {
    (supportingFiles as unknown[]).forEach((entry, index) => {
      if (!isPlainObject(entry) || typeof entry.path !== "string" || entry.path.length === 0) {
        violations.push(violation("intent.schema.supportingFiles", `entry ${index} must declare a path`));
      }
    });
  }
  for (const key of ["knownRisks", "omittedEvidence"] as const) {
    const value = intent[key] ?? [];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
      violations.push(violation(`intent.schema.${key}`, "must be an array of strings"));
    }
  }
  return violations;
}

export function intentIsReviewIntent(intent: unknown): intent is ReviewIntent {
  return isPlainObject(intent) && intent.intentVersion === "2";
}

export function declaredChecksOf(intent: ReviewIntent): DeclaredCheck[] {
  return intent.checks;
}

export function supportingFilesOf(intent: ReviewIntent): SupportingFileSelector[] {
  return intent.supportingFiles ?? [];
}
