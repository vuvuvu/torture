import { isGitSha, isPlainObject, violation } from "./helpers.ts";
import { snapshotViolations } from "./snapshot.ts";
import { INTENT_SOURCES, type DeclaredCheck, type ReviewIntent, type SupportingFileSelector, type Violation } from "./types.ts";

// Required intent text and check commands must contain a non-whitespace
// character, so a blank command cannot run as a passing check (exit 0).
// Whitespace is ECMAScript `\s`, the same set the schema's `"pattern": "\\S"`
// tests, so schema and validator agree. Values are tested, never trimmed:
// an admitted string reaches the packet byte for byte. This is input
// hygiene only; an admitted mission can still be vague and an admitted
// command can still prove nothing (`true` exits 0). Admission alone applies
// it: packet validation, and so verify, keep the older non-empty rule, which
// keeps receipts written before this rule verifying.
// Reference: conformance case R10 (tests/protocol-conformance.ts); frozen
// receipt fixtures/receipt-compat/v1.4/blank-intent-content; parity cases in
// fixtures/intent/intent-parity-cases.json.
function hasContent(value: unknown): value is string {
  return typeof value === "string" && /\S/.test(value);
}

// Shape validation of declared review intent. It keeps the intended caller
// obligation (mission, acceptanceCriteria, callerRequest) separate from the
// worker's untrusted workerClaims, which cannot narrow that obligation.
// intentSource declares provenance (verbatim, harness, or worker reformulation);
// this validator checks shape, not authorship or delegated task authority.
// The intent-provenance decision D1 remains open.
// schemas/intent.schema.json must accept and refuse exactly what this
// function does; change both together. Unknown keys are deliberately
// ignored by both. Mission, criteria, worker claims, callerRequest, check
// commands and every knownRisks or omittedEvidence entry must contain a
// non-whitespace character (see hasContent).
// Reference: docs/trust-model.md, "Intent boundary"; docs/calling-torture.md,
// "Intent"; check plan "intent schema mirrors validateIntent on every probe
// case" (fixtures/intent/intent-parity-cases.json).
export function validateIntent(intent: unknown): Violation[] {
  const violations: Violation[] = [];
  if (!isPlainObject(intent)) {
    violations.push(violation("intent.schema.type", "intent must be a JSON object"));
    return violations;
  }
  const snapshot = intent.intentVersion === "3";
  if (snapshot) violations.push(...snapshotViolations(intent, false));
  else if ("snapshot" in intent) violations.push(violation("intent.schema.snapshot", "Snapshot requires intent version 3"));
  else if (intent.intentVersion === "1") {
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
    if (snapshot && key === "base") continue;
    if (!isGitSha(intent[key])) {
      violations.push(violation(`intent.schema.${key}`, "must be a 40+ character lowercase hex git object id"));
    }
  }
  if (!hasContent(intent.mission)) {
    violations.push(violation("intent.schema.mission", "must be a standalone mission with non-whitespace content"));
  }
  const criteria = intent.acceptanceCriteria;
  if (!Array.isArray(criteria) || criteria.length === 0) {
    violations.push(violation("intent.schema.acceptanceCriteria", "must be a non-empty array of strings"));
  } else if (criteria.some((entry) => !hasContent(entry))) {
    violations.push(violation("intent.schema.acceptanceCriteria", "every criterion must be a string with non-whitespace content"));
  }
  if (!INTENT_SOURCES.includes(intent.intentSource as never)) {
    violations.push(violation("intent.schema.intentSource", `must be one of ${JSON.stringify(INTENT_SOURCES)}`));
  }
  if (intent.callerRequest !== undefined && !hasContent(intent.callerRequest)) {
    violations.push(violation("intent.schema.callerRequest", "must be a string with non-whitespace content when present"));
  }
  if (intent.intentSource === "verbatim-request" && !hasContent(intent.callerRequest)) {
    violations.push(violation("intent.schema.callerRequest", 'intentSource "verbatim-request" requires the verbatim callerRequest'));
  }
  const claims = intent.workerClaims;
  if (!Array.isArray(claims) || (!snapshot && claims.length === 0)) {
    violations.push(violation("intent.schema.workerClaims", "must be a non-empty array of the worker's explicit claims"));
  } else if (claims.some((entry) => !hasContent(entry))) {
    violations.push(violation("intent.schema.workerClaims", "every claim must be a string with non-whitespace content"));
  }
  const checks = intent.checks;
  if (!Array.isArray(checks) || checks.length === 0) {
    violations.push({
      rule: "intent.schema.checks",
      detail: "at least one declared check is required; declare the command that proves the change"
    });
  } else {
    (checks as unknown[]).forEach((check, index) => {
      if (!isPlainObject(check) || !hasContent(check.command)) {
        violations.push(violation("intent.schema.checks", `checks[${index}] must declare a command string with non-whitespace content`));
      }
    });
  }
  const supportingFiles = intent.supportingFiles ?? [];
  if (!Array.isArray(supportingFiles)) {
    violations.push(violation("intent.schema.supportingFiles", "must be an array"));
  } else {
    (supportingFiles as unknown[]).forEach((entry, index) => {
      if (!isPlainObject(entry) || typeof entry.path !== "string" || entry.path.length === 0) {
        violations.push(violation("intent.schema.supportingFiles", `supportingFiles[${index}] must declare a path`));
      } else if (["startLine", "endLine"].some((key) => key in entry && !(Number.isInteger(entry[key]) && (entry[key] as number) >= 1)) || ("startLine" in entry) !== ("endLine" in entry)) {
        violations.push(violation("intent.schema.supportingFiles", `supportingFiles[${index}] must give startLine and endLine together, as whole numbers from 1, or neither`));
      }
    });
  }
  for (const key of ["knownRisks", "omittedEvidence"] as const) {
    const value = intent[key] ?? [];
    // Disclosures are optional, but an entry that is present must say
    // something: packet validation refuses an empty entry, and that refusal
    // would otherwise arrive only after the declared checks had run.
    // Admission may be stricter than packet validation, never looser.
    // Reference: check plan "an admitted intent always yields a packet"
    // (INV-4); parity cases in fixtures/intent/intent-parity-cases.json.
    if (!Array.isArray(value)) {
      violations.push(violation(`intent.schema.${key}`, "must be an array of strings"));
    } else if (value.some((entry) => !hasContent(entry))) {
      violations.push(violation(`intent.schema.${key}`, "every entry must be a string with non-whitespace content"));
    }
  }
  return violations;
}

export function intentIsReviewIntent(intent: unknown): intent is ReviewIntent {
  return isPlainObject(intent) && (intent.intentVersion === "2" || intent.intentVersion === "3");
}

export function declaredChecksOf(intent: ReviewIntent): DeclaredCheck[] {
  return intent.checks;
}

export function supportingFilesOf(intent: ReviewIntent): SupportingFileSelector[] {
  return intent.supportingFiles ?? [];
}
