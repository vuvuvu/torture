// Terminal and input adapter for `torture review`. It parses arguments,
// reads the caller's semantic input from an explicit file or explicit
// stdin, optionally prompts a human (only with --interactive and two
// terminals), forwards one request to the review core and prints its
// result. It owns no lifecycle, verification, route or cleanup logic: the
// core (src/review.ts) composes the existing stages and decides status,
// exit code and which values are verified. This module only presents what
// the core returns.
//
// Prompts go to stderr. --json prints exactly one JSON document on stdout.
// Without --interactive nothing prompts, even on a terminal.
import { createInterface, type Interface } from "node:readline/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { readJsonFile } from "./adapters/fs-artifact-store.ts";
import { configurationViolations, removedOption } from "./core/critic-configuration.ts";
import type { Route } from "./core/types.ts";
import { parseDoctorArgs } from "./doctor.ts";
import type { ReviewDependencies, ReviewOutcome, ReviewRequest, ReviewScope } from "./review-types.ts";

export const REVIEW_USAGE = `usage:
  torture review (--current [--base <ref>] | --base <ref> [--candidate <ref>])
                 --reviewer <name> [--input <file> | --input -]
                 [--accept-scope <token> | --interactive] [--json] [options]
  torture review --input <snapshot-file> --inspect-packet --reviewer <name> [options]

Runs one TORTURE review end to end: readiness, a disposable exact candidate
outside the source, your semantic input bound to that candidate, one kernel
cycle with one critic call, a verified handoff and guarded cleanup. You
supply the meaning and authority; TORTURE owns every lifecycle file.

selection (no guessed base, merge-base or fallback):
  --current               review current tracked and non-ignored untracked
                          working state; base defaults to HEAD
  --current --base <ref>  committed branch changes plus working changes
                          against <ref>
  --base <ref>            committed review; candidate defaults to HEAD
  snapshot in input       pinned source review; no range flags; requires --inspect-packet
  --candidate <ref>       committed candidate (not with --current)
  --source <dir>          source repository (default: the Git repository
                          containing the working directory)

semantic input (caller-owned; ReviewIntent v2 or snapshot v3 fields without
intentVersion, repo, base or candidate, which TORTURE binds):
  --input <file>          read mission, acceptanceCriteria, intentSource,
                          optional callerRequest, workerClaims, checks and
                          optional supportingFiles, knownRisks, omittedEvidence
  --input -               read that JSON from stdin (stdin is otherwise
                          read only for --inspect-packet answers)

scope authority:
  A first call prepares the candidate, shows the actual scope with a token,
  runs no checks or critic, cleans up and exits 23. Repeat the same command
  with --accept-scope <token> to review exactly that scope; a changed
  source, base, candidate tree, untracked set, omission list or input
  invalidates the token before any check runs. The token also binds
  --inspect-packet: a token shown with it is refused without it, and the
  reverse. Ignored files are never enumerated or
  included. The token is change detection, not authority or identity.
  --accept-scope <token>  accept the scope a previous call displayed
  --interactive           prompt for missing semantics and accept or reject
                          the displayed scope in this invocation; needs
                          terminal stdin and stdout, not with --json

options:
  --reviewer <name>       reviewer runtime (codex, claude); TORTURE never
                          chooses or substitutes one
  --out <dir>             parent for the lifecycle directory and run
                          artifacts (default: $TORTURE_HOME/runs, else
                          ~/.torture/runs); outside source and subject
  --expect-version <v>    forwarded to the readiness check
  --max-packet-bytes <n>  packet byte budget
  --reviewer-timeout-ms <n>  critic call timeout
  --reviewer-model <m>    critic model, passed to the reviewer unchanged
  --reviewer-effort <e>   critic reasoning effort: low, medium, high, xhigh, max.
                          Without these the reviewer's defaults apply. A
                          selection it is known not to support is refused
                          before checks, never replaced. The scope token
                          binds both when given
  --json                  print one JSON document; never prompts (with
                          --inspect-packet it still waits for the answer)
  --inspect-packet        after the packet is persisted and before the
                          critic, write one JSONL event to stderr
                          (event "torture.packet-inspection" with packetPath,
                          packetSha256 and a fresh challenge) and wait for
                          one stdin line: "<challenge> <packetSha256>" to
                          accept, "reject" to decline. Needs --input <file>;
                          not with --interactive. From one-shot shell
                          calls, use the skill's scripts/inspect-review.mjs
                          (start, status, accept, decline) instead
  --inspect-packet-timeout-ms <n>  bound on that wait (default 600000)
  --help                  show this help

Declared checks run with your normal machine access; the disposable
candidate is not an operating-system sandbox. The critic is called at most
once and never retried. Records are retained, owner-only, never pruned.

Exit 0 APPROVED, 20 LOOP, 21 BLOCKED, 22 ESCALATE: a verified review route.
A route describes the review; it is not an instruction. APPROVED: no material
issue found in this review. LOOP: repairable findings. BLOCKED: no admissible
review decision, see routeReason. ESCALATE: human decision required.
Exit 23 needs input (missing semantics, reviewer, selection or scope
acceptance). Exit 24 operational failure, including refused cleanup after a
verified review. Exit 64 usage. Exit 1 unexpected internal error. The JSON
status field is authoritative; do not infer a route from an exit code.`;

const USAGE_EXIT = 64;
const INTERNAL_EXIT = 1;
const NEEDS_INPUT_EXIT = 23;

