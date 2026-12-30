// Assemble one lifecycle handoff (protocol stage 7) from state the caller
// supplies: an optional preparation result, the caller's scope
// disposition, the run result, and the persisted packet and receipt. The
// caller remains the producer of the handoff; this checks and binds what it
// is given. It resolves no reviewer, invokes no critic, writes nothing, and
// grants no authority. The result is a command result, never a durable
// artifact.
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { locationViolations, readJsonFile } from "./adapters/fs-artifact-store.ts";
import { canonicalize } from "./core/canonical.ts";
import { claimView } from "./core/claim-view.ts";
import { viewConfiguration } from "./core/critic-configuration.ts";
import { isPlainObject, violation } from "./core/helpers.ts";
import { validatePacket } from "./core/packet-schema.ts";
import type { CriticConfigurationRecord, ReviewPacket, ReviewReceipt, Violation } from "./core/types.ts";
import { OWNERSHIP_MARKER } from "./prepare-subject.ts";
import { readKernelVersion } from "./run.ts";
import { verifyReceipt } from "./verify.ts";

export const HANDOFF_USAGE = `usage:
  torture handoff --scope <accepted|claims-narrowed|rejected|not-reached>
                  [--preparation <prepare-subject-result.json>]
                  [--run-result <run-result.json>]
                  [--packet <packet.json>] [--receipt <receipt.json>]

Assembles one lifecycle handoff from the state the caller supplies and
checks it: preparation continuity against the persisted packet, the
caller's declared scope disposition, the run result against the durable
artifacts, and the receipt through the verifier. It invokes no critic and
writes nothing; the output is a command result, not an artifact.

--scope is the caller's declaration and is never inferred. --preparation is
the JSON prepare-subject printed; omit it for an equivalent preparation
mechanism. --run-result is the JSON run printed. The packet and receipt
default to the run result's packetPath and receiptPath, and the packet to
packet.json beside the receipt.

Exit 0: lifecycle verified, or unverified (nothing contradicts it, but a
check could not be made). Exit 21: lifecycle incomplete. Exit 64: usage.
Exit 1: an unexpected internal failure. TORTURE grants no authority to
repair, replay, re-review, commit, merge, deploy or continue a workflow.`;

export const HANDOFF_SCOPES = ["accepted", "claims-narrowed", "rejected", "not-reached"] as const;
export type HandoffScope = typeof HANDOFF_SCOPES[number];

/** Caller-supplied JSON, as read: a value, or why it could not be read. */
export type SuppliedJson = { ok: true; value: unknown } | { ok: false; problem: string; detail?: string };

export interface HandoffInput {
  scope: HandoffScope;
  preparation?: SuppliedJson;
  runResult?: SuppliedJson;
  packetPath?: string;
  receiptPath?: string;
}

export interface HandoffDependencies {
  kernelVersionReader?: () => string;
}

export interface HandoffOutcome {
  exitCode: 0 | 1 | 21;
  result: Record<string, unknown>;
}

export interface HandoffArgs {
  scope: HandoffScope;
  preparation?: string;
  runResult?: string;
  packet?: string;
  receipt?: string;
}

// A fresh, deeply frozen boundary for every result, so no caller can
// weaken it for itself or for a later handoff. The statement also says what
// verification does not establish about the critic's content, because a
// verified receipt otherwise lends its credibility to whatever finding it
// carries (rc.13 journey R1: a false example was repeated as fact).
// Reference: skills/torture/references/results-and-follow-up.md "Findings
// are the critic's claims"; tests/evidence-integrity.ts part D.
export function authorityBoundary(): Readonly<{ granted: readonly string[]; notGranted: readonly string[]; statement: string }> {
  return Object.freeze({
    granted: Object.freeze([] as string[]),
    notGranted: Object.freeze(["repair", "replay", "re-review", "commit-source-changes", "merge", "deploy", "continue-workflow"]),
    statement: "TORTURE grants no authority to repair, replay or re-review, commit source changes, merge, deploy, or continue the surrounding workflow. A verified lifecycle means the supplied lifecycle state and the persisted artifacts are consistent under TORTURE's rules; it is not semantic correctness. A verified receipt records what the critic claimed; it does not show that a finding, its examples or its suggested tests are correct."
  });
}

