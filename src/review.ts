import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { resolveDefaultArtifactRoot, readJsonFile } from "./adapters/fs-artifact-store.ts";
import { EVIDENCE_DIFF_OPTIONS } from "./adapters/git-command.ts";
import { checkReviewerConfiguration } from "./adapters/reviewer/resolve.ts";
import { buildRunCommandOutput } from "./cli-output.ts";
import { cleanupSubject } from "./cleanup-subject.ts";
import { canonicalize, sha256Hex } from "./core/canonical.ts";
import { claimView } from "./core/claim-view.ts";
import { configurationViolations, suppliedConfiguration, viewConfiguration } from "./core/critic-configuration.ts";
import { ROUTE_EXIT_CODES } from "./core/derive-route.ts";
import { isPlainObject } from "./core/helpers.ts";
import type { CriticConfiguration, ReviewPacket, ReviewReceipt, SnapshotSubject, Violation } from "./core/types.ts";
import { validateIntent } from "./core/validate-intent.ts";
import { runDoctor } from "./doctor.ts";
import { assembleHandoff, authorityBoundary, type HandoffScope } from "./handoff.ts";
import { prepareSubject, runGit } from "./prepare-subject.ts";
import type { ReviewDependencies, ReviewOutcome, ReviewRequest, ReviewScope } from "./review-types.ts";
import {
  resolveRealPath, runCycle, runCycleWithPacketInspection,
  type CycleOptions, type CycleOutcome, type PacketInspectionChallenge, type PacketInspectionVerdict
} from "./run.ts";
import { verifyReceipt } from "./verify.ts";

const SEMANTIC_FIELDS = ["mission", "acceptanceCriteria", "intentSource", "callerRequest", "workerClaims", "checks", "supportingFiles", "knownRisks", "omittedEvidence", "snapshot"] as const;
const IGNORED_FILES = "Ignored files are not enumerated or included. Reported omissions do not establish that excluded evidence is immaterial; the caller owns that decision.";

function semantics(input: unknown): Record<string, unknown> {
  return isPlainObject(input) ? Object.fromEntries(SEMANTIC_FIELDS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]])) : {};
}

/**
 * An independent copy of the caller's review input, taken once on entry.
 * Validation, the scope token and the bound intent all read this copy, so a
 * caller that changes its own object while review() is suspended (a doctor
 * step, the scope callback) cannot have one input accepted and another
 * reviewed. The copy is a JSON round trip because the input is JSON data: it
 * is what the canonical hash and the persisted records would serialize.
 * Only a value that cannot be serialized is refused; other non-JSON values
 * are normalized by the round trip.
 * Reference: docs/high-level-review.md "Scope acceptance"; pinned by
 * tests/review.ts INV-1 "caller mutation".
 */
function snapshotInput(input: unknown): unknown {
  let text: string | undefined;
  try { text = JSON.stringify(input); }
  catch (error) { throw new ReviewStop(23, "missing-or-invalid-input", `The review input is not JSON data: ${error instanceof Error ? error.message : String(error)}`); }
  return text === undefined ? undefined : JSON.parse(text);
}

// Bound by the tool from the prepared subject. A value the caller supplies
// for one of these never overrides it (docs/high-level-review.md).
const TOOL_BOUND_FIELDS = ["intentVersion", "repo", "base", "candidate"];

/**
 * Validate caller semantics without inventing obligations or persisting a fake subject.
 * A key that is neither a review input field nor tool-bound is refused, not
 * dropped: a misspelled `knownRisk` would otherwise leave the review without a
 * disclosure the caller believes they made. The kernel's intent validator keeps
 * ignoring unknown keys; this refusal applies to `torture review` input only.
 * Reference: docs/high-level-review.md "Semantic input"; pinned by tests/review.ts
 * "unknown input keys are refused".
 */
export function reviewInputViolations(input: unknown): Violation[] {
  if (input === undefined) input = {};
  if (!isPlainObject(input)) return validateIntent(input);
  const known: readonly string[] = [...SEMANTIC_FIELDS, ...TOOL_BOUND_FIELDS];
  const unknown = Object.keys(input).filter((key) => !known.includes(key)).map((key) => ({
    rule: `intent.schema.${key.slice(0, 80)}`,
    detail: `is not a review input field, so it would not reach the review. Remove it, or use one of: ${SEMANTIC_FIELDS.join(", ")}.`
  }));
  if ("snapshot" in input) {
    if (TOOL_BOUND_FIELDS.some(key => key in input)) unknown.push({ rule: "intent.schema.snapshot", detail: "Snapshot cannot override tool-bound fields" });
    return [...validateIntent({ ...semantics(input), intentVersion: "3", repo: "prevalidation-only", candidate: object(input.snapshot).commit }), ...unknown];
  }
  return [...validateIntent({ ...semantics(input), intentVersion: "2", repo: "prevalidation-only", base: "0".repeat(40), candidate: "0".repeat(40) }), ...unknown];
}