/** What the CLI hands the core and how it reads stdin. */
export interface ReviewCliDependencies {
  /** The core entry point; defaults to review() from src/review.ts. */
  review?: (request: ReviewRequest, dependencies: ReviewDependencies) => Promise<ReviewOutcome>;
  /** The core's semantic pre-validation; defaults to reviewInputViolations(). */
  reviewInputViolations?: (input: unknown) => readonly unknown[];
  /** Stage stubs or a writer seam forwarded to the core unchanged (tests). */
  core?: Omit<ReviewDependencies, "acceptScope" | "inspectPacket" | "signal">;
  stdin?: Readable & { isTTY?: boolean };
  stdout?: Writable & { isTTY?: boolean };
  stderr?: Writable;
  /** Signal source for SIGINT/SIGTERM; defaults to process. */
  signals?: Pick<NodeJS.Process, "on" | "off">;
  cwd?: string;
}

interface ReviewFlags {
  source?: string;
  base?: string;
  current: boolean;
  candidate?: string;
  reviewer?: string;
  input?: string;
  acceptScope?: string;
  out?: string;
  expectVersion?: string;
  maxPacketBytes?: number;
  reviewerTimeoutMs?: number;
  reviewerModel?: string;
  reviewerEffort?: string;
  inspectPacketTimeoutMs?: number;
  json: boolean;
  interactive: boolean;
  inspectPacket: boolean;
}

const INSPECT_TIMEOUT_MAX_MS = 2_147_483_647;

type ParseResult = { ok: true; flags: ReviewFlags } | { ok: false; message?: string; json: boolean; help?: boolean };

const VALUE_FLAGS: Record<string, keyof ReviewFlags> = {
  "--source": "source",
  "--base": "base",
  "--candidate": "candidate",
  "--reviewer": "reviewer",
  "--input": "input",
  "--accept-scope": "acceptScope",
  "--out": "out",
  "--expect-version": "expectVersion",
  "--max-packet-bytes": "maxPacketBytes",
  "--reviewer-timeout-ms": "reviewerTimeoutMs",
  "--reviewer-model": "reviewerModel",
  "--reviewer-effort": "reviewerEffort",
  "--inspect-packet-timeout-ms": "inspectPacketTimeoutMs"
};
const BOOLEAN_FLAGS: Record<string, "current" | "json" | "interactive" | "inspectPacket"> = {
  "--current": "current",
  "--json": "json",
  "--interactive": "interactive",
  "--inspect-packet": "inspectPacket"
};

/** Parse review arguments. Every refusal is a usage error found before any work. */
export function parseReviewArgs(argv: string[]): ParseResult {
  const json = argv.includes("--json");
  const fail = (message: string): ParseResult => ({ ok: false, message: `torture review: ${message}`, json });
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "help")) return { ok: false, json: false, help: true };
  const flags: ReviewFlags = { current: false, json: false, interactive: false, inspectPacket: false };
  const seen = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (seen.has(arg)) return fail(`${arg} may be given once.`);
    const booleanKey = BOOLEAN_FLAGS[arg];
    if (booleanKey !== undefined) {
      seen.add(arg);
      flags[booleanKey] = true;
      continue;
    }
    const removed = removedOption(arg);
    if (removed !== null) return fail(removed);
    const key = VALUE_FLAGS[arg];
    if (key === undefined) return fail(arg === "--help" ? "--help takes no other options." : `unknown option ${JSON.stringify(arg.slice(0, 64))}.`);
    seen.add(arg);
    const value = argv[index + 1];
    index += 1;
    const stdinInput = key === "input" && value === "-";
    if (value === undefined || value.length === 0 || (value.startsWith("-") && !stdinInput)) {
      return fail(`${arg} needs a value, not a missing, empty or option value.`);
    }
    if (key === "maxPacketBytes" || key === "reviewerTimeoutMs" || key === "inspectPacketTimeoutMs") {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
        return fail(`${arg} needs a positive integer.`);
      }
      if (key === "inspectPacketTimeoutMs" && Number(value) > INSPECT_TIMEOUT_MAX_MS) {
        return fail(`${arg} needs a positive integer of at most ${INSPECT_TIMEOUT_MAX_MS}.`);
      }
      flags[key] = Number(value);
    } else if (key === "expectVersion") {
      const parsed = parseDoctorArgs(["--expect-version", value]);
      if (!parsed.ok) return fail(`--expect-version needs a version such as 1.2.3 or 1.2.3-rc.1, got ${JSON.stringify(value.slice(0, 64))}.`);
      flags.expectVersion = value;
    } else {
      (flags as unknown as Record<string, string>)[key] = value;
    }
  }
  if (flags.current && flags.candidate !== undefined) {
    return fail("--candidate selects a committed candidate and cannot be combined with --current.");
  }
  if (flags.interactive && flags.json) return fail("--interactive prompts and --json never prompts; choose one.");
  if (flags.interactive && flags.acceptScope !== undefined) {
    return fail("--accept-scope and --interactive are alternative ways to accept scope; choose one.");
  }
  if (flags.interactive && flags.input === "-") {
    return fail("--input - reads stdin, which --interactive needs for prompts; pass --input <file> instead.");
  }
  if (flags.inspectPacket && flags.interactive) {
    return fail("--inspect-packet reads its answer from stdin, which --interactive needs for prompts; choose one.");
  }
  if (flags.inspectPacket && (flags.input === undefined || flags.input === "-")) {
    return fail("--inspect-packet reads its answer from stdin, so the semantic input must come from --input <file>.");
  }
  const configurationProblem = configurationViolations({ model: flags.reviewerModel, effort: flags.reviewerEffort })[0];
  if (configurationProblem !== undefined) {
    return fail(`${configurationProblem.rule.endsWith(".model") ? "--reviewer-model" : "--reviewer-effort"} ${configurationProblem.detail}.`);
  }
  if (flags.inspectPacketTimeoutMs !== undefined && !flags.inspectPacket) {
    return fail("--inspect-packet-timeout-ms bounds the --inspect-packet wait and needs --inspect-packet.");
  }
  return { ok: true, flags };
}