const OMISSION_SCOPE = "Omission continuity covers only omissions preparation reports; ignored files are not enumerated.";
const ROUTES = new Set(["APPROVED", "LOOP", "BLOCKED", "ESCALATE"]);
const INVOCATION_STATES = new Set(["not-invoked", "invoked", "indeterminate"]);
const INTERNAL_ERROR_DETAIL_LIMIT = 200;

/** Parse handoff arguments; null is a usage error. */
export function parseHandoffArgs(argv: string[]): HandoffArgs | null {
  const keys: Record<string, keyof HandoffArgs> = {
    "--scope": "scope", "--preparation": "preparation", "--run-result": "runResult", "--packet": "packet", "--receipt": "receipt"
  };
  const values: Partial<Record<keyof HandoffArgs, string>> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = keys[argv[index] as string];
    const value = argv[index + 1];
    if (key === undefined || value === undefined || value.length === 0 || value.startsWith("--") || key in values) return null;
    values[key] = value;
    index += 1;
  }
  if (!HANDOFF_SCOPES.includes(values.scope as HandoffScope)) return null;
  return { ...values, scope: values.scope as HandoffScope };
}

/** Read the files named by parsed arguments into a handoff input. */
export function handoffInputFromArgs(args: HandoffArgs): HandoffInput {
  const read = (file: string | undefined): SuppliedJson | undefined => file === undefined ? undefined : readJsonFile(file);
  return {
    scope: args.scope,
    preparation: read(args.preparation),
    runResult: read(args.runResult),
    packetPath: args.packet,
    receiptPath: args.receipt
  };
}

export function assembleHandoff(input: HandoffInput, dependencies: HandoffDependencies = {}): HandoffOutcome {
  try {
    return assemble(input, dependencies);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const detail = (message.split("\n")[0] ?? "").slice(0, INTERNAL_ERROR_DETAIL_LIMIT);
    return {
      exitCode: 1,
      result: {
        command: "handoff",
        lifecycle: { state: "incomplete", reasons: [] },
        exitCode: 1,
        problem: "internal-error",
        detail: detail.length > 0 ? detail : undefined,
        authority: authorityBoundary()
      }
    };
  }
}

// Real path where the path exists, else the resolved path, so a removed
// subject is still compared by what it was called.
function comparablePath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function suppliedProblem(supplied: { problem: string; detail?: string }): string {
  return `${supplied.problem}${supplied.detail ? ` (${supplied.detail})` : ""}`;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function canonicalEqual(left: unknown, right: unknown): boolean {
  return canonicalize(left) === canonicalize(right);
}

// The run result as `run` prints it. Only the fields the handoff relies on
// are required.
function wellFormedRunResult(value: unknown, violations: Violation[]): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    violations.push(violation("handoff.runResult.malformed", "the run result must be a JSON object"));
    return false;
  }
  const problems: string[] = [];
  if (typeof value.prepared !== "boolean") problems.push("prepared");
  if (typeof value.prepareOnly !== "boolean") problems.push("prepareOnly");
  if (value.route !== null && !ROUTES.has(value.route as string)) problems.push("route");
  if (!INVOCATION_STATES.has(value.reviewerInvocation as string)) problems.push("reviewerInvocation");
  if (!Number.isInteger(value.exitCode)) problems.push("exitCode");
  for (const key of ["packetPath", "receiptPath", "packetSha256", "routeReason", "problem"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "string") problems.push(key);
  }
  if (value.receipt !== undefined && !isPlainObject(value.receipt)) problems.push("receipt");
  const persistence = value.receiptPersistence;
  if (persistence !== undefined && !(isPlainObject(persistence) && (persistence.state === "persisted" || persistence.state === "unpersisted"))) {
    problems.push("receiptPersistence");
  }
  if ((value.receipt === undefined) !== (persistence === undefined)) problems.push("receipt and receiptPersistence");
  if (problems.length > 0) {
    violations.push(violation("handoff.runResult.malformed", `the run result has missing or invalid ${problems.join(", ")}`));
    return false;
  }
  return true;
}

interface PreparedRecord {
  value: Record<string, unknown>;
  repo: string;
  temp: string;
  base?: string;
  candidate: string;
  candidateTree: string;
  omittedEvidence: string[];
  ownership: { marker: string; token: string; root: string };
}