class ReviewStop extends Error {
  readonly code: number;
  readonly problem: string;
  readonly nextAction?: string;
  constructor(code: number, problem: string, detail: string, nextAction?: string) {
    super(detail);
    this.code = code;
    this.problem = problem;
    this.nextAction = nextAction;
  }
}

// ------------------------------------------------------ packet inspection
// Opt-in only (deps.inspectPacket). See docs/high-level-review.md "Packet
// inspection". Without the callback none of this runs.
const INSPECTION_TIMEOUT_DEFAULT_MS = 600_000;
const INSPECTION_TIMEOUT_MAX_MS = 2_147_483_647;
// Stops the caller can resolve by correcting its own preparation.
const INSPECTION_NEEDS_INPUT = new Set(["packet-inspection-declined", "packet-inspection-mismatch", "packet-inspection-timeout"]);
const INSPECTION_STOPS = new Set([...INSPECTION_NEEDS_INPUT, "packet-inspection-failed", "packet-changed-during-inspection"]);
const INSPECTION_NEXT_ACTION = "No critic was invoked. Read the retained packet at packetInspection.packetPath. Correct the review input or selection that produced it, then invoke review again from the start: that prepares a new subject and packet and needs acceptance of the scope it shows. The retained packet is a record, not a resumable state; nothing continues it.";

/**
 * The next step after a run that returned without a verified review. It is
 * built from two established facts: the invocation state the run reported,
 * and the packet the handoff read back and validated on its own. Only
 * `not-invoked` says how to review again; `invoked` and anything unknown
 * never do. A kept packet is named as a record, never as a review.
 * Reference: docs/high-level-review.md "When the run stops"; pinned by
 * tests/run-stage-stops.ts and tests/review.ts INV-2.
 */
function unverifiedRunNextAction(run: CycleOutcome, verification: Record<string, unknown>): string {
  const packetConfirmed = verification.state === "packet-only" && typeof run.packetPath === "string" && verification.packetPath === run.packetPath &&
    run.packetSha256 !== undefined && verification.packetSha256 === run.packetSha256;
  const kept = run.evidenceCapture;
  const captured = kept === undefined ? "" : ` What the checks${run.reviewerInvocation === "not-invoked" ? "" : " and the reviewer"} returned is kept in ${kept.directory} (evidenceCapture)${kept.state === "persisted" ? "" : ", but not completely: read evidenceCapture.entries for what is cut, missing or only in temporary storage"}. Read it there rather than run anything again to see it; it is not a packet or a review.`;
  const packet = packetConfirmed
    ? ` The packet this attempt captured is kept at ${run.packetPath} (stages.run.packetPath), with its check results in checkEvidence. It is a record for diagnosis, not a review, and nothing resumes it.`
    : run.packetSha256 === undefined && run.packetPath === undefined
      ? kept === undefined ? " No packet was kept, so no check result from this attempt is available." : " No packet was kept."
      : " No kept packet could be confirmed; inspect stages.run and stages.handoff before relying on any file this attempt left.";
  if (run.reviewerInvocation === "not-invoked") {
    return `No critic was invoked.${packet}${captured} Resolve the reported problem, then invoke review again: the scope token still holds if everything it covers is unchanged (source, selection, input, critic model and effort, packet inspection), otherwise inspect and accept the new scope. A new attempt captures its evidence and runs its checks again.`;
  }
  const critic = run.reviewerInvocation === "invoked"
    ? "The reviewer adapter returned a result, but no verified review resulted. That does not show that a critic process started; check any reviewer execution status recorded in stages.run."
    : "It is not known whether the critic ran, and no verified review resulted.";
  const receipt = run.receiptPersistence?.state === "unpersisted" ? " The receipt was not stored; stages.run.receipt holds its value, unverified." : "";
  return `${critic} Do not call a critic again without new authority from the surrounding task, and do not report a route or finding from stages as the review outcome.${receipt}${packet}${captured} Inspect stages.run and stages.handoff.`;
}