function print(stream: Writable, text: string): void {
  stream.write(text.endsWith("\n") ? text : `${text}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readAll(stream: Readable, signal: AbortSignal): Promise<string | null> {
  const chunks: Buffer[] = [];
  const abort = () => { stream.destroy(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) {
      abort();
      return null;
    }
    for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer);
    return signal.aborted ? null : Buffer.concat(chunks).toString("utf8");
  } catch (error) {
    if (signal.aborted) return null;
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function cliNeedsInput(detail: string): ReviewOutcome {
  return {
    exitCode: NEEDS_INPUT_EXIT,
    result: {
      command: "review",
      status: "needs-input",
      exitCode: NEEDS_INPUT_EXIT,
      needsInput: [{ field: "input", detail }],
      nextAction: "Supply valid semantic input JSON with --input <file> or --input -, then repeat the command. Nothing was prepared and no check or critic ran.",
      stages: { input: "unreadable" }
    }
  };
}

function cliInternalError(detail: string): ReviewOutcome {
  return {
    exitCode: INTERNAL_EXIT,
    result: {
      command: "review",
      status: "internal-error",
      exitCode: INTERNAL_EXIT,
      problem: "internal-error",
      detail: detail.split("\n")[0]?.slice(0, 200),
      nextAction: "Report this failure. Do not treat it as a review; do not start another critic call without authority."
    }
  };
}

async function loadCore(dependencies: ReviewCliDependencies): Promise<{
  review: NonNullable<ReviewCliDependencies["review"]>;
  reviewInputViolations: NonNullable<ReviewCliDependencies["reviewInputViolations"]>;
}> {
  if (dependencies.review !== undefined && dependencies.reviewInputViolations !== undefined) {
    return { review: dependencies.review, reviewInputViolations: dependencies.reviewInputViolations };
  }
  const core = await import("./review.ts");
  return {
    review: dependencies.review ?? core.review,
    reviewInputViolations: dependencies.reviewInputViolations ?? core.reviewInputViolations
  };
}

// ---------------------------------------------------------------- prompts

class Prompter {
  private readonly rl: Interface;
  private closed = false;
  private readonly closedPromise: Promise<null>;
  private readonly output: Writable;
  private readonly signal: AbortSignal;

  constructor(input: Readable, output: Writable, signal: AbortSignal, onInterrupt: () => void) {
    this.output = output;
    this.signal = signal;
    // terminal: false keeps the terminal in cooked mode, so Ctrl-C is a real
    // SIGINT handled by the command's signal listener.
    this.rl = createInterface({ input, output, terminal: false });
    this.rl.on("SIGINT", onInterrupt);
    this.closedPromise = new Promise((resolve) => this.rl.once("close", () => { this.closed = true; resolve(null); }));
  }

  /** One line, or null on end of input or cancellation. */
  async ask(question: string): Promise<string | null> {
    if (this.closed || this.signal.aborted) return null;
    try {
      const answer = await Promise.race([this.rl.question(question, { signal: this.signal }), this.closedPromise]);
      return answer;
    } catch {
      return null;
    }
  }

  /** Lines until a blank line; null when cancelled. */
  async askList(question: string): Promise<string[] | null> {
    print(this.output, question);
    const entries: string[] = [];
    for (;;) {
      const line = await this.ask("  > ");
      if (line === null) return this.signal.aborted ? null : entries;
      if (line.trim().length === 0) return entries;
      entries.push(line);
    }
  }

  close(): void {
    if (!this.closed) this.rl.close();
  }
}

/**
 * Machine answers for --inspect-packet: one line per request, null at end of
 * input. It never prompts; the bounded wait is the core's.
 */
class LineReader {
  private readonly rl: Interface;
  private readonly buffered: string[] = [];
  private readonly waiting: ((line: string | null) => void)[] = [];
  private ended = false;

  constructor(input: Readable) {
    this.rl = createInterface({ input, terminal: false });
    this.rl.on("line", (line) => {
      const waiter = this.waiting.shift();
      if (waiter === undefined) this.buffered.push(line);
      else waiter(line);
    });
    this.rl.once("close", () => {
      this.ended = true;
      for (const waiter of this.waiting.splice(0)) waiter(null);
    });
  }

  next(): Promise<string | null> {
    if (this.buffered.length > 0) return Promise.resolve(this.buffered.shift() as string);
    if (this.ended) return Promise.resolve(null);
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  close(): void {
    if (!this.ended) this.rl.close();
  }
}

export const PACKET_INSPECTION_EVENT = "torture.packet-inspection";

const SEMANTIC_PROMPT_NOTE = "Answer from what the human required and what the worker actually claims. Leave a required answer blank to stop with needs-input; nothing is invented for you.";

async function promptSemantics(input: Record<string, unknown>, prompter: Prompter, stderr: Writable): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = { ...input };
  const missing = (key: string): boolean => result[key] === undefined;
  const missingRequiredRequest = result.intentSource === "verbatim-request" && missing("callerRequest");
  if (!["mission", "acceptanceCriteria", "intentSource", "workerClaims", "checks"].some(missing) && !missingRequiredRequest) return result;
  print(stderr, SEMANTIC_PROMPT_NOTE);
  if (missing("mission")) {
    const mission = await prompter.ask("Mission (the caller's obligation, standalone): ");
    if (mission === null) return result;
    if (mission.trim().length > 0) result.mission = mission;
  }
  if (missing("acceptanceCriteria")) {
    const criteria = await prompter.askList("Acceptance criteria, one per line; blank line ends:");
    if (criteria === null) return result;
    if (criteria.length > 0) result.acceptanceCriteria = criteria;
  }
  if (missing("intentSource")) {
    const source = await prompter.ask("Intent source (verbatim-request, harness or worker-reformulation): ");
    if (source === null) return result;
    if (source.trim().length > 0) result.intentSource = source.trim();
  }
  if (missing("callerRequest")) {
    const required = result.intentSource === "verbatim-request";
    const request = await prompter.ask(required
      ? "Human's request, word for word (required for verbatim-request): "
      : "Human's request, word for word (blank if you do not have it): ");
    if (request === null) return result;
    if (request.trim().length > 0) result.callerRequest = request;
  }
  if (missing("workerClaims")) {
    const claims = await prompter.askList("Worker claims: the worker's own explicit claims, one per line; blank line ends:");
    if (claims === null) return result;
    if (claims.length > 0) result.workerClaims = claims;
  }
  if (missing("checks")) {
    const checks = await prompter.askList("Check commands that could expose a failure, one per line (they run with your normal machine access); blank line ends:");
    if (checks === null) return result;
    if (checks.length > 0) result.checks = checks.map((command) => ({ command }));
  }
  return result;
}

function scopeLines(scope: ReviewScope): string[] {
  const list = (label: string, entries: string[]): string[] => entries.length === 0
    ? [`  ${label}: none`]
    : [`  ${label}:`, ...entries.map((entry) => `    ${entry}`)];
  return [
    "Prepared scope (no check or critic has run):",
    `  source: ${scope.source}`,
    scope.snapshot ? `  snapshot: ${scope.snapshot.repository}` : `  base: ${scope.base}`,
    `  original candidate: ${scope.originalCandidate}`,
    `  candidate: ${scope.candidate}${scope.temporaryCommit ? " (temporary review commit, only in the disposable repository)" : ""}`,
    `  candidate tree: ${scope.candidateTree}`,
    ...list(scope.snapshot ? "selected paths" : "changed paths", scope.snapshot?.files.map(file => file.path) ?? scope.changedFiles ?? []),
    ...list("included untracked files", scope.includedUntracked),
    ...list("omissions (caller-declared and preparation-reported)", scope.omittedEvidence),
    `  ignored files: ${scope.ignoredFiles}`,
    `  scope token: ${scope.token}`
  ];
}

// ---------------------------------------------------------------- output

/**
 * What each route code says about a review. The codes are kept because
 * receipts, exit codes and callers depend on them, but they read like orders,
 * so the human output puts the meaning on its own line under the unchanged
 * `Route:` line. JSON output carries the codes only.
 * Reference: docs/routes.md; tests/review-cli.ts keeps the documents that
 * explain a route on these words.
 */
export const ROUTE_LABELS: Readonly<Record<Route, string>> = Object.freeze({
  APPROVED: "no material issue found in this review",
  LOOP: "repairable findings",
  BLOCKED: "no admissible review decision",
  ESCALATE: "human decision required"
});

const ROUTE_LIMITS: Readonly<Record<Route, string>> = Object.freeze({
  APPROVED: "This is not proof that the work is correct, and not permission to merge.",
  LOOP: "A finding can ask for missing evidence rather than report a defect. TORTURE repairs and retries nothing.",
  BLOCKED: "The route reason names the cause. The code alone does not show that the work is wrong; any findings can still be useful.",
  ESCALATE: "Identify the decision and who owns it. TORTURE contacts nobody."
});

function routeMeaning(route: string, routeReason: unknown): string[] {
  if (!Object.hasOwn(ROUTE_LABELS, route)) return [];
  const known = route as Route;
  // "BLOCKED (valid-judgment)" does not explain itself. The critic answered and
  // the answer was admitted: the critic, not a failure, chose BLOCKED.
  const limit = known === "BLOCKED" && routeReason === "valid-judgment"
    ? "The critic chose this itself, in a valid judgment. Read what it says is missing. The code alone does not show that the work is wrong."
    : ROUTE_LIMITS[known];
  return [`Meaning: ${ROUTE_LABELS[known]}. ${limit}`];
}

// JSON quoting keeps a command on one line and its control characters inert.
function checkOutcome(check: Record<string, unknown>): string {
  const ended = check.outcome === "exited" ? "ended" : String(check.outcome);
  const status = typeof check.exitStatus === "number" ? ` with status ${check.exitStatus}` : ", status not established";
  return `check ${JSON.stringify(check.command)} ${ended}${status}`;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function stateOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (isRecord(value)) return text(value.state) ?? text(value.status);
  return undefined;
}

function reasonsOf(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.reasons)) return [];
  return value.reasons.map((reason) => typeof reason === "string" ? reason : isRecord(reason) ? (text(reason.detail) ?? text(reason.rule) ?? JSON.stringify(reason)) : String(reason));
}

function findingLines(findings: unknown): string[] {
  if (!Array.isArray(findings)) return [];
  if (findings.length === 0) return ["Findings: none recorded"];
  // The heading says what the findings are, because the lines around them
  // say "verified" and a reader can carry that word over to the findings'
  // content, which verification never checks.
  // Reference: skills/torture/references/results-and-follow-up.md "Findings
  // are the critic's claims"; tests/evidence-integrity.ts part D.
  const lines = ["Findings (the critic's claims; verification shows the receipt records them consistently, not that they are true):"];
  findings.forEach((finding, index) => {
    if (!isRecord(finding)) {
      lines.push(`  ${index + 1}. ${JSON.stringify(finding)}`);
      return;
    }
    const tags = [text(finding.severity), text(finding.faultDomain), text(finding.confidence)].filter(Boolean).join(", ");
    lines.push(`  ${index + 1}. ${tags.length > 0 ? `[${tags}] ` : ""}${text(finding.issue) ?? JSON.stringify(finding)}`);
    if (text(finding.requiredAction) !== undefined) lines.push(`     required action: ${finding.requiredAction as string}`);
  });
  return lines;
}

function checkLines(checks: unknown): string[] {
  const entries = Array.isArray(checks) ? checks : isRecord(checks) && Array.isArray(checks.results) ? checks.results : undefined;
  if (entries === undefined) {
    const state = stateOf(checks);
    return state === undefined ? [] : [`Checks: ${state}`];
  }
  if (entries.length === 0) return ["Checks: none recorded"];
  const lines = ["Checks (from the verified packet):"];
  for (const check of entries) {
    if (!isRecord(check)) {
      lines.push(`  - ${JSON.stringify(check)}`);
      continue;
    }
    const outcome = check.timedOut === true
      ? "timed out"
      : typeof check.exitStatus === "number" ? `exit ${check.exitStatus}` : (stateOf(check.outcome) ?? stateOf(check) ?? "outcome not recorded");
    lines.push(`  - ${text(check.command) ?? "(command not recorded)"}: ${outcome}`);
  }
  return lines;
}

// The critic's overall verdict and its reason. When something else decided the
// route, the line says so, because the two can then disagree.
function verdictLines(result: Record<string, unknown>): string[] {
  const verdict = result.criticVerdict;
  if (!isRecord(verdict)) return [];
  const decided = result.routeReason === "valid-judgment" ? "" : " (did not decide this route)";
  return [`Critic's verdict${decided}: ${String(verdict.status)}. ${String(verdict.reason)}`];
}

// Counts for criteria and claims apart, then the PASS verdicts; claimLines
// lists the others with their reasons.
function resultLines(results: unknown): string[] {
  if (!isRecord(results) || !Array.isArray(results.verdicts)) return [];
  // A result nothing got is left out, so no label shows that no verdict has.
  const counts = (label: string, entry: unknown): string => {
    const found = isRecord(entry) ? ["PASS", "FAIL", "UNSUPPORTED"].filter((name) => entry[name] !== 0).map((name) => `${String(entry[name])} ${name}`) : [];
    return `  ${label}: ${found.length === 0 ? "none judged" : found.join(", ")}`;
  };
  const lines = ["Verdicts by the critic (counts only; they do not decide the route):", counts("criteria", results.criteria), counts("claims", results.claims)];
  const passed = results.verdicts.filter(isRecord).filter((entry) => entry.result === "PASS");
  if (passed.length > 0) lines.push(`Criteria and claims with a PASS verdict (the critic's judgment, not proof; criterion:N and claim:N count from 0): ${passed.length}`);
  for (const entry of passed) lines.push(`  - ${String(entry.id)} [PASS] ${String(entry.statement)}`, `    Evidence: ${String(entry.evidence)}`);
  return lines;
}

// The critic's own unsupported claims and unmet verdicts, under headings of
// their own so neither reads as a finding.
function claimLines(result: Record<string, unknown>): string[] {
  const lines: string[] = [];
  if (Array.isArray(result.unsupportedClaims) && result.unsupportedClaims.length > 0) {
    lines.push(`Unsupported or ambiguous claims recorded by the critic (not findings): ${result.unsupportedClaims.length}`);
    for (const entry of result.unsupportedClaims.filter(isRecord)) {
      lines.push(`  - [${String(entry.status)}] ${String(entry.claim)}`, `    Needs: ${String(entry.requiredResolution)}`);
    }
  }
  if (Array.isArray(result.unmetObligations) && result.unmetObligations.length > 0) {
    lines.push(`Criteria and claims without a PASS verdict (not findings; criterion:N and claim:N count from 0): ${result.unmetObligations.length}`);
    for (const entry of result.unmetObligations.filter(isRecord)) {
      lines.push(`  - ${String(entry.id)} [${String(entry.result)}] ${String(entry.statement)}`, `    Reason: ${String(entry.evidence)}`);
    }
  }
  return lines;
}

// Requested and reported stay side by side; a difference is named, not judged.
function configurationLines(view: unknown): string[] {
  if (!isRecord(view) || !isRecord(view.requested) || !isRecord(view.reported) || !isRecord(view.comparison)) return [];
  const { requested, reported, comparison } = view;
  return ["model", "effort"].map((setting) => {
    const request = isRecord(requested[setting]) ? requested[setting] : {};
    const report = isRecord(reported[setting]) ? reported[setting] : {};
    const asked = request.state === "requested" ? `requested ${String(request.value)}` : "not requested";
    const said = Array.isArray(report.values) ? `runtime reported ${report.values.join(", ")}` : `used value unknown (${String(report.reason)})`;
    const difference = comparison[setting] === "not-identical"
      ? "; DIFFERS from the request (an alias is not resolved)"
      : comparison[setting] === "additional-values" ? "; the runtime reported additional models" : "";
    return `Critic ${setting}: ${asked}; ${said}${difference}`;
  });
}

function scopeSummary(scope: unknown): string[] {
  if (!isRecord(scope)) return [];
  const lines: string[] = [];
  const base = text(scope.base);
  const candidate = text(scope.candidate);
  if (scope.snapshot) lines.push(`Snapshot: ${candidate}`);
  else if (base !== undefined || candidate !== undefined) {
    lines.push(`Candidate: ${candidate ?? "unknown"}${scope.temporaryCommit === true ? " (temporary review commit)" : ""} against base ${base ?? "unknown"}`);
  }
  if (text(scope.candidateTree) !== undefined) lines.push(`Candidate tree: ${scope.candidateTree as string}`);
  for (const [key, label] of [["changedFiles", "Changed paths"], ["includedUntracked", "Included untracked"], ["omittedEvidence", "Reported omissions"]] as const) {
    const entries = scope[key];
    if (Array.isArray(entries)) lines.push(`${label}: ${entries.length === 0 ? "none" : entries.join(", ")}`);
  }
  if (text(scope.ignoredFiles) !== undefined) lines.push(`Ignored files: ${scope.ignoredFiles as string}`);
  if (text(scope.inputSha256) !== undefined) lines.push(`Review input: sha256 ${scope.inputSha256 as string}`);
  if (isRecord(scope.reviewerConfiguration)) {
    const requested = scope.reviewerConfiguration;
    lines.push(`Requested critic: model ${text(requested.model) ?? "reviewer default"}, effort ${text(requested.effort) ?? "reviewer default"}`);
  }
  if (text(scope.token) !== undefined) lines.push(`Scope token: ${scope.token as string}`);
  if (text(scope.decision) !== undefined) lines.push(`Scope decision: ${scope.decision as string}`);
  return lines;
}

function artifactLines(artifacts: unknown): string[] {
  if (!isRecord(artifacts)) return [];
  const lines: string[] = [];
  for (const [key, value] of Object.entries(artifacts)) {
    if (typeof value === "string") lines.push(`  ${key}: ${value}`);
    else if (isRecord(value) && typeof value.path === "string") lines.push(`  ${key}: ${value.path}${value.written === false ? " (not written)" : ""}`);
  }
  return lines.length === 0 ? [] : ["Records:", ...lines];
}

function invocationLine(invocation: unknown): string | undefined {
  const state = stateOf(invocation);
  if (state === undefined) return undefined;
  const runtime = isRecord(invocation) ? (text(invocation.reviewer) ?? text(invocation.runtime)) : undefined;
  const version = isRecord(invocation) ? text(invocation.version) : undefined;
  return `Reviewer invocation: ${state}${runtime !== undefined ? ` (${runtime}${version !== undefined ? ` ${version}` : ""})` : ""}`;
}

// The verified handoff record, read only when the core reports a verified
// lifecycle and verification and promoted a route from it.
function verifiedHandoff(result: Record<string, unknown>): Record<string, unknown> | undefined {
  if (stateOf(result.lifecycle) !== "verified" || stateOf(result.verification) !== "verified" || text(result.route) === undefined) return undefined;
  const stages = isRecord(result.stages) ? result.stages : {};
  return isRecord(stages.handoff) && isRecord(stages.handoff.result) ? stages.handoff.result : undefined;
}

// The reviewer runtime the verified receipt records.
function verifiedReviewer(result: Record<string, unknown>): string | undefined {
  const handoff = verifiedHandoff(result) ?? {};
  const provenance = isRecord(handoff.provenance) ? handoff.provenance : {};
  const reviewer = isRecord(provenance.reviewer) ? provenance.reviewer : undefined;
  if (reviewer === undefined || text(reviewer.runtime) === undefined) return undefined;
  return `${reviewer.runtime as string}${text(reviewer.version) !== undefined ? ` ${reviewer.version as string}` : ""}`;
}

/**
 * A concise human rendering of the core's result. It shows only fields the
 * core returned: a route appears only when the core promoted one, and
 * nothing is inferred from the exit code.
 */
export function renderHuman(result: Record<string, unknown>): string {
  const lines: string[] = [];
  const status = text(result.status) ?? "unknown";
  lines.push(`TORTURE review: ${status} (exit ${String(result.exitCode)})`);
  if (text(result.route) !== undefined) {
    lines.push(`Route: ${result.route as string}${text(result.routeReason) !== undefined ? ` (${result.routeReason as string})` : ""}`);
    lines.push(...routeMeaning(result.route as string, result.routeReason), ...verdictLines(result));
  } else if (status !== "review-completed") {
    lines.push("Route: none (no verified review route)");
  }
  if (text(result.problem) !== undefined) {
    lines.push(`Problem: ${result.problem as string}${text(result.detail) !== undefined ? `: ${result.detail as string}` : ""}`);
  }
  const stages = isRecord(result.stages) ? result.stages : {};
  const doctor = isRecord(stages.doctor) && isRecord(stages.doctor.result) ? stages.doctor.result : undefined;
  if (doctor !== undefined && Array.isArray(doctor.problems) && doctor.problems.length > 0) {
    lines.push("Readiness problems:");
    for (const entry of doctor.problems) {
      lines.push(isRecord(entry) ? `  - ${String(entry.problem)}: ${String(entry.detail)}` : `  - ${JSON.stringify(entry)}`);
    }
  }
  if (Array.isArray(result.needsInput) && result.needsInput.length > 0) {
    lines.push("Needs input:");
    for (const entry of result.needsInput) {
      lines.push(isRecord(entry) ? `  - ${String(entry.field)}: ${String(entry.detail)}` : `  - ${JSON.stringify(entry)}`);
    }
  }
  lines.push(...findingLines(result.findings), ...resultLines(result.obligationResults), ...claimLines(result));
  const verifiedReview = isRecord(verifiedHandoff(result)?.review) ? verifiedHandoff(result)?.review as Record<string, unknown> : undefined;
  if (verifiedReview !== undefined) {
    if (result.findings === null) lines.push("Findings: none (the verified receipt records no critic judgment)");
    const validation = isRecord(verifiedReview.judgmentValidation) ? verifiedReview.judgmentValidation : undefined;
    if (result.routeReason === "invalid-judgment" && validation !== undefined && Array.isArray(validation.violations)) {
      lines.push("Refused judgment (rules as the receipt records them):");
      for (const entry of validation.violations) lines.push(`  - ${isRecord(entry) ? `${String(entry.rule)}: ${String(entry.detail)}` : String(entry)}`);
    }
  }
  const completed = status === "review-completed";
  if (completed || !(Array.isArray(result.checks) && result.checks.length === 0)) lines.push(...checkLines(result.checks));
  const lifecycle = stateOf(result.lifecycle);
  const verification = stateOf(result.verification);
  if (lifecycle !== undefined || verification !== undefined) {
    lines.push(`Lifecycle: ${lifecycle ?? "not reached"}; verification: ${verification ?? "not reached"}`);
    for (const reason of reasonsOf(result.lifecycle)) lines.push(`  - ${reason}`);
  }
  const invocationState = stateOf(result.invocation);
  const invocation = invocationLine(result.invocation);
  if (invocation !== undefined) lines.push(invocation);
  const reviewer = verifiedReviewer(result);
  if (reviewer !== undefined) lines.push(`Reviewer runtime (verified handoff provenance): ${reviewer}`);
  lines.push(...configurationLines(result.reviewerConfiguration));
  lines.push(...scopeSummary(result.scope));
  if (isRecord(result.packetInspection)) {
    const packetPath = text(result.packetInspection.packetPath);
    lines.push(`Packet inspection: ${stateOf(result.packetInspection) ?? "unknown"}${packetPath !== undefined ? ` (${packetPath})` : ""}`);
  }
  if (isRecord(result.evidenceCapture)) {
    lines.push(`Evidence capture: ${stateOf(result.evidenceCapture) ?? "unknown"} on this machine only`);
    for (const entry of Array.isArray(result.evidenceCapture.entries) ? result.evidenceCapture.entries : []) {
      if (isRecord(entry) && entry.state !== "persisted") {
        lines.push(`  - ${String(entry.record)}: ${String(entry.state)}${text(entry.detail) !== undefined ? ` (${entry.detail as string})` : ""}${isRecord(entry.check) ? `; ${checkOutcome(entry.check)}` : ""}${text(entry.temporaryPath) !== undefined ? `; raw output left in temporary storage at ${entry.temporaryPath as string}` : ""}${Array.isArray(entry.partialFiles) ? `; possibly incomplete files left at ${entry.partialFiles.join(", ")}` : ""}`);
      }
    }
  }
  if (isRecord(result.verification) && text(result.verification.receiptPath) !== undefined) {
    lines.push(`Receipt: ${result.verification.receiptPath as string}`);
  }
  const cleanup = stateOf(result.cleanup) ?? (isRecord(result.cleanup) ? text(result.cleanup.cleanup) : undefined);
  if (cleanup !== undefined) {
    const cleanupDetail = isRecord(result.cleanup) ? (text(result.cleanup.problem) ?? text(result.cleanup.detail)) : undefined;
    lines.push(`Cleanup: ${cleanup}${cleanupDetail !== undefined ? ` (${cleanupDetail})` : ""}`);
  }
  lines.push(...artifactLines(result.artifacts));
  if (text(result.nextAction) !== undefined) lines.push(`Next: ${result.nextAction as string}`);
  const authority = isRecord(result.authority) ? text(result.authority.statement) : text(result.authority);
  lines.push(`Authority: ${authority ?? "A route is review information; it grants no authority to repair, re-review, commit, merge or deploy."}`);
  if (completed || text(result.route) !== undefined || (invocationState !== undefined && invocationState !== "not-invoked")) {
    lines.push("TORTURE reviewed a disposable copy; declared checks ran with normal machine access, and this report does not re-check the source.");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- command

/** Run `torture review`. Returns the exit code; prints the result. */
export async function runReviewCommand(argv: string[], dependencies: ReviewCliDependencies = {}): Promise<number> {
  const stdin = dependencies.stdin ?? process.stdin;
  const stdout = dependencies.stdout ?? process.stdout;
  const stderr = dependencies.stderr ?? process.stderr;
  const signals = dependencies.signals ?? process;
  const cwd = dependencies.cwd ?? process.cwd();

  const parsed = parseReviewArgs(argv);
  if (!parsed.ok) {
    if (parsed.help === true) {
      print(stdout, REVIEW_USAGE);
      return 0;
    }
    if (parsed.json) {
      print(stdout, JSON.stringify({ command: "review", status: "usage-error", exitCode: USAGE_EXIT, problem: "usage", detail: parsed.message ?? "invalid arguments; see torture review --help" }, null, 2));
      if (parsed.message !== undefined) print(stderr, parsed.message);
    } else {
      if (parsed.message !== undefined) print(stderr, `${parsed.message}\n`);
      print(stderr, REVIEW_USAGE);
    }
    return USAGE_EXIT;
  }
  const flags = parsed.flags;
  if (flags.interactive && !(stdin.isTTY === true && stdout.isTTY === true)) {
    print(stderr, "torture review: --interactive needs terminal stdin and stdout. Without terminals, use --input and --accept-scope <token> instead.\n");
    print(stderr, REVIEW_USAGE);
    return USAGE_EXIT;
  }

  const controller = new AbortController();
  let interruptNoted = false;
  const onSignal = (name: NodeJS.Signals): void => {
    if (!interruptNoted) {
      interruptNoted = true;
      if (!flags.json) {
        print(stderr, `torture review: ${name} received; stopping at the next safe point and running guarded cleanup. A running check or critic call is not interrupted by TORTURE; SIGKILL skips cleanup.`);
      }
    }
    if (!controller.signal.aborted) controller.abort(name);
  };
  const onSigint = (): void => onSignal("SIGINT");
  const onSigterm = (): void => onSignal("SIGTERM");
  signals.on("SIGINT", onSigint);
  signals.on("SIGTERM", onSigterm);
  let prompter: Prompter | undefined;
  let answers: LineReader | undefined;

  let outcome: ReviewOutcome;
  try {
    outcome = await execute(flags, { ...dependencies, stdin, stderr, cwd }, controller.signal, () => {
      prompter ??= new Prompter(stdin, stderr, controller.signal, onSigint);
      return prompter;
    }, () => {
      answers ??= new LineReader(stdin);
      return answers;
    });
  } catch (error) {
    outcome = cliInternalError(error instanceof Error ? error.message : String(error));
  } finally {
    prompter?.close();
    answers?.close();
    signals.off("SIGINT", onSigint);
    signals.off("SIGTERM", onSigterm);
  }

  if (flags.json) {
    print(stdout, JSON.stringify(outcome.result, null, 2));
  } else {
    print(stdout, renderHuman(outcome.result));
  }
  return outcome.exitCode;
}

async function execute(
  flags: ReviewFlags,
  io: ReviewCliDependencies & { stdin: Readable; stderr: Writable; cwd: string },
  signal: AbortSignal,
  prompter: () => Prompter,
  answers: () => LineReader
): Promise<ReviewOutcome> {
  let input: unknown;
  if (flags.input === "-") {
    const raw = await readAll(io.stdin, signal);
    // An aborted read reaches the core with the already-aborted signal. Its
    // existing safe point reports cancellation before validation or preparation.
    if (raw !== null) {
      try {
        input = JSON.parse(raw) as unknown;
      } catch (error) {
        return cliNeedsInput(`stdin is not valid JSON: ${(error as Error).message}`);
      }
    }
  } else if (flags.input !== undefined) {
    const loaded = readJsonFile(path.resolve(io.cwd, flags.input));
    if (!loaded.ok) return cliNeedsInput(`${flags.input}: ${loaded.problem}${loaded.detail !== undefined ? ` (${loaded.detail})` : ""}`);
    input = loaded.value;
  }

  const core = await loadCore(io);
  let reviewer = flags.reviewer;

  if (flags.interactive) {
    const semantic = input === undefined ? {} : input;
    if (isRecord(semantic) && core.reviewInputViolations(semantic).length > 0) {
      input = await promptSemantics(semantic, prompter(), io.stderr);
    }
    if (reviewer === undefined && !signal.aborted) {
      const answer = await prompter().ask("Reviewer runtime to invoke (codex or claude; TORTURE does not choose one): ");
      if (answer !== null && answer.trim().length > 0) reviewer = answer.trim();
    }
    const remaining = core.reviewInputViolations(input);
    if (remaining.length > 0 && !signal.aborted) {
      print(io.stderr, "Semantic input is still incomplete; the review will stop with needs-input before preparation.");
    }
  }

  const request: ReviewRequest = {
    source: flags.source === undefined ? undefined : path.resolve(io.cwd, flags.source),
    base: flags.base,
    current: flags.current ? true : undefined,
    candidate: flags.candidate,
    reviewer,
    input,
    acceptScope: flags.acceptScope,
    outDir: flags.out === undefined ? undefined : path.resolve(io.cwd, flags.out),
    expectVersion: flags.expectVersion,
    maxPacketBytes: flags.maxPacketBytes,
    reviewerTimeoutMs: flags.reviewerTimeoutMs,
    reviewerModel: flags.reviewerModel,
    reviewerEffort: flags.reviewerEffort,
    inspectPacketTimeoutMs: flags.inspectPacketTimeoutMs
  };
  const coreDependencies: ReviewDependencies = { ...io.core, signal };
  if (flags.inspectPacket) {
    // One JSONL event on stderr, one answer line on stdin. stdout keeps
    // only the final result. A line that is not an exact echo is passed on
    // as a non-matching answer, which the core refuses.
    coreDependencies.inspectPacket = async (shown) => {
      print(io.stderr, JSON.stringify({
        event: PACKET_INSPECTION_EVENT, version: 1,
        packetPath: shown.packetPath, packetSha256: shown.packetSha256,
        challenge: shown.challenge, timeoutMs: shown.timeoutMs,
        answer: "one stdin line: \"<challenge> <packetSha256>\" to accept, \"reject\" to decline"
      }));
      const line = await answers().next();
      if (line === null) throw new Error("stdin ended before a packet inspection answer");
      const answer = line.trim();
      if (answer === "reject") return null;
      const parts = answer.split(/\s+/);
      return parts.length === 2
        ? { challenge: parts[0] as string, packetSha256: parts[1] as string }
        : { challenge: "", packetSha256: "" };
    };
  }
  if (flags.interactive) {
    coreDependencies.acceptScope = async (scope: ReviewScope): Promise<boolean> => {
      if (signal.aborted) return false;
      print(io.stderr, scopeLines(scope).join("\n"));
      print(io.stderr, "Accepting covers this exact scope and every listed omission. Decide first whether omissions or unrelated files matter to the requested review; narrowing means revising your own input, not this prompt.");
      const answer = await prompter().ask("Accept this scope and run checks and one critic call? Type yes to accept: ");
      return answer !== null && answer.trim().toLowerCase() === "yes" && !signal.aborted;
    };
  }
  return core.review(request, coreDependencies);
}