function preparedRecord(value: Record<string, unknown>): PreparedRecord | null {
  const ownership = value.ownership;
  if (
    typeof value.repo !== "string" || typeof value.temp !== "string" || (value.mode === "snapshot" ? "base" in value : typeof value.base !== "string") ||
    typeof value.candidate !== "string" || typeof value.candidateTree !== "string" ||
    typeof value.preparationId !== "string" || !isStringArray(value.omittedEvidence) || !isPlainObject(ownership) ||
    typeof ownership.marker !== "string" || typeof ownership.token !== "string" || typeof ownership.root !== "string"
  ) {
    return null;
  }
  return {
    value,
    repo: value.repo,
    temp: value.temp,
    base: value.base as string | undefined,
    candidate: value.candidate,
    candidateTree: value.candidateTree,
    omittedEvidence: value.omittedEvidence,
    ownership: { marker: ownership.marker, token: ownership.token, root: ownership.root }
  };
}

// While the prepared subject exists, the supplied result must match the
// subject's own record: the ownership marker and preparation.json.
function checkSubjectRecord(record: PreparedRecord, violations: Violation[]): "matched" | "absent" | "mismatch" {
  if (!existsSync(record.temp)) {
    return "absent";
  }
  const before = violations.length;
  if (record.ownership.root !== record.temp || record.ownership.marker !== path.join(record.temp, OWNERSHIP_MARKER)) {
    violations.push(violation("handoff.preparation.ownership", "the ownership record does not name the prepared subject root and its marker"));
  }
  const marker = readJsonFile(path.join(record.temp, OWNERSHIP_MARKER));
  if (!marker.ok || !isPlainObject(marker.value)) {
    violations.push(violation("handoff.preparation.marker", `the ownership marker cannot be read: ${marker.ok ? "not a JSON object" : suppliedProblem(marker)}`));
  } else {
    const expected: Record<string, unknown> = {
      kind: "torture-prepared-subject",
      preparationId: record.value.preparationId,
      token: record.ownership.token,
      root: record.temp,
      source: record.value.source,
      kernelVersion: record.value.kernelVersion
    };
    for (const [key, value] of Object.entries(expected)) {
      if (marker.value[key] !== value) {
        violations.push(violation(`handoff.preparation.marker.${key}`, `the ownership marker records ${JSON.stringify(marker.value[key])}, the preparation result ${JSON.stringify(value)}`));
      }
    }
  }
  const recorded = readJsonFile(path.join(record.temp, "preparation.json"));
  if (!recorded.ok) {
    violations.push(violation("handoff.preparation.record", `preparation.json cannot be read: ${suppliedProblem(recorded)}`));
  } else if (!canonicalEqual(recorded.value, record.value)) {
    violations.push(violation("handoff.preparation.record", "the supplied preparation result differs from the subject's preparation.json"));
  }
  return violations.length === before ? "matched" : "mismatch";
}