function firstLine(error: unknown): string {
  return ((error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "").slice(0, 200);
}

/**
 * One bounded answer for one attempt. The challenge is fresh here, so only
 * a caller that saw this attempt's request can echo it. The record is the
 * caller-visible state; the verdict is what the kernel acts on.
 */
async function inspectPacketOnce(
  callback: NonNullable<ReviewDependencies["inspectPacket"]>,
  shown: PacketInspectionChallenge,
  timeoutMs: number,
  signal: AbortSignal,
  record: Record<string, unknown>
): Promise<PacketInspectionVerdict> {
  const challenge = randomUUID();
  Object.assign(record, { state: "pending", packetPath: shown.packetPath, packetSha256: shown.packetSha256, challenge, timeoutMs });
  const refuse = (state: string, problem: string, detail: string): PacketInspectionVerdict => {
    record.state = state;
    record.detail = detail;
    return { accepted: false, problem, detail };
  };
  if (signal.aborted) return refuse("aborted", "aborted", "Review cancelled before packet inspection; the critic was not invoked.");
  // Monotonic deadline: a timer cannot preempt a callback that blocks the
  // event loop, so elapsed time is checked again before any acceptance.
  const started = performance.now();
  const expired = () => performance.now() - started >= timeoutMs;
  const timedOut = () => refuse("timed-out", "packet-inspection-timeout", `No packet inspection answer within ${timeoutMs} ms; the critic was not invoked.`);
  type Settled = { kind: "answer"; value: unknown } | { kind: "failed"; error: unknown } | { kind: "timeout" } | { kind: "aborted" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: () => void = () => {};
  let settled: Settled;
  try {
    settled = await new Promise<Settled>((resolve) => {
      timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
      onAbort = () => resolve({ kind: "aborted" });
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => callback({ packetPath: shown.packetPath, packetSha256: shown.packetSha256, challenge, timeoutMs }))
        .then((value) => resolve({ kind: "answer", value }), (error: unknown) => resolve({ kind: "failed", error }));
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
  // An abort that lands with an answer still wins: no critic after cancellation.
  if (settled.kind === "aborted" || signal.aborted) return refuse("aborted", "aborted", "Review cancelled during packet inspection; the critic was not invoked.");
  if (settled.kind === "timeout" || expired()) return timedOut();
  if (settled.kind === "failed") return refuse("failed", "packet-inspection-failed", `Packet inspection failed: ${firstLine(settled.error)}`);
  const answer = settled.value;
  if (answer === null || answer === undefined || answer === false) {
    return refuse("declined", "packet-inspection-declined", "The caller declined the captured packet; the critic was not invoked.");
  }
  // Malformed answers (wrong type, throwing getters or proxies) never accept.
  let matches: boolean;
  try {
    matches = isPlainObject(answer) && answer.challenge === challenge && answer.packetSha256 === shown.packetSha256;
  } catch (error) {
    return refuse("failed", "packet-inspection-failed", `The packet inspection answer could not be read: ${firstLine(error)}`);
  }
  // Getters can block or cancel too: recheck both before accepting.
  if (signal.aborted) return refuse("aborted", "aborted", "Review cancelled during packet inspection; the critic was not invoked.");
  if (expired()) return timedOut();
  if (matches) {
    record.state = "accepted";
    return { accepted: true, packetSha256: shown.packetSha256 };
  }
  return refuse("mismatch", "packet-inspection-mismatch", "The answer did not echo this attempt's challenge and packetSha256 exactly; an answer for another attempt or packet is not acceptance. The critic was not invoked.");
}

// The readiness stop names doctor's problems, so a mistyped --reviewer
// reads as that and not only as an environment that is not ready. The
// problem code and exit code are unchanged; the full result stays in
// stages.doctor.result.
function readinessFailureDetail(result: Record<string, unknown>): string {
  const problems = Array.isArray(result.problems) ? result.problems : [];
  const named = problems
    .filter((entry): entry is { problem: unknown; detail?: unknown } => typeof entry === "object" && entry !== null && "problem" in entry)
    .map((entry) => (typeof entry.detail === "string" && entry.detail.length > 0 ? `${String(entry.problem)} (${entry.detail})` : String(entry.problem)));
  const listed = named.length > 0 ? `: ${named.join("; ")}` : "";
  return `The selected reviewer or environment is not ready${listed}. Inspect stages.doctor.result.`;
}

function within(target: string, directory: string): boolean {
  const relative = path.relative(resolveRealPath(directory), resolveRealPath(target));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function privateJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
}

function object(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

/** Wait for an explicitly supplied scope callback, with cancellation even if it never resolves. */
async function scopeAccepted(callback: NonNullable<ReviewDependencies["acceptScope"]>, scope: ReviewScope, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  let onAbort: () => void = () => {};
  const aborted = new Promise<boolean>((resolve) => {
    onAbort = () => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try { return await Promise.race([Promise.resolve().then(() => callback(scope)), aborted]); }
  finally { signal.removeEventListener("abort", onAbort); }
}

/** One bounded lifecycle. The existing kernel remains the only review engine. */
export async function review(request: ReviewRequest, deps: ReviewDependencies = {}): Promise<ReviewOutcome> {
  const stages: Record<string, unknown> = {};
  const artifacts: Record<string, string> = {};
  const persistenceErrors: { record: string; detail: string }[] = [];
  const result: Record<string, unknown> = {
    command: "review", status: "needs-input", exitCode: 23,
    route: null, routeReason: null, findings: null, unsupportedClaims: null, unmetObligations: null, reviewerConfiguration: null,
    lifecycle: { state: "incomplete", reasons: ["not-started"] },
    verification: { state: "none" }, invocation: { state: "not-invoked" },
    checks: [], evidenceCapture: null, scope: null, cleanup: { state: "not-prepared" }, needsInput: [], ignoredFiles: IGNORED_FILES,
    artifacts, authority: authorityBoundary(), stages,
    nextAction: "Supply the caller-owned review semantics and select the review scope.",
    persistence: { terminal: "unpersisted", errors: persistenceErrors },
    signalHandling: {
      cancelled: false,
      limits: "Synchronous kernel and subprocess work can delay signal handling. Cleanup waits for the active stage to return. SIGKILL and process crashes can leave an owned subject; retained preparation supports guarded manual cleanup."
    }
  };
  // Present only when the caller opted into packet inspection.
  const inspectCallback = deps.inspectPacket;
  const inspection: Record<string, unknown> = { state: "not-reached" };
  if (inspectCallback !== undefined) result.packetInspection = inspection;
  let exitCode = 23;
  let directory: string | undefined;
  let preparation: Record<string, unknown> | undefined;
  let run: CycleOutcome | undefined;
  let disposition: HandoffScope = "not-reached";
  let stage = "input";
  const controller = new AbortController();
  const abort = () => controller.abort();
  deps.signal?.addEventListener("abort", abort, { once: true });
  if (deps.signal?.aborted) controller.abort();
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  const signal = controller.signal;
  const stopped = () => {
    if (signal.aborted) throw new ReviewStop(24, "aborted", "Review cancelled. No further cycle will be started.");
  };
  const safePoint = async () => {
    // OS signals queued during synchronous subprocess work need an event-loop
    // turn while our listeners are still installed. No active stage is raced.
    await setImmediate();
    stopped();
  };
  const save = (name: string, value: unknown): void => {
    if (directory === undefined) return;
    const file = path.join(directory, `${name}.json`);
    try {
      (deps.writeJson ?? privateJson)(file, value);
      artifacts[name] = file;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      persistenceErrors.push({ record: name, detail });
      throw new ReviewStop(24, "record-write-failed", `Could not persist ${name}: ${detail}`);
    }
  };
  const fail = (error: unknown): void => {
    const expected = error instanceof ReviewStop;
    exitCode = expected ? error.code : 1;
    result.status = exitCode === 23 ? "needs-input" : exitCode === 1 ? "internal-error" : "operational-failure";
    result.problem = expected ? error.problem : "internal-error";
    result.detail = error instanceof Error ? error.message : String(error);
    result.failedStage = stage;
    result.nextAction = expected && error.nextAction !== undefined ? error.nextAction : exitCode === 23
      ? result.scope === null
        ? "Supply the missing caller semantics or an explicit reviewable selection, then invoke review again."
        : "Inspect the actual scope and omissions. If they satisfy the original obligation, repeat the same command with the same input, --accept-scope and the displayed token. Otherwise revise the selection or the input, disclose any revised claims honestly, and inspect the new scope."
      : "Inspect the retained stage records and resolve the reported problem. TORTURE grants no retry or continuation authority.";
  };

  try {
    // Before the first suspension, so no caller code runs between the call and the copy.
    const callerInput = snapshotInput(request.input);
    await safePoint();
    const needsInput = reviewInputViolations(callerInput).map((entry) => ({ field: entry.rule.replace(/^intent\.schema\./, ""), detail: entry.detail }));
    if (!request.reviewer?.trim()) needsInput.push({ field: "reviewer", detail: "Select the reviewer explicitly; there is no fallback." });
    const snapshot = object(callerInput).snapshot as SnapshotSubject | undefined;
    if (snapshot && (request.current || request.base !== undefined || request.candidate !== undefined)) throw new ReviewStop(64, "usage", "Snapshot excludes base, candidate and current options");
    if (snapshot && !inspectCallback) needsInput.push({ field: "inspectPacket", detail: "Snapshot requires exact packet inspection." });
    if (!snapshot && !request.current && !request.base?.trim()) needsInput.push({ field: "base", detail: "Supply a base for the committed candidate or explicitly select current mode." });
    if (request.current && request.candidate !== undefined) throw new ReviewStop(64, "usage", "current and candidate cannot both be selected");
    const inspectTimeoutMs = request.inspectPacketTimeoutMs ?? INSPECTION_TIMEOUT_DEFAULT_MS;
    if (!Number.isSafeInteger(inspectTimeoutMs) || inspectTimeoutMs <= 0 || inspectTimeoutMs > INSPECTION_TIMEOUT_MAX_MS) {
      throw new ReviewStop(64, "usage", `inspectPacketTimeoutMs must be a positive integer of at most ${INSPECTION_TIMEOUT_MAX_MS}`);
    }
    const requested: CriticConfiguration = { model: request.reviewerModel, effort: request.reviewerEffort };
    const configurationProblems = configurationViolations(requested);
    if (configurationProblems.length > 0) {
      throw new ReviewStop(64, "usage", configurationProblems.map((entry) => `${entry.rule.replace("runtime.configuration.", "reviewer ")} ${entry.detail}`).join("; "));
    }
    const reviewerConfiguration = suppliedConfiguration(requested);
    if (request.stagedJudgment && (request.reviewer !== "claude" || !Number.isSafeInteger(request.reviewerTimeoutMs) || request.reviewerTimeoutMs! <= 0 || request.reviewerTimeoutMs! > 2147483647 || !requested.model || !requested.effort || !Number.isFinite(request.reviewerMaxBudgetUsd) || request.reviewerMaxBudgetUsd! <= 0)) throw new ReviewStop(64, "staged-judgment-unsupported", "Two-process review requires Claude, explicit model/effort/timeout and a positive --reviewer-max-budget-usd.");
    if (!request.stagedJudgment && request.reviewerMaxBudgetUsd !== undefined) throw new ReviewStop(64, "staged-judgment-required", "Budget option requires --staged-judgment.");
    if (needsInput.length > 0) {
      result.needsInput = needsInput;
      throw new ReviewStop(23, "missing-or-invalid-input", "Supply valid caller semantics and command choices before preparing a subject.");
    }

    stage = "source";
    let source: string;
    try {
      source = resolveRealPath(runGit(path.resolve(request.source ?? process.cwd()), ["rev-parse", "--show-toplevel"], undefined, { scope: "source" }).toString().trim());
    } catch (error) {
      throw new ReviewStop(24, "source-unavailable", error instanceof Error ? error.message : String(error));
    }
    stage = "doctor";
    const doctor = (deps.doctor ?? runDoctor)({ reviewer: request.reviewer, expectVersion: request.expectVersion });
    stages.doctor = doctor;
    if (doctor.exitCode !== 0 || doctor.result.ready !== true) throw new ReviewStop(doctor.exitCode === 1 ? 1 : 24, "readiness-failed", readinessFailureDetail(doctor.result));
    // Asked here so an unsupported model or effort stops the scope call, not
    // the accepted one. The kernel asks again before the critic.
    if (reviewerConfiguration !== undefined) {
      const support = (deps.checkConfiguration ?? checkReviewerConfiguration)(request.reviewer!, reviewerConfiguration);
      if (!support.supported) {
        throw new ReviewStop(24, "reviewer-configuration-unsupported", support.detail, "Select a model and effort the reviewer supports, or omit them for its defaults, then invoke review again. Nothing was substituted and no critic was invoked.");
      }
    }
    await safePoint();

    stage = "artifacts";
    const root = request.outDir === undefined ? resolveDefaultArtifactRoot() : { ok: true as const, path: request.outDir };
    if (!root.ok) throw new ReviewStop(24, "invalid-artifact-root", root.detail);
    const parent = resolveRealPath(root.path);
    if (within(parent, source)) throw new ReviewStop(24, "artifacts-inside-source", "Lifecycle artifacts must be outside the entire source repository, including symlinked placement.");
    try {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      directory = mkdtempSync(path.join(parent, "review-"));
    } catch (error) {
      throw new ReviewStop(24, "artifact-directory-failed", error instanceof Error ? error.message : String(error));
    }
    artifacts.directory = directory;
    save("input", callerInput);
    save("doctor", doctor);

    stage = "preparation";
    const prepared = (deps.prepare ?? prepareSubject)(snapshot ? { source, snapshot: true, candidate: snapshot.commit } : { source, base: request.base ?? "HEAD", current: request.current === true, candidate: request.current ? undefined : request.candidate ?? "HEAD" });
    stages.preparation = prepared;
    if (prepared.result.prepared === true) preparation = prepared.result;
    // Keep the complete record before computing scope or binding any intent.
    if (preparation !== undefined && within(directory, String(preparation.temp))) throw new ReviewStop(24, "artifacts-inside-subject", "Lifecycle artifacts must be outside the entire prepared subject root.");
    save("preparation", prepared.result);
    if (prepared.exitCode !== 0 || preparation === undefined) {
      const noChange = prepared.exitCode === 0 || prepared.result.problem === "no-reviewable-change" || prepared.result.problem === "no-reviewable-superproject-change";
      if (noChange) result.needsInput = [{ field: "scope", detail: "There is no reviewable change in the selected scope. Select a committed candidate or supply reviewable work explicitly." }];
      throw new ReviewStop(noChange ? 23 : prepared.exitCode === 1 ? 1 : 24, String(prepared.result.problem ?? "preparation-failed"), String(prepared.result.detail ?? "No reviewable subject was prepared."));
    }
    await safePoint();

    stage = "scope";
    if (snapshot && (preparation.mode !== "snapshot" || preparation.candidate !== snapshot.commit || preparation.candidateTree !== snapshot.tree)) {
      throw new ReviewStop(23, "snapshot-revision-mismatch", "Prepared commit or tree differs from the snapshot");
    }
    const changedFiles = snapshot ? undefined : runGit(String(preparation.repo), ["diff", ...EVIDENCE_DIFF_OPTIONS, "--ignore-submodules=none", "--name-only", "-z", String(preparation.base), String(preparation.candidate)]).toString().split("\0").filter(Boolean).sort();
    const input = semantics(callerInput);
    const omittedEvidence = [...(input.omittedEvidence as string[] | undefined ?? []), ...(preparation.omittedEvidence as string[])];
    // The token covers the prepared scope and the caller's semantic input:
    // everything that reaches the intent below. A matching token establishes
    // only that both are what was shown when it was issued. Whether the caller
    // inspected and accepts them is the caller's declaration, made by
    // presenting the token or answering the callback; it is never inferred.
    // Reference: docs/high-level-review.md "Scope acceptance"; pinned by
    // tests/review.ts INV-1. The callback is handed a copy of the scope, so
    // it cannot edit the lists the intent is bound from.
    const identities = {
      source, ...(snapshot ? { snapshot } : { base: String(preparation.base), changedFiles }), originalCandidate: String(preparation.originalCandidate),
      candidateTree: String(preparation.candidateTree), temporaryCommit: preparation.temporaryCommit === true,
      includedUntracked: [...preparation.includedUntracked as string[]].sort(), omittedEvidence,
      inputSha256: sha256Hex(canonicalize(input))
    };
    // The token also binds whether packet inspection is on, so a token shown
    // with the gate cannot be presented without it (a silent downgrade to an
    // uninspected critic call) or the reverse. Without the gate the hashed
    // value is exactly `identities`, so existing tokens are unchanged; the
    // scope's fields and schema are unchanged either way. A supplied critic
    // model or effort is bound, and shown in the scope, the same way.
    const configured = reviewerConfiguration === undefined ? {} : { reviewerConfiguration };
    const staged = request.stagedJudgment ? { stagedJudgment: { mode: "assessment-then-judgment" as const, timeoutMs: request.reviewerTimeoutMs ?? 1800000, maxBudgetUsd: request.reviewerMaxBudgetUsd! } } : {};
    const tokenBasis = { ...identities, ...configured, ...staged, ...(inspectCallback === undefined ? {} : { inspectPacket: true }) };
    const scope: ReviewScope = {
      ...identities, ...configured, ...staged, candidate: String(preparation.candidate),
      token: sha256Hex(canonicalize(tokenBasis)), ignoredFiles: IGNORED_FILES
    };
    result.scope = scope;
    save("scope", scope);
    if (changedFiles?.length === 0) {
      result.needsInput = [{ field: "scope", detail: "The candidate has no changes against the selected base." }];
      throw new ReviewStop(23, "no-reviewable-change", "Select a nonempty candidate range.");
    }
    const accepted = request.acceptScope === scope.token ||
      (request.acceptScope === undefined && deps.acceptScope !== undefined && await scopeAccepted(deps.acceptScope, structuredClone(scope), signal));
    await safePoint();
    if (!accepted) {
      // Rejected only when the caller's own callback declined. A token that
      // does not match is not a decision about this scope: the gate was not
      // reached for it.
      disposition = request.acceptScope === undefined && deps.acceptScope !== undefined ? "rejected" : "not-reached";
      result.needsInput = [{ field: "acceptScope", detail: request.acceptScope === undefined ? "Inspect the actual scope and omissions, then resubmit with this scope token and unchanged input." : "Scope token does not match this scope and input: the prepared scope, the review input, the critic model or effort, or the packet inspection setting changed since the token was issued. A token issued with packet inspection (--inspect-packet) is valid only with it, and one issued without it only without it. Inspect the new scope and omissions before accepting its token." }];
      throw new ReviewStop(23, request.acceptScope === undefined ? "scope-acceptance-required" : "scope-token-mismatch", "No checks or critic were invoked.");
    }
    disposition = "accepted";

    stage = "intent";
    const intent = { ...input, ...(snapshot ? { intentVersion: "3" } : { intentVersion: "2", base: preparation.base }), repo: preparation.repo, candidate: preparation.candidate, omittedEvidence };
    stages.intent = intent;
    const violations = validateIntent(intent);
    if (violations.length > 0) {
      stages.intentViolations = violations;
      result.needsInput = violations.map((entry) => ({ field: entry.rule.replace(/^intent\.schema\./, ""), detail: entry.detail }));
      throw new ReviewStop(23, "invalid-bound-intent", "The bound intent was refused by the existing validator.");
    }
    save("intent", intent);
    await safePoint();

    stage = "run";
    // A throw can leave invocation indeterminate. Never turn that into retry authority.
    result.invocation = { state: "indeterminate" };
    const cycleOptions: CycleOptions = { stagedJudgment: request.stagedJudgment, reviewerMaxBudgetUsd: request.reviewerMaxBudgetUsd, intent, reviewerName: request.reviewer, outDir: directory, maxPacketBytes: request.maxPacketBytes, reviewerTimeoutMs: request.reviewerTimeoutMs, ...(reviewerConfiguration === undefined ? {} : { reviewerModel: reviewerConfiguration.model, reviewerEffort: reviewerConfiguration.effort }) };
    if (inspectCallback === undefined) {
      run = (deps.cycle ?? runCycle)(cycleOptions);
    } else {
      // Same single cycle, paused once after the packet is persisted. The
      // kernel re-reads the persisted packet and re-observes the workspace
      // after the pause; nothing is rebuilt.
      run = await (deps.inspectedCycle ?? runCycleWithPacketInspection)(cycleOptions,
        (shown) => inspectPacketOnce(inspectCallback, shown, inspectTimeoutMs, signal, inspection));
      if (run.problem === "packet-changed-during-inspection") Object.assign(inspection, { state: "changed", detail: run.detail });
    }
    stages.run = buildRunCommandOutput(run);
    result.invocation = { state: run.reviewerInvocation };
    // Named whatever the outcome, before any later record write can fail.
    if (run.evidenceCapture !== undefined) {
      result.evidenceCapture = run.evidenceCapture;
      artifacts.capture = run.evidenceCapture.directory;
    }
    save("run", stages.run);
    await safePoint();
    if (run.exitCode === 1) throw new ReviewStop(1, run.problem ?? "kernel-internal-error", run.detail ?? "The existing kernel reported an unexpected internal failure.");
    if (inspectCallback !== undefined && run.reviewerInvocation === "not-invoked" && run.problem !== undefined && INSPECTION_STOPS.has(run.problem)) {
      const needsInput = INSPECTION_NEEDS_INPUT.has(run.problem);
      if (needsInput) result.needsInput = [{ field: "inspectPacket", detail: "Correct your preparation and review again from the start with a fresh scope acceptance; accept a packet only by echoing that attempt's challenge and packetSha256." }];
      throw new ReviewStop(needsInput ? 23 : 24, run.problem, run.detail ?? "Packet inspection stopped the review before the critic.", INSPECTION_NEXT_ACTION);
    }
    // Promotion happens below, through verified handoff continuity only.
    exitCode = 24;
    result.status = "operational-failure";
    result.problem = run.problem ?? "review-unverified";
    result.detail = run.detail ?? "A verified durable review and matching handoff are required.";
  } catch (error) {
    fail(error);
  } finally {
    // Handoff while the ownership record still exists, even after a sidecar failure.
    if (preparation !== undefined) {
      stage = "handoff";
      try {
        const handoff = (deps.handoff ?? assembleHandoff)({
          scope: disposition, preparation: { ok: true, value: preparation },
          runResult: run === undefined ? undefined : { ok: true, value: buildRunCommandOutput(run) }
        });
        stages.handoff = handoff;
        result.lifecycle = handoff.result.lifecycle;
        result.verification = handoff.result.verification;
        if (run !== undefined) {
          // Read once for this projection and pass these exact values to the verifier.
          const packet = run.packetPath === undefined ? undefined : readJsonFile(run.packetPath);
          const receipt = run.receiptPath === undefined ? undefined : readJsonFile(run.receiptPath);
          const verified = packet?.ok && receipt?.ok ? verifyReceipt({ packet: packet.value, receipt: receipt.value }) : undefined;
          stages.summaryVerification = verified ?? { verified: false, violations: [], detail: "No durable packet/receipt pair." };
          const hr = object(handoff.result.review);
          const pr = object(handoff.result.preparation);
          const continuity = object(handoff.result.runResult);
          const durablePacket = packet?.ok ? packet.value as ReviewPacket : undefined;
          const durableReceipt = receipt?.ok ? receipt.value as ReviewReceipt : undefined;
          const claims = verified?.verified === true && durableReceipt !== undefined && durablePacket !== undefined ? claimView(durableReceipt, durablePacket) : undefined;
          if (handoff.exitCode === 0 && object(handoff.result.lifecycle).state === "verified" &&
              object(handoff.result.verification).state === "verified" && pr.continuity === "verified" &&
              continuity.continuity === "consistent" && verified?.verified === true && durableReceipt !== undefined && durablePacket !== undefined &&
              object(handoff.result.verification).packetSha256 === durablePacket.packetSha256 &&
              object(handoff.result.verification).receiptId === durableReceipt.receiptId &&
              canonicalize(run.receipt) === canonicalize(durableReceipt) &&
              hr.route === durableReceipt.route && hr.routeReason === durableReceipt.routeReason &&
              canonicalize(hr.findings) === canonicalize(durableReceipt.judgment?.findings ?? null) &&
              claims !== undefined && canonicalize({ unsupportedClaims: hr.unsupportedClaims, unmetObligations: hr.unmetObligations }) === canonicalize(claims)) {
            result.route = durableReceipt.route;
            result.routeReason = durableReceipt.routeReason;
            result.findings = durableReceipt.judgment?.findings ?? null;
            Object.assign(result, claims);
            const record = durableReceipt.reviewerBoundary.configuration;
            result.reviewerConfiguration = record == null ? null : viewConfiguration(record);
            result.checks = durablePacket.checkEvidence;
            artifacts.packet = run.packetPath!;
            artifacts.receipt = run.receiptPath!;
            if (persistenceErrors.length === 0 && !signal.aborted && run.exitCode !== 1) {
              exitCode = ROUTE_EXIT_CODES[durableReceipt.route];
              result.status = "review-completed";
              delete result.problem;
              delete result.detail;
              delete result.failedStage;
              result.nextAction = "Inspect the verified review and decide the next action. Workflow authority remains with the caller.";
            }
          } else if (result.failedStage === undefined) {
            // The run returned, nothing was promoted, and no stop was already
            // recorded. Without a problem of its own the run completed, so it
            // is the handoff that did not establish a verified review.
            result.failedStage = run.problem === undefined ? "handoff" : "run";
            result.nextAction = unverifiedRunNextAction(run, object(handoff.result.verification));
          }
        }
        save("handoff", handoff.result);
        if (handoff.exitCode === 1) throw new ReviewStop(1, "handoff-internal-error", String(handoff.result.detail ?? "The existing handoff stage failed unexpectedly."));
      } catch (error) { fail(error); }

      stage = "cleanup";
      try {
        const cleanup = (deps.cleanup ?? cleanupSubject)({ preparation: { ok: true, value: preparation } });
        stages.cleanup = cleanup;
        result.cleanup = cleanup.result;
        save("cleanup", cleanup.result);
        // A refusal removed nothing (a guard declined). A failure is an
        // unexpected error, possibly after removal began. They are different
        // facts about what is left on disk, so they keep different names.
        if (cleanup.exitCode === 21) throw new ReviewStop(24, "cleanup-refused", "Ownership-guarded cleanup refused and removed nothing. Inspect the retained preparation and cleanup records.");
        if (cleanup.exitCode !== 0) throw new ReviewStop(24, "cleanup-failed", "Cleanup failed unexpectedly and the subject may be partly removed. Inspect the retained preparation and cleanup records; running cleanup-subject again can finish an interrupted removal.");
      } catch (error) { fail(error); }
    }
    // Deliver any final queued signal before writing the terminal record and
    // removing listeners. The cleanup stage has already returned.
    await setImmediate();
    if (signal.aborted) {
      object(result.signalHandling).cancelled = true;
      stage = "cancellation";
      fail(new ReviewStop(24, "aborted", "Review cancelled; any returned invocation state and verified artifacts are retained. No second cycle was started."));
    }
    result.exitCode = exitCode;
    stage = "final";
    if (directory !== undefined) {
      // Include the terminal location in the record itself, retracting it on failure.
      artifacts.final = path.join(directory, "final.json");
      object(result.persistence).terminal = "persisted";
      try { save("final", result); }
      catch (error) {
        delete artifacts.final;
        object(result.persistence).terminal = "unpersisted";
        fail(error);
        result.exitCode = exitCode;
      }
    }
    deps.signal?.removeEventListener("abort", abort);
    process.removeListener("SIGINT", abort);
    process.removeListener("SIGTERM", abort);
  }
  return { exitCode, result };
}