function assemble(input: HandoffInput, dependencies: HandoffDependencies): HandoffOutcome {
  let kernelVersion: string | null;
  try {
    kernelVersion = (dependencies.kernelVersionReader ?? readKernelVersion)();
  } catch {
    kernelVersion = null;
  }

  // The run result: ephemeral lifecycle facts only.
  const runViolations: Violation[] = [];
  let run: Record<string, unknown> | null = null;
  if (input.runResult !== undefined) {
    if (!input.runResult.ok) {
      runViolations.push(violation("handoff.runResult.unreadable", suppliedProblem(input.runResult)));
    } else if (wellFormedRunResult(input.runResult.value, runViolations)) {
      run = input.runResult.value;
    }
  }

  // The durable artifacts, always read from disk.
  const receiptPath = input.receiptPath ?? stringOrNull(run?.receiptPath) ?? undefined;
  const packetPath = input.packetPath ?? stringOrNull(run?.packetPath) ??
    (receiptPath === undefined ? undefined : path.join(path.dirname(path.resolve(receiptPath)), "packet.json"));
  const packetRead = packetPath === undefined ? undefined : readJsonFile(packetPath);
  const receiptRead = receiptPath === undefined ? undefined : readJsonFile(receiptPath);
  const packet = packetRead?.ok && isPlainObject(packetRead.value) ? packetRead.value : null;
  const receipt = receiptRead?.ok && isPlainObject(receiptRead.value) ? receiptRead.value : null;

  const packetViolations: Violation[] = [];
  if (packetRead !== undefined) {
    if (!packetRead.ok) packetViolations.push(violation("handoff.packet.unreadable", `${packetPath}: ${suppliedProblem(packetRead)}`));
    else packetViolations.push(...validatePacket(packetRead.value));
  }

  // Verification state, from the durable artifacts alone.
  let verificationState: "none" | "packet-only" | "receipt-unverified" | "verification-failed" | "verified";
  const verificationViolations: Violation[] = [];
  if (receiptRead !== undefined) {
    if (receipt === null) {
      verificationViolations.push(violation("handoff.receipt.unreadable", `${receiptPath}: ${receiptRead.ok ? "not a JSON object" : suppliedProblem(receiptRead)}`));
    }
    if (packetRead === undefined || !packetRead.ok) {
      verificationViolations.push(violation("handoff.packet.unreadable", `${packetPath}: ${packetRead === undefined ? "no packet" : suppliedProblem(packetRead as { problem: string; detail?: string })}`));
    }
    if (verificationViolations.length > 0) {
      verificationState = "receipt-unverified";
    } else {
      verificationViolations.push(
        ...verifyReceipt({ receipt, packet: (packetRead as { value: unknown }).value }).violations,
        ...locationViolations({ receiptPath: receiptPath as string, packetPath: packetPath as string }, receipt, packet)
      );
      verificationState = verificationViolations.length === 0 ? "verified" : "verification-failed";
    }
  } else {
    // packet-only needs a packet that was read and validates on its own; a
    // named packet that cannot be read or does not validate is none, with
    // the failure in packetViolations.
    verificationState = packet !== null && packetViolations.length === 0 ? "packet-only" : "none";
  }

  // Receipt persistence is a fact of the run, not of the present.
  const runPersistence = isPlainObject(run?.receiptPersistence) ? run.receiptPersistence : null;
  const atRun = run === null ? null : runPersistence === null ? "no-receipt" : runPersistence.state as "persisted" | "unpersisted";
  // Persisted later only when the receipt now persisted is the receipt
  // value the run returned unpersisted.
  const persistedLater = atRun === "unpersisted" && receipt !== null && canonicalEqual(run?.receipt, receipt);

  // Run-result continuity: the run result must agree with what the durable
  // artifacts establish. It never overrides them.
  if (run !== null) {
    if (packetPath !== undefined) {
      if (typeof run.packetPath !== "string") {
        runViolations.push(violation("handoff.runResult.packetPath", `the run result records no packet, but packet ${packetPath} is supplied`));
      } else if (comparablePath(run.packetPath) !== comparablePath(packetPath)) {
        runViolations.push(violation("handoff.runResult.packetPath", `the run result records packet ${run.packetPath}, the handoff uses ${packetPath}`));
      }
    }
    if (packet !== null && typeof run.packetSha256 === "string" && run.packetSha256 !== packet.packetSha256) {
      runViolations.push(violation("handoff.runResult.packetSha256", `the run result records packetSha256 ${run.packetSha256}, the packet declares ${JSON.stringify(packet.packetSha256)}`));
    }
    if (receiptPath !== undefined) {
      if (run.prepareOnly === true) {
        runViolations.push(violation("handoff.runResult.prepareOnly", "a prepare-only run produced no receipt, but a receipt is supplied"));
      }
      if (atRun === "no-receipt") {
        runViolations.push(violation("handoff.runResult.receipt", `the run result records no receipt, but receipt ${receiptPath} is supplied`));
      }
      if (atRun === "persisted" && (typeof run.receiptPath !== "string" || comparablePath(run.receiptPath) !== comparablePath(receiptPath))) {
        runViolations.push(violation("handoff.runResult.receiptPath", `the run result records receipt ${String(run.receiptPath)}, the handoff uses ${receiptPath}`));
      }
      if (receipt !== null && atRun !== "no-receipt" && !canonicalEqual(run.receipt, receipt)) {
        runViolations.push(violation("handoff.runResult.receipt", atRun === "unpersisted"
          ? "the supplied receipt is not the receipt value the run returned unpersisted"
          : "the run result's receipt value differs from the persisted receipt"));
      }
      if (receipt !== null && (run.route !== receipt.route || run.routeReason !== receipt.routeReason)) {
        runViolations.push(violation("handoff.runResult.route", `the run result records ${JSON.stringify(run.route)}/${JSON.stringify(run.routeReason)}, the receipt ${JSON.stringify(receipt.route)}/${JSON.stringify(receipt.routeReason)}`));
      }
    }
  }
  const runContinuity = input.runResult === undefined ? "unavailable" : runViolations.length > 0 ? "failed" : "consistent";
  // Run-result state is used only when the run result is consistent with
  // the artifacts; an inconsistent one contributes no invocation state,
  // route, occurrence or blocker.
  const trustedRun = runContinuity === "consistent" ? run : null;
  const invocation = trustedRun === null ? "unavailable" : trustedRun.reviewerInvocation;

  // The route: the persisted receipt's when there is one, verbatim, else
  // a consistent run result's. Verification never rewrites it. A
  // prepare-only run contributes no route: it is not a review, and its stop
  // reaches the handoff only as the blocker below. run already reports such
  // a stop with route null; this keeps a run result that says prepareOnly
  // but carries a route from handing one off.
  // Reference: docs/integration-protocol.md "Prepare-only"; pinned by
  // tests/protocol-conformance.ts H20 and L7.
  let route: unknown = null;
  let routeReason: unknown = null;
  let routeSource: "receipt" | "run-result" | null = null;
  if (receipt !== null) {
    route = receipt.route;
    routeReason = receipt.routeReason;
    routeSource = "receipt";
  } else if (trustedRun !== null && trustedRun.prepareOnly !== true && trustedRun.route !== null) {
    route = trustedRun.route;
    routeReason = trustedRun.routeReason ?? null;
    routeSource = "run-result";
  }
  // A live run produced a review route. It does not say a critic was
  // invoked; invocation does.
  const occurred = receipt !== null ? true : trustedRun !== null ? trustedRun.prepareOnly !== true && trustedRun.route !== null : null;
  // The current blocker. A receipt-persistence failure is the run's
  // history, reported under receiptPersistence whether or not it was later
  // recovered, never as the review blocker.
  const blocker = trustedRun !== null && atRun !== "unpersisted" && typeof trustedRun.problem === "string"
    ? { problem: trustedRun.problem, detail: trustedRun.detail }
    : null;
  const judgment = receipt !== null && isPlainObject(receipt.judgment) ? receipt.judgment : null;
  const runReceipt = isPlainObject(run?.receipt) ? run.receipt : null;

  // Preparation continuity against the persisted, hash-bound packet.
  const preparationViolations: Violation[] = [];
  let preparationStatus: "prepared" | "not-prepared" | "failed" | "unreadable" | null = null;
  let record: PreparedRecord | null = null;
  let preparationValue: Record<string, unknown> | null = null;
  let subjectRecord: "matched" | "absent" | "mismatch" | null = null;
  if (input.preparation !== undefined) {
    if (!input.preparation.ok || !isPlainObject(input.preparation.value)) {
      preparationStatus = "unreadable";
      preparationViolations.push(violation("handoff.preparation.unreadable", input.preparation.ok ? "the preparation result must be a JSON object" : suppliedProblem(input.preparation)));
    } else {
      preparationValue = input.preparation.value;
      if (preparationValue.prepared === true) {
        record = preparedRecord(preparationValue);
        if (record === null) {
          preparationStatus = "unreadable";
          preparationViolations.push(violation("handoff.preparation.malformed", "a prepared result must carry repo, temp, base, candidate, candidateTree, preparationId, omittedEvidence and ownership"));
        } else {
          preparationStatus = "prepared";
        }
      } else {
        preparationStatus = preparationValue.problem === "no-reviewable-superproject-change" ? "not-prepared" : "failed";
      }
    }
  }
  if (record !== null) {
    subjectRecord = checkSubjectRecord(record, preparationViolations);
    if (packet !== null) {
      for (const key of ["base", "candidate", "candidateTree"] as const) {
        if (record[key] !== packet[key]) {
          preparationViolations.push(violation(`handoff.preparation.${key}`, `preparation records ${JSON.stringify(record[key])}, the packet ${JSON.stringify(packet[key])}`));
        }
      }
      if (typeof packet.repo !== "string" || comparablePath(record.repo) !== comparablePath(packet.repo)) {
        preparationViolations.push(violation("handoff.preparation.repo", `preparation records ${JSON.stringify(record.repo)}, the packet ${JSON.stringify(packet.repo)}`));
      }
      const carried = new Set(isStringArray(packet.omittedEvidence) ? packet.omittedEvidence : []);
      const missing = record.omittedEvidence.filter((entry) => !carried.has(entry));
      if (missing.length > 0) {
        preparationViolations.push(violation("handoff.preparation.omittedEvidence", `omissions reported by preparation are missing from the packet: ${missing.join("; ")}`));
      }
    }
  } else if (preparationStatus !== null && packet !== null) {
    preparationViolations.push(violation("handoff.preparation.subject", "the preparation did not prepare a subject, but a reviewed packet is supplied"));
  }
  let continuity: "verified" | "not-checked" | "failed";
  let notCheckedReason: "no-preparation-result" | "no-reviewed-subject" | undefined;
  if (input.preparation === undefined) {
    continuity = "not-checked";
    notCheckedReason = "no-preparation-result";
  } else if (record === null) {
    // Nothing was prepared: a reviewed packet cannot be this preparation's.
    continuity = packet === null ? "not-checked" : "failed";
    if (packet === null) notCheckedReason = "no-reviewed-subject";
  } else if (preparationViolations.length > 0) {
    continuity = "failed";
  } else if (packet === null) {
    continuity = "not-checked";
    notCheckedReason = "no-reviewed-subject";
  } else {
    continuity = "verified";
  }

  // Lifecycle summary: every shortfall is named.
  const reasons: string[] = [];
  if (preparationStatus === "failed" || preparationStatus === "unreadable") reasons.push("preparation-failed");
  if (continuity === "failed") reasons.push("preparation-continuity-failed");
  if (continuity === "not-checked") reasons.push("preparation-continuity-not-checked");
  if (record !== null && subjectRecord === "absent") reasons.push("preparation-subject-record-unavailable");
  if (input.scope === "rejected") reasons.push("scope-rejected");
  if (input.scope === "not-reached") reasons.push("scope-not-reached");
  if (
    ((input.scope === "accepted" || input.scope === "claims-narrowed") && preparationStatus !== null && preparationStatus !== "prepared") ||
    (input.scope === "not-reached" && packetPath !== undefined)
  ) {
    reasons.push("scope-inconsistent");
  }
  if (occurred === false) reasons.push("no-review-occurred");
  if (verificationState !== "verified") {
    reasons.push(verificationState === "verification-failed" ? "verification-failed" : `verification-${verificationState}`);
  }
  if (runContinuity === "unavailable") reasons.push("run-result-unavailable");
  if (runContinuity === "failed") reasons.push("run-result-continuity-failed");
  // Unverified: nothing contradicts the lifecycle, but a check could not be
  // made: no TORTURE preparation result, or its subject record is gone.
  const weakOnly = reasons.every((reason) =>
    (reason === "preparation-continuity-not-checked" && notCheckedReason === "no-preparation-result") ||
    reason === "preparation-subject-record-unavailable");
  const lifecycleState = reasons.length === 0 ? "verified" : weakOnly ? "unverified" : "incomplete";
  const exitCode = lifecycleState === "incomplete" ? 21 : 0;

  const reviewer = isPlainObject(receipt?.reviewerBoundary) ? receipt.reviewerBoundary : null;
  const runtime = isPlainObject(reviewer?.runtime) ? reviewer.runtime : null;
  const isolation = isPlainObject(reviewer?.isolation) ? reviewer.isolation : null;
  const preparationKernelVersion = stringOrNull(preparationValue?.kernelVersion);
  const reviewKernelVersion = stringOrNull(receipt?.kernelVersion);

  const result: Record<string, unknown> = {
    command: "handoff",
    kernelVersion,
    lifecycle: { state: lifecycleState, reasons },
    exitCode,
    scope: { disposition: input.scope, declaredBy: "caller" },
    preparation: {
      supplied: input.preparation !== undefined,
      status: preparationStatus,
      continuity,
      notCheckedReason,
      subjectRecord,
      subjectRecordNote: subjectRecord === "absent"
        ? "the prepared subject no longer exists; the supplied preparation result could not be cross-checked against its own record"
        : undefined,
      preparationId: preparationValue?.preparationId,
      kernelVersion: preparationValue?.kernelVersion,
      source: preparationValue?.source,
      repo: preparationValue?.repo,
      base: preparationValue?.base,
      candidate: preparationValue?.candidate,
      candidateTree: preparationValue?.candidateTree,
      temporaryCommit: preparationValue?.temporaryCommit,
      omittedEvidence: preparationValue?.omittedEvidence,
      omissionScope: OMISSION_SCOPE,
      problem: preparationValue?.problem,
      detail: preparationValue?.detail,
      violations: preparationViolations
    },
    review: {
      occurred,
      route,
      routeReason,
      routeSource,
      subject: packet === null ? null : {
        repo: packet.repo,
        ...(packet.snapshot ? { snapshot: packet.snapshot } : { base: packet.base }),
        candidate: packet.candidate,
        candidateTree: packet.candidateTree,
        mission: packet.mission,
        acceptanceCriteria: packet.acceptanceCriteria,
        intentSource: packet.intentSource,
        workerClaims: packet.workerClaims,
        omittedEvidence: packet.omittedEvidence
      },
      findings: judgment === null ? null : judgment.findings ?? null,
      // What the critic recorded as not established, kept apart from its
      // findings. Read only from a verified receipt whose judgment was
      // admitted; null otherwise.
      ...(verificationState === "verified"
        ? claimView(receipt as unknown as ReviewReceipt, packet as unknown as ReviewPacket)
        : { unsupportedClaims: null, unmetObligations: null }),
      blocker,
      // The persisted receipt's recorded admission outcome, verbatim, so a
      // refused judgment's handoff names the rules that refused it. Like the
      // route it is the receipt's record whatever verification.state says.
      // verification re-derives its valid flag and ordered rule ids only when
      // the receipt records a judgment; without one it checks valid is false
      // and the route, not the rule ids; it never checks the detail wording.
      // Null without a persisted receipt: a run result's own
      // violations are not verified from one, so they are not promoted here.
      // Reference: docs/integration-protocol.md "Verification and handoff";
      // pinned by tests/protocol-conformance.ts H21-H26.
      judgmentValidation: receipt === null ? null : receipt.validation ?? null
    },
    receiptPersistence: {
      atRun,
      persistedLater,
      problem: atRun === "unpersisted" ? runPersistence?.problem : undefined,
      detail: atRun === "unpersisted" ? runPersistence?.detail : undefined
    },
    verification: {
      state: verificationState,
      packetPath: packetPath ?? null,
      packetSha256: packet === null ? null : packet.packetSha256 ?? null,
      packetViolations,
      receiptPath: receiptPath ?? null,
      receiptId: receipt === null ? null : receipt.receiptId ?? null,
      unpersistedReceipt: atRun === "unpersisted" ? {
        receiptId: runReceipt?.receiptId,
        route: runReceipt?.route,
        routeReason: runReceipt?.routeReason
      } : undefined,
      violations: verificationViolations
    },
    runResult: { supplied: input.runResult !== undefined, continuity: runContinuity, violations: runViolations },
    invocation: { state: invocation },
    provenance: {
      preparationKernelVersion,
      reviewKernelVersion,
      versionsDiffer: preparationKernelVersion !== null && reviewKernelVersion !== null && preparationKernelVersion !== reviewKernelVersion,
      reviewer: runtime === null ? null : { runtime: runtime.runtime, version: runtime.version, admitted: runtime.admitted },
      // Requested and reported model and effort; null before receipt 1.6,
      // which recorded neither.
      reviewerConfiguration: verificationState === "verified" && (receipt?.version === "1.6" || receipt?.version === "1.7") && isPlainObject(reviewer?.configuration)
        ? viewConfiguration(reviewer.configuration as unknown as CriticConfigurationRecord)
        : null,
      isolation: isolation === null ? null : {
        contractVersion: isolation.contractVersion,
        trustLevel: isolation.trustLevel,
        strongIsolationEquivalent: isolation.strongIsolationEquivalent
      },
      policyIdentity: receipt?.policyIdentity ?? null
    },
    remainingState: {
      preparedSubject: record === null ? null : { root: record.ownership.root, present: existsSync(record.ownership.root), ownership: record.ownership }
    },
    authority: authorityBoundary()
  };
  return { exitCode, result };
}
