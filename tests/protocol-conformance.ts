// Protocol-conformance tests for docs/integration-protocol.md.
//
// Unlike check.ts, which pins current implementation behaviour, each case
// here proves one protocol requirement and names the clause it proves.
// Slice 1 covers operational failure vs route (I8) for the configuration
// and input failures the protocol baseline names, and invocation-state
// reporting (I7) on every structured run result. The D cases cover the
// durable artifact root: packets and receipts are durable artifacts kept
// together outside the source and the prepared subject, and survive
// disposal of the subject and of internal scratch state. The P cases cover
// preflight ordering: failures knowable before repository-controlled checks
// are found before those checks execute, proved with a marker check rather
// than by the returned values alone. The S cases cover the supported
// preparation interface: a public command, backed by importable logic, that
// establishes the prepared review subject (lifecycle stage 2) with a
// positive ownership record, never fabricates a review route, and reports
// expected and unexpected preparation failures as structured results. The H
// cases cover the verified lifecycle handoff: a caller-side command result
// that binds preparation, scope, review, persistence and verification state,
// reports each separately, never lets the run result override verified
// artifacts, and grants no workflow authority. They use a stub reviewer
// that exercises the critic invocation interface but calls no external
// critic. The C cases cover owned prepared-subject cleanup: a subject is
// removed only when its preparation result positively establishes
// ownership, every refusal removes nothing, and cleanup needs no handoff
// or verified review. The substitution cases cover only substitutions
// already in place when cleanup is called; the checks are not atomic, and
// a same-user process racing the removal is out of scope. The A cases cover
// the review contract's deterministic side: the bundled critic policy
// reaches every bundled adapter invocation while the generic
// policy-identity mechanism records the effective prompt identity, and
// judgment admission refuses an approval that contradicts what the critic
// recorded or the packet's own check results. They prove admission, not
// critic diligence: whether a live critic finds a problem is measured
// separately (scripts/adversarial-probe.ts) and is never conformance. The L
// cases cover the composed lifecycle: each runs one complete, independent
// lifecycle (source, preparation, scope gate, intent, one review cycle with
// the stub reviewer, then the public verify, handoff and cleanup-subject
// commands), checking the source at every stage boundary, that no
// external critic runs, that the durable packet and receipt survive
// cleanup, and that consuming a failed review never invokes another
// critic. They add no behaviour; they prove the stages compose. The V
// cases cover the reviewer-authority boundary: the caller selects the
// reviewer runtime for every live review, a live review cycle never
// discovers, prefers, chooses or substitutes one, and it admits and invokes
// only the runtime selected. The U cases cover optional readiness
// inspection (`torture doctor`): it never substitutes a reviewer runtime
// for the one named, never reports a differing expected version as ready,
// creates or changes nothing TORTURE owns and invokes no critic, and its
// result grants a later review no reviewer authority. F4 covers an
// incompatible reviewer CLI: invocation features are not preflighted, so
// such a CLI fails at invocation, never yields approval and is never
// invoked a second time. Doctor's problem codes, exit statuses and output
// shapes are pinned in tests/doctor.ts, not here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildRunCommandOutput } from "../src/cli-output.ts";
import { runCycle, type CycleOptions, type CycleOutcome } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";
import { canonicalize } from "../src/core/canonical.ts";
import { validatePacket } from "../src/core/packet-schema.ts";
import { createFsArtifactStore, resolveDefaultArtifactRoot } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import { createRuntimeFactory, resolveReviewer, type RuntimeResolution } from "../src/adapters/reviewer/resolve.ts";
import type { CriticJudgment } from "../src/core/types.ts";
import type { CriticRequest, ReviewerRuntimePort, RuntimeInvocation, RuntimeInvocationResult } from "../src/ports/reviewer-runtime.ts";
import type { SnapshotReaderPort } from "../src/ports/snapshot-reader.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "src", "cli.ts");
const work = mkdtempSync(path.join(tmpdir(), "torture-conformance-"));
const INVOCATION_STATES = ["not-invoked", "invoked", "indeterminate"];

// Every structured run result this file observes, checked at the end for
// the reviewerInvocation requirement.
const observed: Record<string, unknown>[] = [];
function record(outcome: CycleOutcome): CycleOutcome {
  observed.push(buildRunCommandOutput(outcome));
  return outcome;
}

function git(dir: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function buildRepo(): { dir: string; base: string; candidate: string } {
  const dir = mkdtempSync(path.join(work, "repo-"));
  const commit = (message: string) => git(dir, ["-c", "user.email=t@conformance", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message]);
  git(dir, ["init", "-q"]);
  writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, ["add", "a.txt"]);
  commit("base");
  const base = git(dir, ["rev-parse", "HEAD"]);
  writeFileSync(path.join(dir, "a.txt"), "two\n");
  git(dir, ["add", "a.txt"]);
  commit("candidate");
  return { dir, base, candidate: git(dir, ["rev-parse", "HEAD"]) };
}

const repo = buildRepo();
const intent = {
  intentVersion: "2",
  repo: repo.dir,
  base: repo.base,
  candidate: repo.candidate,
  mission: "Change a.txt to two.",
  acceptanceCriteria: ["a.txt reads two"],
  intentSource: "verbatim-request",
  callerRequest: "Change a.txt to two.",
  workerClaims: ["Changed a.txt"],
  checks: [{ command: "cat a.txt" }],
  supportingFiles: [],
  knownRisks: [],
  omittedEvidence: []
};

function completed(): RuntimeInvocationResult {
  return { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" };
}

function stubRuntime(overrides: Partial<ReviewerRuntimePort>): ReviewerRuntimePort {
  return {
    name: "stub",
    probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] }),
    isolationEvidence: () => ({ contractVersion: "stub-isolation-v1", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
    buildInvocation: (request: CriticRequest): RuntimeInvocation => ({ command: "stub", args: [request.promptText], cwd: request.scratchDir, promptArgIndex: 0, effectiveSchema: request.schemaContent }),
    invoke: () => completed(),
    extractJudgment: () => ({ judgment: null, outputBounded: "", usage: null }),
    ...overrides
  };
}

function admitted(runtime: ReviewerRuntimePort): () => RuntimeResolution {
  return () => ({ ok: true, runtime, probes: [runtime.probe()] });
}

let runCounter = 0;
function cycle(options: Partial<CycleOptions>): CycleOutcome {
  runCounter += 1;
  return record(runCycle({
    intent,
    snapshotReader: createGitSnapshotReader(),
    artifactStore: createFsArtifactStore({ baseDir: path.join(work, `runs-${runCounter}`) }),
    reviewerName: "stub",
    resolveRuntime: admitted(stubRuntime({})),
    ...options
  }));
}

function withEnv<T>(name: string, value: string | undefined, body: () => T): T {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return body();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

function receiptFiles(outcome: CycleOutcome): string[] {
  if (outcome.packetPath === undefined) return [];
  return readdirSync(path.dirname(outcome.packetPath)).filter((name) => name.startsWith("receipt-"));
}

// I8: an operational failure is never a route. It reports route null, names
// its cause in `problem`, carries no routeReason, writes no receipt, and the
// critic was never invoked.
function assertOperational(outcome: CycleOutcome | Record<string, unknown>, problem: string, label: string): void {
  assert.equal(outcome.route, null, `${label}: an operational failure must not carry a route`);
  assert.equal(outcome.problem, problem, `${label}: the cause must be named`);
  assert.equal(outcome.routeReason, undefined, `${label}: no routeReason without a route`);
  assert.equal(outcome.receipt, undefined, `${label}: no receipt is written for an operational failure`);
  assert.equal(outcome.reviewerInvocation, "not-invoked", `${label}: the critic was never invoked`);
  assert.equal(outcome.exitCode, 21, `${label}: existing exit code is unchanged`);
}

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = work): { status: number | null; json: Record<string, unknown> } {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", env });
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(result.stdout) as Record<string, unknown>;
  } catch {
    assert.fail(`run must print a structured result (status ${result.status}): ${result.stdout}${result.stderr}`);
  }
  observed.push(json);
  return { status: result.status, json };
}


// Ordering evidence. A declared check that writes a marker file outside the
// review repository: the marker exists exactly when repository-controlled
// checks executed.
interface Marked {
  intent: typeof intent;
  marker: string;
}

const packageVersion = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
const prepareScript = path.join(root, "skills", "torture", "scripts", "prepare-review.mjs");

// The preparation module is loaded by name so that, before it exists, only
// the S cases that need it fail rather than the whole file.
interface PrepareModule {
  prepareSubject(request: { source: string; base: string; candidate?: string; current?: boolean; tempParent?: string },
    dependencies?: { runGit?: (cwd: string, args: string[], input?: Buffer) => Buffer }): { exitCode: number; result: Record<string, unknown> };
  runGit(cwd: string, args: string[], input?: Buffer): Buffer;
}
const prepareModuleUrl = new URL("../src/prepare-subject.ts", import.meta.url).href;
const prepareModule = (await import(prepareModuleUrl).catch(() => null)) as PrepareModule | null;

// The readiness module is loaded the same way, for the U cases.
interface ReadinessResult {
  ready: boolean;
  expectedVersion: { value: string; matches: boolean } | null;
  reviewerRuntimes: Array<{ runtime: string }>;
  installedReviewerRuntimes: string[];
  admittedReviewerRuntimes: string[];
}
interface DoctorModule {
  runDoctor(args: { reviewer?: string; expectVersion?: string }, dependencies?: { env?: NodeJS.ProcessEnv; readHome?: () => string; nodeVersion?: string; tempParent?: string }): { exitCode: number; result: ReadinessResult };
}
const doctorModuleUrl = new URL("../src/doctor.ts", import.meta.url).href;
const doctorModule = (await import(doctorModuleUrl).catch(() => null)) as DoctorModule | null;

// Preparation results are not run results, so they stay out of the
// reviewerInvocation sweep.
function runPrepare(args: string[], options: { script?: boolean } = {}): { status: number | null; json: Record<string, unknown> | null; stderr: string } {
  const result = spawnSync(process.execPath, [options.script ? prepareScript : cli, ...args], { cwd: work, encoding: "utf8" });
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(result.stdout) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: result.status, json, stderr: result.stderr };
}

function sourceState(dir: string): unknown {
  return {
    head: git(dir, ["rev-parse", "HEAD"]),
    branch: git(dir, ["symbolic-ref", "-q", "HEAD"]),
    status: git(dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"]),
    index: readFileSync(path.join(dir, ".git", "index")).toString("base64")
  };
}

function marked(label: string, subject: { dir: string; base: string; candidate: string } = repo, extraCommand = ""): Marked {
  const marker = path.join(work, `marker-${label}`);
  const command = `printf ran > '${marker}'${extraCommand.length > 0 ? ` && ${extraCommand}` : ""}`;
  return {
    intent: { ...intent, repo: subject.dir, base: subject.base, candidate: subject.candidate, checks: [{ command: "cat a.txt" }, { command }] },
    marker
  };
}

// A preflight failure: declared checks never ran, nothing was prepared or
// persisted, and the critic was never invoked.
function assertBeforeChecks(outcome: CycleOutcome | Record<string, unknown>, subject: Marked, label: string): void {
  assert.equal(existsSync(subject.marker), false, `${label}: declared checks must not execute after a preflight failure`);
  assert.equal(outcome.reviewerInvocation, "not-invoked", `${label}: every preflight failure is not-invoked`);
  assert.equal(outcome.prepared, false, `${label}: nothing was prepared`);
  assert.equal(outcome.packetPath, undefined, `${label}: no packet is written`);
  assert.equal(outcome.packetSha256, undefined, `${label}: no packet identity is fabricated`);
  assert.equal(outcome.receipt, undefined, `${label}: no receipt is fabricated`);
  assert.equal(outcome.receiptPath, undefined, `${label}: no receipt path`);
}

// A live preflight stop is an operational failure: no route, its cause in
// `problem`, the existing exit code.
function assertStoppedBeforeChecks(outcome: CycleOutcome | Record<string, unknown>, subject: Marked, problem: string, label: string): void {
  assertOperational(outcome, problem, label);
  assertBeforeChecks(outcome, subject, label);
}

// A prepare-only preflight stop: the same stop and exit code as a live run,
// but no route, since prepare-only derives none (integration protocol,
// "Prepare-only").
function assertPrepareOnlyStopBeforeChecks(outcome: CycleOutcome | Record<string, unknown>, subject: Marked, problem: string, label: string): void {
  assert.equal(outcome.route, null, `${label}: prepare-only derives no route: ${JSON.stringify(outcome)}`);
  assert.equal(outcome.routeReason, undefined, `${label}: no routeReason without a route`);
  assert.equal(outcome.problem, problem, `${label}: problem`);
  assert.equal(outcome.prepareOnly, true, `${label}: prepareOnly`);
  assert.equal(outcome.exitCode, 21, `${label}: exit code`);
  assertBeforeChecks(outcome, subject, label);
}

function countingResolver(resolution: RuntimeResolution): { resolve: () => RuntimeResolution; calls: () => number } {
  let calls = 0;
  return { resolve: () => { calls += 1; return resolution; }, calls: () => calls };
}

// The handoff module is loaded by name, as the preparation module is, so
// that before it exists only the H cases fail.
type Supplied = { ok: true; value: unknown } | { ok: false; problem: string; detail?: string };
interface HandoffInput {
  scope: string;
  preparation?: Supplied;
  runResult?: Supplied;
  packetPath?: string;
  receiptPath?: string;
}
// The result is JSON; the cases read it loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type HandoffResult = Record<string, any>;
interface HandoffModule {
  assembleHandoff(input: HandoffInput): { exitCode: number; result: HandoffResult };
}
const handoffModuleUrl = new URL("../src/handoff.ts", import.meta.url).href;
const handoffModule = (await import(handoffModuleUrl).catch(() => null)) as HandoffModule | null;

// Every handoff result this file observes, swept by H18 for the authority
// boundary.
const handoffs: HandoffResult[] = [];

function supplied(value: unknown): Supplied {
  return { ok: true, value: JSON.parse(JSON.stringify(value)) as unknown };
}

function handoff(input: HandoffInput): { exitCode: number; result: HandoffResult } {
  assert.ok(handoffModule, "the handoff logic is importable from src/handoff.ts");
  const outcome = handoffModule.assembleHandoff(input);
  handoffs.push(outcome.result);
  return outcome;
}

function runHandoffCli(args: string[], env: NodeJS.ProcessEnv = process.env): { status: number | null; json: HandoffResult | null; stderr: string } {
  const result = spawnSync(process.execPath, [cli, "handoff", ...args], { cwd: work, encoding: "utf8", env });
  let json: HandoffResult | null = null;
  try {
    json = JSON.parse(result.stdout) as HandoffResult;
    handoffs.push(json);
  } catch {
    json = null;
  }
  return { status: result.status, json, stderr: result.stderr };
}

let handoffFileCounter = 0;
function jsonFile(label: string, value: unknown): string {
  handoffFileCounter += 1;
  const file = path.join(work, `h-${label}-${handoffFileCounter}.json`);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

// A successful TORTURE preparation of a committed candidate. `distinct`
// adds a commit so the subject's commits differ from every other
// buildRepo() made in the same second.
function preparedSubject(dependencies: { kernelVersionReader?: () => string } = {}, distinct = false): Record<string, unknown> {
  assert.ok(prepareModule, "the preparation logic is importable");
  const source = buildRepo();
  if (distinct) {
    writeFileSync(path.join(source.dir, "a.txt"), "three\n");
    git(source.dir, ["-c", "user.email=t@conformance", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-am", "distinct"]);
    source.base = source.candidate;
    source.candidate = git(source.dir, ["rev-parse", "HEAD"]);
  }
  const outcome = (prepareModule.prepareSubject as (request: unknown, dependencies?: unknown) => { exitCode: number; result: Record<string, unknown> })(
    { source: source.dir, base: source.base, candidate: source.candidate, tempParent: mkdtempSync(path.join(work, "h-parent-")) },
    dependencies
  );
  assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
  return outcome.result;
}

function intentFor(preparation: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...intent,
    repo: preparation.repo,
    base: preparation.base,
    candidate: preparation.candidate,
    omittedEvidence: [...(preparation.omittedEvidence as string[])],
    ...overrides
  };
}

type ReviewStatus = "APPROVED" | "LOOP" | "BLOCKED" | "ESCALATE";

// A judgment the validator admits for each status, so the route is the
// status.
function judgmentFor(status: ReviewStatus, request: CriticRequest): CriticJudgment {
  const approving = approvingJudgment(request) as Record<string, unknown>;
  if (status === "APPROVED") return approving as unknown as CriticJudgment;
  return {
    ...approving,
    status,
    findings: [{
      severity: "major",
      faultDomain: status === "ESCALATE" ? "SPEC_AMBIGUITY" : status === "BLOCKED" ? "EVIDENCE_GAP" : "IMPLEMENTATION_DEFECT",
      confidence: "HIGH",
      issue: `a ${status} finding`,
      evidence: "the packet diff",
      requiredAction: "act on the finding",
      requiredEvidence: "new evidence",
      suggestedResolution: "resolve the finding"
    }],
    criticRouting: { returnTo: status === "ESCALATE" ? "Human" : "Worker", reason: `${status} for the handoff cases` }
  } as unknown as CriticJudgment;
}

function judging(status: ReviewStatus): () => RuntimeResolution {
  return admitted(stubRuntime({ extractJudgment: (_result, request) => ({ judgment: judgmentFor(status, request), outputBounded: "", usage: null }) }));
}

// One review cycle (stub reviewer, no external critic) on a prepared
// subject, returning the run result exactly as the CLI prints it.
function reviewed(preparation: Record<string, unknown>, status: ReviewStatus | "prepare-only", options: Partial<CycleOptions> = {}): { outcome: CycleOutcome; run: Record<string, unknown> } {
  const outcome = cycle({
    intent: intentFor(preparation),
    ...(status === "prepare-only" ? { prepareOnly: true } : { resolveRuntime: judging(status) }),
    ...options
  });
  return { outcome, run: JSON.parse(JSON.stringify(buildRunCommandOutput(outcome))) as Record<string, unknown> };
}

function assertReason(result: HandoffResult, reason: string, label: string): void {
  assert.ok((result.lifecycle?.reasons as string[] | undefined)?.includes(reason), `${label}: lifecycle reasons include ${reason}: ${JSON.stringify(result.lifecycle)}`);
}

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((entry) => hasKey(entry, key));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(([name, entry]) => name === key || hasKey(entry, key));
  }
  return false;
}

// The cleanup module is loaded by name, as the preparation and handoff
// modules are, so that before it exists only the C cases fail. Every
// cleanup here sees an isolated TORTURE_HOME, never the real home.
interface CleanupModule {
  cleanupSubject(input: { preparation: Supplied }, dependencies?: { env?: NodeJS.ProcessEnv; currentUid?: () => number | null }): { exitCode: number; result: HandoffResult };
}
const cleanupModuleUrl = new URL("../src/cleanup-subject.ts", import.meta.url).href;
const cleanupModule = (await import(cleanupModuleUrl).catch(() => null)) as CleanupModule | null;
const cleanupHome = path.join(work, "c-torture-home");
// The first bytes of every .DS_Store macOS Finder writes: version 1, "Bud1".
const FINDER_HEADER = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31]);

function cleanup(preparation: unknown, dependencies: { env?: NodeJS.ProcessEnv; currentUid?: () => number | null } = {}): { exitCode: number; result: HandoffResult } {
  assert.ok(cleanupModule, "the cleanup logic is importable from src/cleanup-subject.ts");
  return cleanupModule.cleanupSubject({ preparation: supplied(preparation) }, { env: envWith({ TORTURE_HOME: cleanupHome }), ...dependencies });
}

function runCleanupCli(args: string[], env: NodeJS.ProcessEnv = envWith({ TORTURE_HOME: cleanupHome })): { status: number | null; stdout: string; json: HandoffResult | null; stderr: string } {
  const result = spawnSync(process.execPath, [cli, "cleanup-subject", ...args], { cwd: work, encoding: "utf8", env });
  let json: HandoffResult | null = null;
  try {
    json = JSON.parse(result.stdout) as HandoffResult;
  } catch {
    json = null;
  }
  return { status: result.status, stdout: result.stdout, json, stderr: result.stderr };
}

// Everything under a path, symlinks as their targets and files by content,
// so "intact" means byte-for-byte unchanged.
function snapshot(target: string): string[] {
  const entries: string[] = [];
  const walk = (current: string, relative: string): void => {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) {
      entries.push(`${relative} -> ${readlinkSync(current)}`);
    } else if (stat.isDirectory()) {
      entries.push(`${relative}/`);
      for (const name of readdirSync(current).sort()) walk(path.join(current, name), relative === "" ? name : `${relative}/${name}`);
    } else {
      entries.push(`${relative} ${readFileSync(current).toString("base64")}`);
    }
  };
  walk(target, "");
  return entries;
}

function assertRefused(outcome: { exitCode: number; result: HandoffResult }, problem: string, label: string): void {
  assert.equal(outcome.result.cleanup, "refused", `${label}: ${JSON.stringify(outcome.result)}`);
  assert.equal(outcome.result.problem, problem, `${label}: ${JSON.stringify(outcome.result)}`);
  assert.equal(outcome.exitCode, 21, `${label}: exit code`);
  assert.equal(outcome.result.exitCode, 21, `${label}: reported exit code`);
}

function assertRemoved(outcome: { exitCode: number; result: HandoffResult }, preparation: Record<string, unknown>, label: string): void {
  assert.equal(outcome.result.cleanup, "removed", `${label}: ${JSON.stringify(outcome.result)}`);
  assert.equal(outcome.exitCode, 0, `${label}: exit code`);
  assert.equal(existsSync(preparation.temp as string), false, `${label}: the subject root is gone`);
}

// A preparation of a committed candidate under a chosen temporary parent.
function preparedIn(parent: string): Record<string, unknown> {
  assert.ok(prepareModule, "the preparation logic is importable");
  const source = buildRepo();
  const outcome = prepareModule.prepareSubject({ source: source.dir, base: source.base, candidate: source.candidate, tempParent: parent });
  assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
  return outcome.result;
}

function rewriteMarker(preparation: Record<string, unknown>, changes: Record<string, unknown>): void {
  const marker = (preparation.ownership as { marker: string }).marker;
  writeFileSync(marker, `${JSON.stringify({ ...JSON.parse(readFileSync(marker, "utf8")) as Record<string, unknown>, ...changes })}\n`);
}

// A preparation result and a matching marker for a directory preparation
// did not create, so a case can isolate one location check: every
// ownership value matches, only where the root is differs.
function forgeOwned(rootDir: string, sourceDir: string, from: Record<string, unknown> = preparedSubject()): Record<string, unknown> {
  const rootPath = realpathSync(rootDir);
  const ownership = { marker: path.join(rootPath, "torture-ownership.json"), token: "c".repeat(64), root: rootPath };
  writeFileSync(ownership.marker, `${JSON.stringify({ kind: "torture-prepared-subject", preparationId: from.preparationId, token: ownership.token, root: rootPath, source: sourceDir, kernelVersion: from.kernelVersion, createdAt: new Date().toISOString() })}\n`, { mode: 0o600 });
  return { ...from, temp: rootPath, repo: path.join(rootPath, "repo"), source: sourceDir, ownership };
}

function withOwnership(preparation: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  return { ...preparation, ownership: { ...(preparation.ownership as Record<string, unknown>), ...changes } };
}

// The L cases compose the whole lifecycle. Each lifecycle has its own
// source, preparation, prepared subject, intent, TORTURE_HOME (so its own
// default artifact root and run directory), handoff and cleanup; nothing is
// shared between lifecycles. The public commands run with a
// marker-writing claude and codex first on PATH, so any external critic
// call is observable.
const lifecycleBin = mkdtempSync(path.join(work, "l-bin-"));
const lifecycleCriticMarker = path.join(work, "l-critic-ran");
for (const name of ["claude", "codex"]) {
  writeFileSync(path.join(lifecycleBin, name), `#!/bin/sh\nprintf ran >> '${lifecycleCriticMarker}'\n`, { mode: 0o755 });
}

interface Counts {
  resolutions: number;
  invokes: number;
}

interface Lifecycle {
  label: string;
  source: string;
  preparation: Record<string, unknown>;
  preparationFile: string;
  intent: Record<string, unknown>;
  intentFile: string;
  home: string;
  sibling: Record<string, unknown>;
  counts: Counts;
  assertSourceUnchanged(stage: string): void;
}

// Everything a caller could lose in the source: working-file bytes, HEAD,
// branch, refs, stash, status and index.
function sourceFingerprint(dir: string): string {
  return JSON.stringify({
    state: sourceState(dir),
    refs: git(dir, ["for-each-ref"]),
    stash: git(dir, ["stash", "list"]),
    files: snapshot(dir).filter((entry) => !entry.startsWith(".git/"))
  });
}

// A simple source: a committed base and uncommitted current work (a
// tracked edit and an untracked file). With `submodule`, the current work
// also dirties a submodule, which preparation must report as an omission.
function lifecycleSource(submodule: boolean): { dir: string; base: string } {
  if (!submodule) {
    const source = buildRepo();
    writeFileSync(path.join(source.dir, "a.txt"), "three\n");
    writeFileSync(path.join(source.dir, "notes.txt"), "untracked current work\n");
    return { dir: source.dir, base: source.candidate };
  }
  const sub = buildRepo();
  const dir = mkdtempSync(path.join(work, "l-super-"));
  git(dir, ["init", "-q"]);
  writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, ["add", "a.txt"]);
  git(dir, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.dir, "sub"]);
  git(dir, ["-c", "user.email=t@conformance", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "super"]);
  const base = git(dir, ["rev-parse", "HEAD"]);
  writeFileSync(path.join(dir, "a.txt"), "three\n");
  writeFileSync(path.join(dir, "notes.txt"), "untracked current work\n");
  writeFileSync(path.join(dir, "sub", "nested.txt"), "dirty nested\n");
  return { dir, base };
}

// Stages 1-4: select the source, prepare it, apply the caller's scope gate
// and establish intent outside the source and the prepared subject.
function startLifecycle(label: string, options: { submodule?: boolean } = {}): Lifecycle {
  assert.ok(prepareModule, "the preparation logic is importable");
  const source = lifecycleSource(options.submodule === true);
  const before = sourceFingerprint(source.dir);
  const assertSourceUnchanged = (stage: string): void => {
    assert.equal(sourceFingerprint(source.dir), before, `${label}: the source is unchanged after ${stage}`);
  };
  const parent = mkdtempSync(path.join(work, `l-parent-`));
  const other = buildRepo();
  const sibling = prepareModule.prepareSubject({ source: other.dir, base: other.base, candidate: other.candidate, tempParent: parent });
  assert.equal(sibling.exitCode, 0, JSON.stringify(sibling.result));
  const prepared = prepareModule.prepareSubject({ source: source.dir, base: source.base, current: true, tempParent: parent });
  assert.equal(prepared.exitCode, 0, `${label}: ${JSON.stringify(prepared.result)}`);
  const preparation = prepared.result;
  assertSourceUnchanged("preparation");

  // The scope gate is the caller's: the subject is the requested one and
  // every reported omission is carried into intent verbatim.
  assert.equal(preparation.prepared, true, `${label}: the scope gate needs a prepared subject`);
  assert.equal(preparation.base, source.base, `${label}: the prepared base is the requested base`);
  assert.equal(preparation.source, realpathSync(source.dir), `${label}: the prepared source is the requested source`);
  assert.match(String(preparation.candidate), /^[0-9a-f]{40}$/, `${label}: the candidate is a full commit`);
  const omitted = preparation.omittedEvidence as string[];
  if (options.submodule === true) assert.ok(omitted.length > 0, `${label}: preparation reports the submodule omission`);
  assertSourceUnchanged("the scope gate");
  const intentValue = intentFor(preparation, {
    mission: "Change a.txt to three and keep the notes.",
    callerRequest: "Change a.txt to three and keep the notes.",
    acceptanceCriteria: ["a.txt reads three"]
  });
  assert.deepEqual(intentValue.omittedEvidence, omitted, `${label}: every reported omission reaches intent`);
  const preparationFile = jsonFile(`${label}-preparation`, preparation);
  const intentFile = jsonFile(`${label}-intent`, intentValue);
  for (const file of [preparationFile, intentFile]) {
    assert.ok(!isWithin(file, preparation.temp as string) && !isWithin(file, source.dir), `${label}: ${path.basename(file)} is outside the subject and the source`);
  }
  assertSourceUnchanged("intent");
  return {
    label,
    source: source.dir,
    preparation,
    preparationFile,
    intent: intentValue,
    intentFile,
    home: mkdtempSync(path.join(work, "l-home-")),
    sibling: sibling.result,
    counts: { resolutions: 0, invokes: 0 },
    assertSourceUnchanged
  };
}

// A stub reviewer whose resolution and invoke boundary are counted. The
// override's invoke runs inside the count, throw included.
function countedResolver(lifecycle: Lifecycle, overrides: Partial<ReviewerRuntimePort>, resolution?: RuntimeResolution): () => RuntimeResolution {
  const inner = overrides.invoke ?? (() => completed());
  const runtime = stubRuntime({
    ...overrides,
    invoke: (request, invocation) => {
      lifecycle.counts.invokes += 1;
      return inner(request, invocation);
    }
  });
  return () => {
    lifecycle.counts.resolutions += 1;
    return resolution ?? { ok: true, runtime, probes: [runtime.probe()] };
  };
}

function judgedBy(judge: (request: CriticRequest) => unknown): Partial<ReviewerRuntimePort> {
  return { extractJudgment: (_result, request) => ({ judgment: judge(request) as CriticJudgment, outputBounded: "", usage: null }) };
}

// An ESCALATE with no finding: a human-owned specification decision,
// carried by an ambiguous worker claim and routed to Human.
const ESCALATION_REASON = "whether the notes belong in this change is the owner's specification decision";
function escalatingJudgment(request: CriticRequest): unknown {
  return {
    ...(approvingJudgment(request) as Record<string, unknown>),
    status: "ESCALATE",
    findings: [],
    unsupportedOrAmbiguousClaims: [{ claim: "Changed a.txt", status: "AMBIGUOUS", requiredResolution: "the owner decides the intended scope" }],
    criticRouting: { returnTo: "Human", reason: ESCALATION_REASON }
  };
}

// Stage 5: one review cycle on the prepared subject, artifacts in the
// lifecycle's own default root. Returns the result exactly as run prints it,
// saved to a file as a caller would keep it.
function runLifecycle(lifecycle: Lifecycle, options: Partial<CycleOptions>): { outcome: CycleOutcome; run: Record<string, unknown>; runFile: string } {
  const outcome = withEnv("TORTURE_HOME", lifecycle.home, () => record(runCycle({
    intent: lifecycle.intent,
    snapshotReader: createGitSnapshotReader(),
    reviewerName: "stub",
    ...options
  })));
  const run = JSON.parse(JSON.stringify(buildRunCommandOutput(outcome))) as Record<string, unknown>;
  lifecycle.assertSourceUnchanged("the review cycle");
  return { outcome, run, runFile: jsonFile(`${lifecycle.label}-run`, run) };
}

function lifecycleCli(lifecycle: Lifecycle, args: string[]): { status: number | null; json: HandoffResult } {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: work,
    encoding: "utf8",
    env: { ...envWith({ TORTURE_HOME: lifecycle.home }), PATH: `${lifecycleBin}${path.delimiter}${process.env.PATH ?? ""}` }
  });
  let json: HandoffResult;
  try {
    json = JSON.parse(result.stdout) as HandoffResult;
  } catch {
    assert.fail(`${lifecycle.label}: ${args[0]} must print a structured result (status ${result.status}): ${result.stdout}${result.stderr}`);
  }
  if (args[0] === "handoff") handoffs.push(json);
  lifecycle.assertSourceUnchanged(args[0] as string);
  assert.equal(existsSync(lifecycleCriticMarker), false, `${lifecycle.label}: ${args[0]} invoked no external critic`);
  return { status: result.status, json };
}

// Stage 6: the verifier through the public command.
function verifyLifecycle(lifecycle: Lifecycle, receiptPath: string): { status: number | null; json: HandoffResult } {
  return lifecycleCli(lifecycle, ["verify", "--receipt", receiptPath]);
}

// Stage 7: the handoff through the public command, from what the caller kept.
function handOffLifecycle(lifecycle: Lifecycle, runFile: string, scope = "accepted"): { status: number | null; json: HandoffResult } {
  return lifecycleCli(lifecycle, ["handoff", "--scope", scope, "--preparation", lifecycle.preparationFile, "--run-result", runFile]);
}

// Stage 8: owned disposal through the public command. It removes the
// subject and nothing else: the sibling subject and the run directory, if
// any, are byte-identical afterwards.
function cleanUpLifecycle(lifecycle: Lifecycle, runDir?: string): HandoffResult {
  const sibling = snapshot(lifecycle.sibling.temp as string);
  const artifacts = runDir === undefined ? null : snapshot(runDir);
  const { status, json } = lifecycleCli(lifecycle, ["cleanup-subject", "--preparation", lifecycle.preparationFile]);
  assert.equal(status, 0, `${lifecycle.label}: cleanup ${JSON.stringify(json)}`);
  assert.equal(json.cleanup, "removed", `${lifecycle.label}: cleanup ${JSON.stringify(json)}`);
  assert.equal(existsSync(lifecycle.preparation.temp as string), false, `${lifecycle.label}: the prepared subject is gone`);
  assert.deepEqual(snapshot(lifecycle.sibling.temp as string), sibling, `${lifecycle.label}: the sibling subject is intact`);
  if (runDir !== undefined) assert.deepEqual(snapshot(runDir), artifacts, `${lifecycle.label}: the run directory is intact`);
  return json;
}

function verificationRules(result: HandoffResult): string[] {
  return ((result.violations ?? []) as Array<{ rule: string }>).map((entry) => entry.rule);
}

// A route-bearing lifecycle whose receipt persisted: verify, hand off
// (verified), clean up, and verify again from the surviving artifacts.
// Returns both handoffs for route-specific checks.
function completeVerifiedLifecycle(lifecycle: Lifecycle, run: Record<string, unknown>, runFile: string, invocation: string): { before: HandoffResult; after: HandoffResult } {
  const receiptPath = run.receiptPath as string;
  const verified = verifyLifecycle(lifecycle, receiptPath);
  assert.equal(verified.status, 0, `${lifecycle.label}: verify ${JSON.stringify(verified.json)}`);
  assert.equal(verified.json.verified, true);
  const before = handOffLifecycle(lifecycle, runFile);
  assert.equal(before.status, 0, `${lifecycle.label}: handoff ${JSON.stringify(before.json.lifecycle)}`);
  assert.equal(before.json.lifecycle.state, "verified", `${lifecycle.label}: ${JSON.stringify(before.json.lifecycle)}`);
  assert.equal(before.json.verification.state, "verified", `${lifecycle.label}: the handoff agrees with verify`);
  assert.deepEqual(before.json.verification.violations, verified.json.violations, `${lifecycle.label}: the handoff and verify report the same violations`);
  assert.equal(before.json.review.route, run.route);
  assert.equal(before.json.review.routeSource, "receipt");
  assert.equal(before.json.invocation.state, invocation);
  assert.equal(before.json.preparation.continuity, "verified");
  assert.equal(before.json.remainingState.preparedSubject.present, true, `${lifecycle.label}: the subject remains until cleanup`);
  assert.deepEqual(before.json.authority.granted, [], `${lifecycle.label}: nothing is granted`);
  cleanUpLifecycle(lifecycle, path.dirname(receiptPath));
  const again = verifyLifecycle(lifecycle, receiptPath);
  assert.equal(again.status, 0, `${lifecycle.label}: the receipt still verifies after cleanup: ${JSON.stringify(again.json)}`);
  // A handoff after cleanup can no longer cross-check the subject's own
  // record: unverified, never verified, and the route is unchanged.
  const after = handOffLifecycle(lifecycle, runFile);
  assert.equal(after.status, 0);
  assert.equal(after.json.lifecycle.state, "unverified");
  assert.deepEqual(after.json.lifecycle.reasons, ["preparation-subject-record-unavailable"]);
  assert.equal(after.json.review.route, run.route, `${lifecycle.label}: the route survives cleanup`);
  assert.equal(after.json.verification.receiptId, before.json.verification.receiptId);
  return { before: before.json, after: after.json };
}

const cases: Record<string, () => void> = {
  // R1, I8: an unreadable intent file is an input failure, not BLOCKED.
  "R1 unreadable intent is operational": () => {
    const { status, json } = runCli(["run", "--intent", path.join(work, "missing-intent.json"), "--reviewer", "no-such-reviewer"]);
    assertOperational(json, "file-unreadable", "R1");
    assert.equal(status, 21);
    const unparseable = path.join(work, "unparseable-intent.json");
    writeFileSync(unparseable, "{ not json\n");
    const second = runCli(["run", "--intent", unparseable, "--reviewer", "no-such-reviewer"]);
    assertOperational(second.json, "file-unparseable", "R1 unparseable");
    assert.equal(second.status, 21);
  },

  // R2, I8: an invalid intent is an input failure, not BLOCKED.
  "R2 invalid intent is operational": () => {
    const outcome = cycle({ intent: { intentVersion: "2" } });
    assertOperational(outcome, "invalid-intent", "R2");
    assert.ok(Array.isArray(outcome.violations) && outcome.violations.length > 0, "R2: the intent violations are reported");
    const badIntent = path.join(work, "bad-intent.json");
    writeFileSync(badIntent, "{}\n");
    const { status, json } = runCli(["run", "--intent", badIntent, "--reviewer", "no-such-reviewer"]);
    assertOperational(json, "invalid-intent", "R2 via CLI");
    assert.equal(status, 21);
  },

  // R3, I8: an invalid packet budget from the environment is configuration.
  "R3 invalid budget configuration is operational": () => {
    const outcome = withEnv("TORTURE_MAX_PACKET_BYTES", "abc", () => cycle({}));
    assertOperational(outcome, "invalid-budget-limit", "R3");
  },

  // R4, I8: an invalid reviewer timeout from the environment is
  // configuration. It is found in preflight, so neither a packet nor a
  // BLOCKED skip receipt exists (P2 proves the ordering).
  "R4 invalid timeout configuration is operational, no fabricated receipt": () => {
    const outcome = withEnv("TORTURE_REVIEWER_TIMEOUT_MS", "abc", () => cycle({}));
    assertOperational(outcome, "invalid-reviewer-timeout", "R4");
    assert.equal(outcome.packetPath, undefined, "R4: no packet is written");
  },

  // K1, I8: a kernel that cannot state its own version is a configuration
  // failure of the installation.
  "K1 kernel version unavailable is operational": () => {
    const outcome = cycle({ kernelVersionReader: () => { throw new Error("no version"); } });
    assertOperational(outcome, "kernel-version-unavailable", "K1");
  },

  // I8: a stop before the critic boundary derives no route. Admission,
  // range, workspace and evidence stops are operational failures.
  "Admission, workspace and evidence stops are operational failures, never routes": () => {
    const noReviewer = cycle({ resolveRuntime: () => ({ ok: false, problem: "no-admitted-reviewer", probes: [] }) });
    assertOperational(noReviewer, "no-admitted-reviewer", "admission");
    const badRange = cycle({ intent: { ...intent, base: "0".repeat(40) } });
    assertOperational(badRange, "invalid-range", "range");
  },

  // R5, I7: a throw before runtime.invoke is entered means the critic was
  // definitely not invoked.
  "R5 buildInvocation failure is not-invoked": () => {
    const outcome = cycle({ resolveRuntime: admitted(stubRuntime({ buildInvocation: () => { throw new Error("build failed"); } })) });
    assert.equal(outcome.reviewerInvocation, "not-invoked");
    assert.equal(outcome.route, "BLOCKED");
    const isolation = cycle({ resolveRuntime: admitted(stubRuntime({ isolationEvidence: () => { throw new Error("isolation failed"); } })) });
    assert.equal(isolation.reviewerInvocation, "not-invoked");
    assert.equal(isolation.route, "BLOCKED");
  },

  // R6, I7: a throw from inside runtime.invoke leaves the external
  // execution state unknown. It must be distinguishable from R5.
  "R6 invoke throw is indeterminate": () => {
    const outcome = cycle({ resolveRuntime: admitted(stubRuntime({ invoke: () => { throw new Error("invoke failed"); } })) });
    assert.equal(outcome.reviewerInvocation, "indeterminate");
  },

  // I7: once invoke returns a classified result the boundary was crossed,
  // whatever the result says. spawn-failed does not restore retry authority.
  "Classified invoke results are invoked": () => {
    const spawnFailed = cycle({
      resolveRuntime: admitted(stubRuntime({
        invoke: () => ({ status: "failed", failureReason: "spawn-failed", exitStatus: null, signal: null, errorCode: "ENOENT", stdout: "", stderr: "" })
      }))
    });
    assert.equal(spawnFailed.route, "BLOCKED");
    assert.equal(spawnFailed.routeReason, "reviewer-spawn-failed");
    assert.equal(spawnFailed.reviewerInvocation, "invoked");
    const done = cycle({});
    assert.equal(done.reviewerInvocation, "invoked");
    const extractThrows = cycle({ resolveRuntime: admitted(stubRuntime({ extractJudgment: () => { throw new Error("extract failed"); } })) });
    assert.equal(extractThrows.reviewerInvocation, "invoked");
  },

  // Prepare-only is not a review: no route, no invocation.
  "Prepare-only invokes nothing": () => {
    const outcome = cycle({ prepareOnly: true });
    assert.equal(outcome.route, null);
    assert.equal(outcome.prepareOnly, true);
    assert.equal(outcome.reviewerInvocation, "not-invoked");
  },

  // R7: a recoverable unexpected exception still yields a bounded structured
  // result with the invocation state known at the time.
  "R7 recoverable unexpected exceptions are bounded internal-error results": () => {
    const throwingReader: SnapshotReaderPort = {
      ...createGitSnapshotReader(),
      readEvidence: () => { throw new Error(`evidence exploded\n${"x".repeat(1000)}`); }
    };
    const outcome = cycle({ snapshotReader: throwingReader });
    assert.equal(outcome.route, null);
    assert.equal(outcome.problem, "internal-error");
    assert.equal(outcome.reviewerInvocation, "not-invoked");
    assert.equal(outcome.exitCode, 1, "an unexpected exception keeps exit 1");
    assert.ok(typeof outcome.detail === "string" && outcome.detail.length <= 200 && !outcome.detail.includes("\n"), "detail is bounded to one short line");

    const lateThrow = cycle({
      snapshotReader: { ...createGitSnapshotReader(), observeWorkspace: observeThenThrow() }
    });
    assert.equal(lateThrow.problem, "internal-error");
    assert.equal(lateThrow.reviewerInvocation, "invoked", "an exception after a classified invoke result keeps the invoked state");

    // Through the CLI: an unusable temporary directory used to crash with a
    // stack trace and no JSON. Prepare-only reaches evidence capture without
    // depending on whether a reviewer is installed on this host.
    const { status, json } = runCli(["run", "--intent", writeIntentFile(), "--prepare-only", "--out", path.join(work, "cli-runs")], { ...process.env, TMPDIR: path.join(work, "no-such-tmp") });
    assert.equal(json.problem, "internal-error");
    assert.equal(json.reviewerInvocation, "not-invoked");
    assert.equal(status, 1);
  },

  // I8, I9: a recoverable exception after deriveRoute keeps the review
  // outcome already established, but the result stays non-actionable:
  // no receipt was built or persisted, so nothing durable verifies.
  "R8 internal-error after route derivation preserves the route": () => {
    let nowCalls = 0;
    const outcome = cycle({
      resolveRuntime: admitted(stubRuntime({ extractJudgment: (_result, request) => ({ judgment: approvingJudgment(request) as CriticJudgment, outputBounded: "", usage: null }) })),
      // First call stamps the packet; the second, receipt construction after
      // deriveRoute, throws.
      now: () => {
        nowCalls += 1;
        if (nowCalls > 1) throw new Error("clock failed after route derivation");
        return "2026-10-03T00:00:00.000Z";
      }
    });
    assert.equal(outcome.route, "APPROVED", "the derived route is preserved");
    assert.equal(outcome.routeReason, "valid-judgment", "the derived reason is preserved");
    assert.equal(outcome.reviewerInvocation, "invoked");
    assert.equal(outcome.problem, "internal-error");
    assert.notEqual(outcome.exitCode, 0, "an unpersisted, unverified approval is not actionable");
    assert.equal(outcome.receipt, undefined, "no receipt was constructed");
    assert.equal(outcome.receiptPath, undefined);
    assert.equal(outcome.receiptPersistence, undefined);
    assert.deepEqual(receiptFiles(outcome), [], "no receipt on disk");
    assert.ok(outcome.packetPath !== undefined && existsSync(outcome.packetPath), "the persisted packet is still reported");
  },

  // R9, prepare-only (docs/integration-protocol.md "Prepare-only"): a
  // prepare-only operation derives no route and must not be handed off as
  // though a review occurred; handoff tells them apart by the run result's
  // prepareOnly. So every structured result of a prepare-only run says it
  // was one and carries no route, whether it stops or succeeds; success is
  // prepared with exit 0. A live run with the same stop says it was not,
  // and derives no route either: the stop precedes the critic boundary.
  "R9 every prepare-only run result says it was prepare-only and derives no route, stops included": () => {
    const dirty = buildRepo();
    writeFileSync(path.join(dirty.dir, "stray.txt"), "dirty\n");
    const throwingReader: SnapshotReaderPort = {
      ...createGitSnapshotReader(),
      readEvidence: () => { throw new Error("evidence exploded"); }
    };
    const stops: Array<[string, Partial<CycleOptions>, () => void]> = [
      ["invalid-intent", { intent: { ...intent, mission: 7 } }, () => undefined],
      ["invalid-budget-limit", {}, () => undefined],
      ["invalid-range", { intent: { ...intent, candidate: "0".repeat(40) } }, () => undefined],
      ["workspace-not-clean", { intent: { ...intent, repo: dirty.dir, base: dirty.base, candidate: dirty.candidate } }, () => undefined],
      ["packet-over-budget", { maxPacketBytes: 10 }, () => undefined],
      ["internal-error", { snapshotReader: throwingReader }, () => undefined]
    ];
    for (const [problem, options] of stops) {
      for (const prepareOnly of [true, false]) {
        const tag = `R9 ${problem}${prepareOnly ? " prepare-only" : " live"}`;
        const run = () => cycle({ ...options, prepareOnly });
        const outcome = problem === "invalid-budget-limit" ? withEnv("TORTURE_MAX_PACKET_BYTES", "abc", run) : run();
        assert.equal(outcome.problem, problem, `${tag}: ${JSON.stringify(outcome)}`);
        assert.equal(outcome.prepareOnly, prepareOnly, `${tag}: prepareOnly reports the requested mode`);
        assert.equal(outcome.prepared, false, `${tag}: a stop is not a successful preparation`);
        assert.notEqual(outcome.exitCode, 0, `${tag}: a stop never exits 0`);
        assert.equal(outcome.reviewerInvocation, "not-invoked", tag);
        assert.equal(outcome.route, null, `${tag}: a stop before the critic boundary derives no route in either mode`);
        assert.equal(outcome.routeReason, undefined, `${tag}: no routeReason without a route`);
        assert.equal(JSON.parse(JSON.stringify(buildRunCommandOutput(outcome))).prepareOnly, prepareOnly, `${tag}: the printed result carries it`);
      }
    }
    // Through the CLI: an unreadable intent file is refused before runCycle.
    const missing = path.join(work, "r9-missing-intent.json");
    const unreadable = runCli(["run", "--intent", missing, "--prepare-only"]);
    assertOperational(unreadable.json, "file-unreadable", "R9 CLI prepare-only");
    assert.equal(unreadable.json.prepareOnly, true, "R9 CLI: an unreadable intent under --prepare-only says prepare-only");
    const unreadableLive = runCli(["run", "--intent", missing, "--reviewer", "no-such-reviewer"]);
    assert.equal(unreadableLive.json.prepareOnly, false, "R9 CLI: the live counterpart does not");
    const dirtyCli = runCli(["run", "--intent", writeIntentFile({ ...intent, repo: dirty.dir, base: dirty.base, candidate: dirty.candidate }), "--prepare-only", "--out", path.join(work, "runs-r9-cli")]);
    assert.equal(dirtyCli.status, 21);
    assert.equal(dirtyCli.json.problem, "workspace-not-clean");
    assert.equal(dirtyCli.json.prepareOnly, true, "R9 CLI: a stopped prepare-only run says prepare-only");
    assert.equal(dirtyCli.json.route, null, "R9 CLI: and derives no route");
    // Success is still prepareOnly with prepared and exit 0.
    const succeeded = cycle({ prepareOnly: true });
    assert.equal(succeeded.prepareOnly, true);
    assert.equal(succeeded.prepared, true);
    assert.equal(succeeded.exitCode, 0);
  },

  // R10, I8 (docs/integration-protocol.md, operational failures): intent
  // admission refuses required content and check commands that are empty or
  // whitespace-only, live and prepare-only, before any evidence: no packet,
  // no receipt, no declared check executed. Whitespace is ECMAScript `\s`;
  // accepted values are recorded verbatim, never trimmed. Refusal is input
  // hygiene only: it does not make an accepted check meaningful.
  "R10 whitespace-only intent content is refused before evidence: no packet, no receipt, no check": () => {
    const blanks: Array<[string, Record<string, unknown>, string]> = [
      ["mission", { mission: " \t\n" }, "intent.schema.mission"],
      ["criterion", { acceptanceCriteria: ["a.txt reads two", " "] }, "intent.schema.acceptanceCriteria"],
      ["claim", { workerClaims: [" 　"] }, "intent.schema.workerClaims"],
      ["verbatim callerRequest", { callerRequest: " \n " }, "intent.schema.callerRequest"],
      ["harness callerRequest", { intentSource: "harness", callerRequest: " " }, "intent.schema.callerRequest"],
      ["check command", { checks: [{ command: " " }] }, "intent.schema.checks"],
      ["multi-line check command", { checks: [{ command: "\n\t" }] }, "intent.schema.checks"]
    ];
    for (const [label, change, rule] of blanks) {
      for (const prepareOnly of [false, true]) {
        const tag = `R10 blank ${label}${prepareOnly ? " prepare-only" : " live"}`;
        const subject = marked(`r10-${label.replace(/ /g, "-")}-${prepareOnly ? "prepare" : "live"}`);
        // The marker check stays declared after any blank command, so a
        // refusal that came after evidence would leave the marker behind.
        const checks = Array.isArray(change.checks) ? [...(change.checks as unknown[]), ...subject.intent.checks] : subject.intent.checks;
        const runsDir = path.join(work, `runs-r10-${label.replace(/ /g, "-")}-${prepareOnly ? "prepare" : "live"}`);
        const outcome = record(runCycle({
          intent: { ...subject.intent, ...change, checks },
          prepareOnly,
          snapshotReader: createGitSnapshotReader(),
          artifactStore: createFsArtifactStore({ baseDir: runsDir }),
          reviewerName: "stub",
          resolveRuntime: admitted(stubRuntime({}))
        }));
        assertOperational(outcome, "invalid-intent", tag);
        assert.equal(outcome.prepareOnly, prepareOnly, `${tag}: prepareOnly reports the requested mode`);
        assert.ok(outcome.violations?.some((entry) => entry.rule === rule), `${tag}: expected ${rule}, got ${JSON.stringify(outcome.violations)}`);
        assertBeforeChecks(outcome, subject, tag);
        assert.equal(existsSync(runsDir) && readdirSync(runsDir).length > 0, false, `${tag}: no run directory, packet or receipt on disk`);
      }
    }

    // Through the CLI, with an explicit --out that must stay empty.
    const viaCli = marked("r10-cli");
    const cliOut = path.join(work, "runs-r10-cli");
    const cliRun = runCli(["run", "--intent", writeIntentFile({ ...viaCli.intent, mission: "   " }), "--prepare-only", "--out", cliOut]);
    assert.equal(cliRun.status, 21, `R10 CLI: ${JSON.stringify(cliRun.json)}`);
    assertOperational(cliRun.json, "invalid-intent", "R10 CLI");
    assertBeforeChecks(cliRun.json, viaCli, "R10 CLI");
    assert.equal(existsSync(cliOut) && readdirSync(cliOut).length > 0, false, "R10 CLI: --out holds no packet or receipt");

    // Surrounding whitespace is not blank: the values are admitted and the
    // packet records them byte for byte.
    const padded = cycle({
      prepareOnly: true,
      intent: { ...intent, mission: "  Change a.txt to two.  ", acceptanceCriteria: ["\ta.txt reads two\n"], checks: [{ command: " cat a.txt " }] }
    });
    assert.equal(padded.prepared, true, `R10 padded: ${JSON.stringify(padded)}`);
    const paddedPacket = JSON.parse(readFileSync(padded.packetPath as string, "utf8")) as { mission: string; acceptanceCriteria: string[]; checkEvidence: Array<{ command: string; exitStatus: number }> };
    assert.equal(paddedPacket.mission, "  Change a.txt to two.  ", "R10 padded: the mission is recorded verbatim");
    assert.deepEqual(paddedPacket.acceptanceCriteria, ["\ta.txt reads two\n"], "R10 padded: criteria are recorded verbatim");
    assert.equal(paddedPacket.checkEvidence[0]?.command, " cat a.txt ", "R10 padded: the command is recorded verbatim");
    assert.equal(paddedPacket.checkEvidence[0]?.exitStatus, 0);

    // Backward compatibility: verify checks packet and receipt consistency,
    // not intent admission. A receipt frozen from the 0.2.0-rc.9 kernel,
    // which still admitted these blanks and approved them through a stub
    // critic, verifies unchanged, though its intent is now refused.
    const frozen = path.join(root, "fixtures", "receipt-compat", "v1.4", "blank-intent-content");
    const frozenPacket = JSON.parse(readFileSync(path.join(frozen, "packet.json"), "utf8")) as Record<string, unknown>;
    const frozenReceipt = JSON.parse(readFileSync(path.join(frozen, "receipt.json"), "utf8")) as Record<string, unknown>;
    assert.equal(frozenReceipt.kernelVersion, "0.2.0-rc.9", "R10 frozen: written by the pre-fix kernel");
    assert.equal(frozenReceipt.route, "APPROVED", "R10 frozen: the worst case an archive can hold");
    assert.equal(frozenPacket.mission, "   ", "R10 frozen: the fixture carries a blank mission");
    assert.deepEqual((frozenPacket.checkEvidence as Array<{ command: string }>).map((entry) => entry.command), [" "], "R10 frozen: and a blank check command");
    assert.deepEqual(verifyReceipt({ receipt: frozenReceipt, packet: frozenPacket }).violations, [], "R10 frozen: the old receipt still verifies");
    const verified = spawnSync(process.execPath, [cli, "verify", "--receipt", path.join(frozen, "receipt.json")], { cwd: work, encoding: "utf8" });
    assert.equal(verified.status, 0, `R10 frozen: torture verify exits 0: ${verified.stdout}${verified.stderr}`);
    assert.equal((JSON.parse(verified.stdout) as { verified: boolean }).verified, true);
    const reconstructed = {
      ...intent,
      mission: frozenPacket.mission,
      acceptanceCriteria: frozenPacket.acceptanceCriteria,
      callerRequest: frozenPacket.callerRequest,
      workerClaims: frozenPacket.workerClaims,
      checks: [{ command: " " }]
    };
    const refused = cycle({ prepareOnly: true, intent: reconstructed });
    assertOperational(refused, "invalid-intent", "R10 frozen intent, admitted again");
  },

  // D1: the default artifact root is a fixed durable location, not the
  // invocation directory. The same environment from two different working
  // directories lands in the same root and leaves both directories alone.
  "D1 default artifact root does not depend on the working directory": () => {
    const home = path.join(work, "torture-home-d1");
    const env = envWith({ TORTURE_HOME: home });
    const runs = path.join(home, "runs");
    for (const label of ["a", "b"]) {
      const cwd = mkdtempSync(path.join(work, `cwd-${label}-`));
      const { status, json } = runCli(["run", "--intent", writeIntentFile(), "--prepare-only"], env, cwd);
      assert.equal(status, 0, `D1 ${label}: ${JSON.stringify(json)}`);
      const packetPath = json.packetPath as string;
      assert.ok(path.isAbsolute(packetPath), `D1 ${label}: the default packet path is absolute, got ${packetPath}`);
      assert.equal(path.dirname(path.dirname(packetPath)), runs, `D1 ${label}: the run directory sits directly under TORTURE_HOME/runs`);
      assert.deepEqual(readdirSync(cwd), [], `D1 ${label}: nothing is written to the working directory`);
    }
    assert.equal(readdirSync(runs).filter((name) => !name.startsWith("capture-")).length, 2, "D1: each run gets its own run directory");
    assert.equal(readdirSync(runs).filter((name) => name.startsWith("capture-")).length, 2, "D1: and its own capture");
  },

  // D2: without TORTURE_HOME the root is ~/.torture/runs.
  "D2 the built-in default root is ~/.torture/runs": () => {
    const fakeHome = mkdtempSync(path.join(work, "home-d2-"));
    const { status, json } = runCli(["run", "--intent", writeIntentFile(), "--prepare-only"], envWith({ HOME: fakeHome, USERPROFILE: fakeHome }));
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(path.dirname(path.dirname(json.packetPath as string)), path.join(fakeHome, ".torture", "runs"));
  },

  // D3, I1, I10: the default lands outside both the source workspace and
  // the prepared subject, even when TORTURE is invoked from inside either.
  "D3 default root is outside the source and the prepared subject": () => {
    const source = buildRepo();
    const parent = mkdtempSync(path.join(work, "prepared-parent-"));
    const script = path.join(root, "skills", "torture", "scripts", "prepare-review.mjs");
    const preparation = spawnSync(process.execPath, [script, "--source", source.dir, "--base", source.base, "--candidate", source.candidate, "--temp-parent", parent], { encoding: "utf8" });
    assert.equal(preparation.status, 0, preparation.stderr);
    const prepared = JSON.parse(preparation.stdout) as { repo: string; candidate: string };
    const intentPath = path.join(work, "intent-d3.json");
    writeFileSync(intentPath, `${JSON.stringify({ ...intent, repo: prepared.repo, base: source.base, candidate: prepared.candidate })}\n`);
    const fakeHome = mkdtempSync(path.join(work, "home-d3-"));
    const env = envWith({ HOME: fakeHome, USERPROFILE: fakeHome });
    for (const cwd of [source.dir, prepared.repo]) {
      const { status, json } = runCli(["run", "--intent", intentPath, "--prepare-only"], env, cwd);
      assert.equal(status, 0, `D3 from ${cwd}: ${JSON.stringify(json)}`);
      const packetPath = json.packetPath as string;
      assert.ok(!isWithin(packetPath, source.dir), "D3: the packet is outside the source workspace");
      assert.ok(!isWithin(packetPath, prepared.repo), "D3: the packet is outside the prepared subject");
      assert.ok(isWithin(packetPath, path.join(fakeHome, ".torture", "runs")), "D3: the packet is in the durable root");
      assert.equal(git(source.dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"]), "", "D3: the source workspace is untouched");
      assert.equal(git(prepared.repo, ["status", "--porcelain", "--untracked-files=all", "--ignored"]), "", "D3: the prepared subject is untouched");
    }
  },

  // D4, I9, disposal: packet and persisted receipt form one bundle in one
  // durable run directory; check extraction and critic scratch are
  // disposable and gone after the cycle; disposing of the prepared subject
  // leaves the bundle, and the receipt still verifies from it.
  "D4 packet and receipt share one durable run directory and survive disposal": () => {
    const home = path.join(work, "torture-home-d4");
    const scratch = mkdtempSync(path.join(work, "tmp-d4-"));
    const subject = buildRepo();
    const outcome = withEnv("TORTURE_HOME", home, () => withEnv("TMPDIR", scratch, () => record(runCycle({
      reviewerName: "stub",
      intent: { ...intent, repo: subject.dir, base: subject.base, candidate: subject.candidate },
      snapshotReader: createGitSnapshotReader(),
      resolveRuntime: admitted(stubRuntime({ extractJudgment: (_result, request) => ({ judgment: approvingJudgment(request) as CriticJudgment, outputBounded: "", usage: null }) }))
    }))));
    assert.equal(outcome.route, "APPROVED", JSON.stringify(outcome.violations ?? outcome.problem));
    assert.equal(outcome.receiptPersistence?.state, "persisted");
    const receiptPath = (outcome.receiptPersistence as { path: string }).path;
    const runDir = path.dirname(outcome.packetPath as string);
    assert.equal(path.dirname(receiptPath), runDir, "D4: the receipt sits beside its packet");
    assert.equal(path.dirname(runDir), path.join(home, "runs"), "D4: the run directory is in the durable root");
    assert.deepEqual(readdirSync(scratch), [], "D4: check extraction and critic scratch are disposed of by the kernel");
    if (posixModes) {
      assert.equal(mode(receiptPath), 0o600, "D4: the receipt is owner-only");
    }
    rmSync(subject.dir, { recursive: true, force: true });
    const verified = spawnSync(process.execPath, [cli, "verify", "--receipt", receiptPath], { cwd: work, encoding: "utf8" });
    assert.equal(verified.status, 0, `D4: the bundle verifies after subject disposal: ${verified.stdout}`);
    assert.deepEqual(readdirSync(runDir).sort(), ["packet.json", path.basename(receiptPath)].sort());
  },

  // D5: an explicit --out keeps its current meaning, relative paths
  // included, and the durable root is not touched.
  "D5 explicit --out is unchanged": () => {
    const home = path.join(work, "torture-home-d5");
    const env = envWith({ TORTURE_HOME: home });
    const cwd = mkdtempSync(path.join(work, "cwd-d5-"));
    const relative = runCli(["run", "--intent", writeIntentFile(), "--prepare-only", "--out", "rel-out"], env, cwd);
    assert.equal(relative.status, 0, JSON.stringify(relative.json));
    const relativePacket = relative.json.packetPath as string;
    assert.equal(relativePacket.split(path.sep)[0], "rel-out", "D5: a relative --out stays relative to the invocation directory");
    assert.ok(existsSync(path.join(cwd, relativePacket)));
    const absoluteOut = path.join(work, "abs-out-d5");
    mkdirSync(absoluteOut, { mode: 0o755 });
    const absolute = runCli(["run", "--intent", writeIntentFile(), "--prepare-only", "--out", absoluteOut], env, cwd);
    assert.equal(absolute.status, 0, JSON.stringify(absolute.json));
    assert.equal(path.dirname(path.dirname(absolute.json.packetPath as string)), absoluteOut);
    assert.ok(!existsSync(home), "D5: --out never writes to the default root");
    if (posixModes) {
      assert.equal(mode(absoluteOut), 0o755, "D5: an existing --out directory keeps its permissions");
    }
  },

  // D6, I8: an unusable TORTURE_HOME is configuration, not a review route.
  "D6 a relative TORTURE_HOME is an operational failure": () => {
    const cwd = mkdtempSync(path.join(work, "cwd-d6-"));
    const { status, json } = runCli(["run", "--intent", writeIntentFile(), "--prepare-only"], envWith({ TORTURE_HOME: "relative-home" }), cwd);
    assertOperational(json, "invalid-artifact-root", "D6");
    assert.equal(status, 21);
    assert.equal(json.packetPath, undefined, "D6: no packet is written");
    assert.deepEqual(readdirSync(cwd), [], "D6: nothing is created relative to the working directory");
  },

  // D7: directories the store creates and the files it writes are
  // owner-only, since packets carry source, diffs and check output.
  "D7 the default root, run directory and packet are owner-only": () => {
    if (!posixModes) return;
    const home = path.join(work, "torture-home-d7");
    const { status, json } = runCli(["run", "--intent", writeIntentFile(), "--prepare-only"], envWith({ TORTURE_HOME: home }));
    assert.equal(status, 0, JSON.stringify(json));
    const packetPath = json.packetPath as string;
    assert.equal(mode(home), 0o700, "D7: TORTURE_HOME is created owner-only");
    assert.equal(mode(path.join(home, "runs")), 0o700, "D7: runs is created owner-only");
    assert.equal(mode(path.dirname(packetPath)), 0o700, "D7: the run directory is owner-only");
    assert.equal(mode(packetPath), 0o600, "D7: the packet is owner-only");
  },

  // D8: the default root keeps exclusive creation. The same packet in the
  // same run directory is refused, and the first artifact is unchanged.
  "D8 the default root keeps exclusive artifact creation": () => {
    const home = path.join(work, "torture-home-d8");
    const fixed = () => "2026-10-03T00:00:00.000Z";
    // Replay the first evidence capture so both cycles build the identical
    // packet, and therefore resolve the identical run directory.
    const real = createGitSnapshotReader();
    let evidence: ReturnType<SnapshotReaderPort["readEvidence"]> | undefined;
    const replaying: SnapshotReaderPort = { ...real, readEvidence: (request) => (evidence ??= real.readEvidence(request)) };
    const prepare = () => withEnv("TORTURE_HOME", home, () => record(runCycle({ intent, snapshotReader: replaying, prepareOnly: true, now: fixed })));
    const first = prepare();
    assert.equal(first.prepared, true, JSON.stringify(first));
    const before = readFileSync(first.packetPath as string, "utf8");
    const second = prepare();
    // A prepare-only stop derives no route; the refusal is its problem.
    assert.equal(second.route, null, JSON.stringify(second));
    assert.equal(second.problem, "packet-exists");
    assert.equal(second.exitCode, 21);
    assert.equal(readFileSync(first.packetPath as string, "utf8"), before, "D8: the first packet is not overwritten");
  },

  // D9: root resolution. An empty TORTURE_HOME means unset; a home
  // directory that cannot be determined or is not absolute is refused
  // rather than silently falling back to the working directory.
  "D9 default root resolution never falls back to the working directory": () => {
    const home = path.join(work, "home-d9");
    assert.deepEqual(resolveDefaultArtifactRoot({ TORTURE_HOME: "" }, () => home), { ok: true, path: path.join(home, ".torture", "runs") });
    assert.deepEqual(resolveDefaultArtifactRoot({ TORTURE_HOME: path.join(work, "th") }, () => home), { ok: true, path: path.join(work, "th", "runs") });
    assert.equal(resolveDefaultArtifactRoot({}, () => { throw new Error("no passwd entry"); }).ok, false);
    assert.equal(resolveDefaultArtifactRoot({}, () => "relative-home").ok, false);
    assert.equal(resolveDefaultArtifactRoot({ TORTURE_HOME: "." }, () => home).ok, false);
  },

  // P1, preflight ordering: malformed packet-budget configuration is found
  // before checks. So is a packet that is over the budget without any check
  // results. Whether any other packet fits still depends on check output, so
  // that stop stays after evidence (tests/packet-budget.ts has the boundary).
  "P1 invalid packet-budget configuration fails before checks": () => {
    const subject = marked("p1");
    const outcome = withEnv("TORTURE_MAX_PACKET_BYTES", "abc", () => cycle({ intent: subject.intent }));
    assertOperational(outcome, "invalid-budget-limit", "P1");
    assertBeforeChecks(outcome, subject, "P1");
    const prepareOnly = marked("p1-prepare");
    const prepared = withEnv("TORTURE_MAX_PACKET_BYTES", "abc", () => cycle({ intent: prepareOnly.intent, prepareOnly: true }));
    assertOperational(prepared, "invalid-budget-limit", "P1 prepare-only");
    assertBeforeChecks(prepared, prepareOnly, "P1 prepare-only");
    const oversized = marked("p1-size");
    const over = cycle({ intent: oversized.intent, maxPacketBytes: 1 });
    assertOperational(over, "packet-over-budget", "P1 size");
    assertBeforeChecks(over, oversized, "P1 size");
  },

  // P2, preflight ordering: malformed reviewer-timeout configuration on a
  // live run is found before checks, and before reviewer admission.
  "P2 invalid reviewer-timeout configuration fails before checks on a live run": () => {
    const subject = marked("p2");
    const resolver = countingResolver({ ok: false, problem: "no-admitted-reviewer", probes: [] });
    const outcome = withEnv("TORTURE_REVIEWER_TIMEOUT_MS", "abc", () => cycle({ intent: subject.intent, resolveRuntime: resolver.resolve }));
    assertOperational(outcome, "invalid-reviewer-timeout", "P2");
    assertBeforeChecks(outcome, subject, "P2");
    assert.equal(resolver.calls(), 0, "P2: configuration is resolved before reviewer admission");
    const viaCli = marked("p2-cli");
    const { status, json } = runCli(["run", "--intent", writeIntentFile(viaCli.intent), "--reviewer", "no-such-reviewer", "--out", path.join(work, "runs-p2-cli")], { ...process.env, TORTURE_REVIEWER_TIMEOUT_MS: "abc" });
    assertOperational(json, "invalid-reviewer-timeout", "P2 via CLI");
    assertBeforeChecks(json, viaCli, "P2 via CLI");
    assert.equal(status, 21);
  },

  // P3, preflight ordering: reviewer availability and admission are
  // established before checks. The stop keeps its BLOCKED route.
  "P3 unavailable or unadmitted reviewer fails before checks": () => {
    const none = marked("p3-none");
    assertStoppedBeforeChecks(cycle({ intent: none.intent, resolveRuntime: () => ({ ok: false, problem: "no-admitted-reviewer", probes: [] }) }), none, "no-admitted-reviewer", "P3 none");
    const runtime = stubRuntime({});
    const unprobed = marked("p3-unprobed");
    assertStoppedBeforeChecks(cycle({ intent: unprobed.intent, resolveRuntime: () => ({ ok: true, runtime, probes: [] }) }), unprobed, "no-admitted-reviewer", "P3 unprobed");
    const refused = marked("p3-refused");
    const notAdmitted = { ...runtime.probe(), admitted: false, errors: ["not logged in"] };
    const outcome = cycle({ intent: refused.intent, resolveRuntime: () => ({ ok: true, runtime, probes: [notAdmitted] }) });
    assertStoppedBeforeChecks(outcome, refused, "no-admitted-reviewer", "P3 refused");
    assert.ok(outcome.violations?.some((entry) => entry.rule === "runtime.admission"), "P3: the probe summary is reported");
    const viaCli = marked("p3-cli");
    const { status, json } = runCli(["run", "--intent", writeIntentFile(viaCli.intent), "--reviewer", "no-such-reviewer", "--out", path.join(work, "runs-p3-cli")]);
    assertStoppedBeforeChecks(json, viaCli, "no-admitted-reviewer", "P3 via CLI");
    assert.equal(status, 21);
  },

  // P4, preflight ordering: the judgment schema (readable, non-empty,
  // parseable JSON) and the critic prompt (readable) are established before
  // checks. The stops keep their BLOCKED routes.
  "P4 unavailable or invalid prompt or schema fails before checks": () => {
    const emptySchema = path.join(work, "empty.schema.json");
    writeFileSync(emptySchema, "   \n");
    const badSchema = path.join(work, "bad.schema.json");
    writeFileSync(badSchema, "{ not json");
    const variants: [string, Partial<CycleOptions>, string, string][] = [
      ["schema missing", { judgmentSchemaPathOverride: path.join(work, "no-such.schema.json") }, "schema-unavailable", "run.schema.unavailable"],
      ["schema empty", { judgmentSchemaPathOverride: emptySchema }, "schema-unavailable", "run.schema.unavailable"],
      ["schema unparseable", { judgmentSchemaPathOverride: badSchema }, "schema-unavailable", "run.schema.unavailable"],
      ["prompt missing", { criticPromptPathOverride: path.join(work, "no-such-prompt.md") }, "prompt-unavailable", "run.prompt.unavailable"]
    ];
    for (const [label, overrides, routeReason, rule] of variants) {
      const subject = marked(`p4-${label.replace(/ /g, "-")}`);
      let invoked = 0;
      const outcome = cycle({ intent: subject.intent, resolveRuntime: admitted(stubRuntime({ invoke: () => { invoked += 1; return completed(); } })), ...overrides });
      assertStoppedBeforeChecks(outcome, subject, routeReason, `P4 ${label}`);
      assert.ok(outcome.violations?.some((entry) => entry.rule === rule), `P4 ${label}: ${rule} is reported`);
      assert.equal(invoked, 0, `P4 ${label}: the critic is never invoked`);
    }
  },

  // P5, preflight ordering and artifact placement: an explicit --out inside
  // the observed review repository is refused before checks, Git-ignored
  // and relative destinations included.
  "P5 explicit --out inside the review repository fails before checks": () => {
    const subject = buildRepo();
    const inside = marked("p5-inside", subject);
    const insideOut = path.join(subject.dir, "runs-inside");
    assertStoppedBeforeChecks(cycle({ intent: inside.intent, artifactStore: undefined, outDir: insideOut }), inside, "artifact-dir-inside-review-workspace", "P5 inside");
    assert.equal(existsSync(insideOut), false, "P5: nothing is created inside the review repository");
    writeFileSync(path.join(subject.dir, ".git", "info", "exclude"), "ignored-runs/\n");
    const ignored = marked("p5-ignored", subject);
    assertStoppedBeforeChecks(cycle({ intent: ignored.intent, artifactStore: undefined, outDir: path.join(subject.dir, "ignored-runs") }), ignored, "artifact-dir-inside-review-workspace", "P5 ignored");
    const atRoot = marked("p5-root", subject);
    assertStoppedBeforeChecks(cycle({ intent: atRoot.intent, artifactStore: undefined, outDir: subject.dir }), atRoot, "artifact-dir-inside-review-workspace", "P5 repository root");
    const relative = marked("p5-relative", subject);
    const { status, json } = runCli(["run", "--intent", writeIntentFile(relative.intent), "--reviewer", "no-such-reviewer", "--out", "rel-runs"], process.env, subject.dir);
    assertStoppedBeforeChecks(json, relative, "artifact-dir-inside-review-workspace", "P5 relative via CLI");
    assert.equal(status, 21);
    assert.equal(git(subject.dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"]), "", "P5: the review repository is untouched");
  },

  // P6: containment is decided on symlink-resolved paths, so a destination
  // that only reaches the review repository through a symlink is refused
  // before checks, for --out and for TORTURE_HOME alike.
  "P6 symlinked artifact placement resolving inside the review repository fails before checks": () => {
    const subject = buildRepo();
    const link = path.join(work, "link-to-repo-p6");
    symlinkSync(subject.dir, link, "dir");
    const viaOut = marked("p6-out", subject);
    assertStoppedBeforeChecks(cycle({ intent: viaOut.intent, artifactStore: undefined, outDir: path.join(link, "runs") }), viaOut, "artifact-dir-inside-review-workspace", "P6 --out");
    const viaHome = marked("p6-home", subject);
    const outcome = withEnv("TORTURE_HOME", link, () => cycle({ intent: viaHome.intent, artifactStore: undefined }));
    assertStoppedBeforeChecks(outcome, viaHome, "artifact-dir-inside-review-workspace", "P6 TORTURE_HOME");
    assert.equal(git(subject.dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"]), "", "P6: the review repository is untouched");
  },

  // P7: the configured (TORTURE_HOME) and built-in (~/.torture/runs)
  // default roots are checked against the review repository before checks.
  "P7 configured or default artifact root inside the review repository fails before checks": () => {
    const subject = buildRepo();
    const configured = marked("p7-configured", subject);
    const first = runCli(["run", "--intent", writeIntentFile(configured.intent), "--reviewer", "no-such-reviewer"], envWith({ TORTURE_HOME: path.join(subject.dir, "torture-home") }));
    assertStoppedBeforeChecks(first.json, configured, "artifact-dir-inside-review-workspace", "P7 TORTURE_HOME");
    assert.equal(first.status, 21);
    const builtIn = marked("p7-default", subject);
    const second = runCli(["run", "--intent", writeIntentFile(builtIn.intent), "--reviewer", "no-such-reviewer"], envWith({ HOME: subject.dir, USERPROFILE: subject.dir }));
    assertStoppedBeforeChecks(second.json, builtIn, "artifact-dir-inside-review-workspace", "P7 ~/.torture/runs");
    assert.equal(second.status, 21);
    const prepareOnly = marked("p7-prepare", subject);
    const third = runCli(["run", "--intent", writeIntentFile(prepareOnly.intent), "--prepare-only"], envWith({ TORTURE_HOME: path.join(subject.dir, "torture-home") }));
    assertPrepareOnlyStopBeforeChecks(third.json, prepareOnly, "artifact-dir-inside-review-workspace", "P7 prepare-only");
    assert.equal(git(subject.dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"]), "", "P7: the review repository is untouched");
  },

  // P8: prepare-only stays reviewer-free. It resolves no reviewer, reads no
  // timeout, prompt or schema, so none of those can stop it, and its
  // declared checks run.
  "P8 prepare-only runs without reviewer resolution or critic-specific configuration": () => {
    const subject = marked("p8");
    const resolver = countingResolver({ ok: false, problem: "no-admitted-reviewer", probes: [] });
    const outcome = withEnv("TORTURE_REVIEWER_TIMEOUT_MS", "abc", () => cycle({
      intent: subject.intent,
      prepareOnly: true,
      resolveRuntime: resolver.resolve,
      judgmentSchemaPathOverride: path.join(work, "no-such.schema.json"),
      criticPromptPathOverride: path.join(work, "no-such-prompt.md")
    }));
    assert.equal(outcome.prepared, true, JSON.stringify(outcome));
    assert.equal(outcome.prepareOnly, true);
    assert.equal(outcome.route, null);
    assert.equal(outcome.exitCode, 0);
    assert.equal(outcome.reviewerInvocation, "not-invoked");
    assert.equal(resolver.calls(), 0, "P8: prepare-only never resolves a reviewer");
    assert.equal(existsSync(subject.marker), true, "P8: prepare-only still runs declared checks");
    const viaCli = marked("p8-cli");
    const { status, json } = runCli(
      ["run", "--intent", writeIntentFile(viaCli.intent), "--prepare-only", "--out", path.join(work, "runs-p8-cli")],
      { ...process.env, TORTURE_REVIEWER_TIMEOUT_MS: "abc" }
    );
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.prepareOnly, true);
    assert.equal(existsSync(viaCli.marker), true);
  },

  // P9: a successful live cycle uses the state established in preflight.
  // The reviewer is resolved and probed once, before checks; the prompt and
  // schema the critic receives are the ones loaded before checks, even
  // though a check rewrites both files; the critic is invoked once.
  "P9 a live cycle reuses preflight state and invokes the critic at most once": () => {
    const promptPath = path.join(work, "p9-critic.md");
    const schemaPath = path.join(work, "p9-judgment.schema.json");
    const originalPrompt = readFileSync(path.join(root, "prompts", "critic.md"), "utf8");
    const originalSchema = readFileSync(path.join(root, "schemas", "judgment.schema.json"), "utf8");
    writeFileSync(promptPath, originalPrompt);
    writeFileSync(schemaPath, originalSchema);
    const subject = marked("p9", repo, `printf rewritten > '${promptPath}' && printf '{}' > '${schemaPath}'`);
    let probes = 0;
    let invokes = 0;
    let resolutions = 0;
    let markerAtResolution: boolean | undefined;
    let seen: CriticRequest | undefined;
    const runtime = stubRuntime({
      probe: () => {
        probes += 1;
        return { runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] };
      },
      invoke: (request) => {
        invokes += 1;
        seen = request;
        return completed();
      },
      extractJudgment: (_result, request) => ({ judgment: approvingJudgment(request) as CriticJudgment, outputBounded: "", usage: null })
    });
    const outcome = cycle({
      intent: subject.intent,
      judgmentSchemaPathOverride: schemaPath,
      criticPromptPathOverride: promptPath,
      resolveRuntime: (name) => {
        resolutions += 1;
        markerAtResolution = existsSync(subject.marker);
        return resolveReviewer({ name, runtimeFactory: () => runtime });
      }
    });
    assert.equal(outcome.route, "APPROVED", JSON.stringify(outcome.violations ?? outcome.problem));
    assert.equal(outcome.reviewerInvocation, "invoked");
    assert.equal(existsSync(subject.marker), true, "P9: the declared checks ran");
    assert.equal(readFileSync(promptPath, "utf8"), "rewritten", "P9: the check rewrote the prompt file");
    assert.equal(resolutions, 1, "P9: the reviewer is resolved once");
    assert.equal(probes, 1, "P9: the reviewer is probed once");
    assert.equal(markerAtResolution, false, "P9: the reviewer is resolved before checks execute");
    assert.equal(invokes, 1, "P9: the critic invocation boundary is crossed exactly once");
    assert.ok(seen?.promptText.startsWith(originalPrompt.trim()), "P9: the critic receives the prompt loaded before checks");
    assert.equal(seen?.schemaContent, originalSchema, "P9: the critic receives the schema loaded before checks");
    const receiptPath = outcome.receiptPath as string;
    const verified = verifyReceipt({ receipt: JSON.parse(readFileSync(receiptPath, "utf8")), packet: JSON.parse(readFileSync(outcome.packetPath as string, "utf8")) });
    assert.equal(verified.verified, true, JSON.stringify(verified.violations));
  },

  // P10, preflight ordering: required supporting content comes from the
  // pinned candidate, not from check output, so a missing file or an
  // unusable line range is found before declared checks run, on a live
  // review and on prepare-only. A live run keeps its BLOCKED route;
  // prepare-only derives none.
  "P10 unavailable or invalid required supporting content fails before checks": () => {
    const selections: [string, { path: string; startLine?: number; endLine?: number }][] = [
      ["missing", { path: "no-such-file.txt" }],
      ["invalid-range", { path: "a.txt", startLine: 2, endLine: 1 }],
      ["past-eof", { path: "a.txt", startLine: 1, endLine: 50 }]
    ];
    for (const [label, selection] of selections) {
      for (const prepareOnly of [false, true]) {
        const tag = `P10 ${label}${prepareOnly ? " prepare-only" : " live"}`;
        const subject = marked(`p10-${label}-${prepareOnly ? "prepare" : "live"}`);
        let invoked = 0;
        const outcome = cycle({
          intent: { ...subject.intent, supportingFiles: [selection] },
          prepareOnly,
          resolveRuntime: admitted(stubRuntime({ invoke: () => { invoked += 1; return completed(); } }))
        });
        if (prepareOnly) assertPrepareOnlyStopBeforeChecks(outcome, subject, "supporting-content", tag);
        else assertStoppedBeforeChecks(outcome, subject, "supporting-content", tag);
        assert.ok(typeof outcome.detail === "string" && outcome.detail.startsWith(`${selection.path}:`), `${tag}: the selection is named`);
        assert.equal(invoked, 0, `${tag}: the critic is never invoked`);
      }
    }
    // Readable supporting content still lets the checks run.
    const readable = marked("p10-readable");
    const prepared = cycle({ intent: { ...readable.intent, supportingFiles: [{ path: "a.txt" }] }, prepareOnly: true });
    assert.equal(prepared.prepared, true, JSON.stringify(prepared));
    assert.equal(existsSync(readable.marker), true, "P10: checks run when supporting content resolves");
  },

  // V1, reviewer authority: the caller selects the reviewer runtime and
  // TORTURE never chooses one. A live cycle without a caller selection,
  // absent or empty, is not a review: it resolves, probes and invokes no
  // reviewer runtime, runs no declared check, writes nothing and derives no
  // route (I8). Prepare-only needs no selection. Through the CLI, reviewer
  // binaries on PATH that record every execution prove that nothing was
  // discovered or probed. How the refusal is reported (problem name, exit
  // status) is implementation detail and is pinned in check.ts, not here.
  "V1 a live cycle without a caller reviewer selection chooses no reviewer": () => {
    let invokes = 0;
    const runtime = stubRuntime({ invoke: () => { invokes += 1; return completed(); } });
    for (const [label, reviewerName] of [["absent", undefined], ["empty", ""]] as const) {
      const subject = marked(`v1-${label}`);
      const resolver = countingResolver({ ok: true, runtime, probes: [runtime.probe()] });
      const outcome = cycle({ intent: subject.intent, reviewerName, resolveRuntime: resolver.resolve });
      assert.equal(resolver.calls(), 0, `V1 ${label}: no reviewer runtime is resolved or probed for the caller`);
      assert.equal(outcome.route, null, `V1 ${label}: a missing selection is not a review route: ${JSON.stringify(outcome)}`);
      assert.equal(outcome.routeReason, undefined, `V1 ${label}: no routeReason without a route`);
      assertBeforeChecks(outcome, subject, `V1 ${label}`);
    }
    assert.equal(invokes, 0, "V1: no critic is invoked");
    const prepareOnly = marked("v1-prepare-only");
    const resolver = countingResolver({ ok: true, runtime, probes: [runtime.probe()] });
    const prepared = cycle({ intent: prepareOnly.intent, reviewerName: undefined, prepareOnly: true, resolveRuntime: resolver.resolve });
    assert.equal(prepared.prepared, true, `V1: prepare-only needs no selection: ${JSON.stringify(prepared)}`);
    assert.equal(existsSync(prepareOnly.marker), true, "V1: prepare-only still runs declared checks");
    assert.equal(resolver.calls(), 0);

    const probeLog = path.join(work, "v1-reviewer-executions.log");
    const bin = path.join(work, "v1-reviewer-bin");
    mkdirSync(bin);
    for (const name of ["claude", "codex"]) {
      writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${probeLog}'\nexit 1\n`, { mode: 0o755 });
    }
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
    for (const flags of [[], ["--reviewer"], ["--reviewer", ""]]) {
      const viaCli = marked(`v1-cli-${flags.length}`);
      const out = path.join(work, `runs-v1-cli-${flags.length}`);
      const result = spawnSync(process.execPath, [cli, "run", "--intent", writeIntentFile(viaCli.intent), "--out", out, ...flags], { cwd: work, encoding: "utf8", env });
      const label = `V1 via CLI ${JSON.stringify(flags)}`;
      assert.notEqual(result.status, 0, `${label}: refused: ${result.stdout}${result.stderr}`);
      assert.equal(existsSync(probeLog), false, `${label}: no reviewer runtime was discovered, probed or invoked: ${existsSync(probeLog) ? readFileSync(probeLog, "utf8") : ""}`);
      assert.equal(existsSync(viaCli.marker), false, `${label}: declared checks did not run`);
      assert.equal(existsSync(out), false, `${label}: no run directory was created`);
      if (result.stdout.trim().length > 0) {
        assert.equal((JSON.parse(result.stdout) as { route?: unknown }).route ?? null, null, `${label}: no review route`);
      }
    }
    const preparedViaCli = marked("v1-cli-prepare-only");
    const { status, json } = runCli(["run", "--intent", writeIntentFile(preparedViaCli.intent), "--prepare-only", "--out", path.join(work, "runs-v1-cli-prepare-only")], env);
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.prepareOnly, true);
    assert.equal(existsSync(probeLog), false, "V1 prepare-only via CLI: no reviewer runtime was probed");
  },

  // V2, reviewer authority: TORTURE executes the caller's selection
  // faithfully. The selection reaches reviewer resolution unchanged; the
  // runtime that is admitted and invoked is the one selected; an unadmitted
  // selection is never replaced by another runtime that would be admitted;
  // and a resolution that hands back a runtime other than the selection is
  // refused before invocation. The refused cases assert only that no critic
  // was invoked and nothing was approved, not which route reports it.
  "V2 TORTURE admits and invokes only the reviewer runtime the caller selected": () => {
    const probeFor = (name: string, admittedState: boolean) => () => ({ runtime: name, binaryPath: name, version: "0.0.0", authenticated: admittedState, admitted: admittedState, warnings: [], errors: admittedState ? [] : ["not logged in"] });
    let invokes = 0;
    const counted = (name: string, admittedState: boolean, extra: Partial<ReviewerRuntimePort> = {}) => stubRuntime({
      name,
      probe: probeFor(name, admittedState),
      invoke: () => { invokes += 1; return completed(); },
      ...extra
    });

    const seen: string[] = [];
    const chosen = counted("chosen", true, { extractJudgment: (_result, request) => ({ judgment: approvingJudgment(request) as CriticJudgment, outputBounded: "", usage: null }) });
    const selected = marked("v2-selected");
    const approved = cycle({
      intent: selected.intent,
      reviewerName: "chosen",
      resolveRuntime: (name) => { seen.push(name); return { ok: true, runtime: chosen, probes: [chosen.probe()] }; }
    });
    assert.deepEqual(seen, ["chosen"], "V2: the caller's selection reaches resolution unchanged");
    assert.equal(approved.route, "APPROVED", JSON.stringify(approved.violations ?? approved.problem));
    assert.equal(invokes, 1);
    assert.equal(approved.receipt?.reviewerBoundary.runtime?.runtime, "chosen", "V2: the receipt names the selected runtime");

    invokes = 0;
    const constructed: string[] = [];
    const factory = (name: string): ReviewerRuntimePort => {
      constructed.push(name);
      return counted(name, name !== "selected");
    };
    const unadmitted = marked("v2-unadmitted");
    const refused = cycle({ intent: unadmitted.intent, reviewerName: "selected", resolveRuntime: (name) => resolveReviewer({ name, runtimeFactory: factory }) });
    assert.deepEqual(constructed, ["selected"], "V2: no other runtime is constructed or probed in place of the selection");
    assert.equal(invokes, 0, "V2: an unadmitted selection invokes no critic");
    assert.equal(refused.reviewerInvocation, "not-invoked");
    assert.notEqual(refused.route, "APPROVED");
    assertBeforeChecks(refused, unadmitted, "V2 unadmitted selection");

    const other = counted("other", true);
    const substituted = marked("v2-substituted");
    const mismatch = cycle({ intent: substituted.intent, reviewerName: "selected", resolveRuntime: () => ({ ok: true, runtime: other, probes: [other.probe()] }) });
    assert.equal(invokes, 0, "V2: a runtime other than the selection is never invoked");
    assert.equal(mismatch.reviewerInvocation, "not-invoked");
    assert.notEqual(mismatch.route, "APPROVED");
    assertBeforeChecks(mismatch, substituted, "V2 substituted runtime");
  },

  // U5, readiness: doctor never substitutes a reviewer runtime for the one
  // the caller named (the readiness counterpart of V2). With the named
  // runtime unadmitted and another admitted, the result is not ready, only
  // the named runtime is probed, and no other runtime is reported. The
  // problem code is doctor's own contract (tests/doctor.ts).
  "U5 doctor never substitutes a reviewer runtime for the one named": () => {
    assert.ok(doctorModule !== null, "src/doctor.ts must export runDoctor");
    const bins = readinessBin("u5", { claude: "logged-out", codex: "ok" });
    const { result } = doctorModule.runDoctor({ reviewer: "claude" }, readinessDependencies(bins.dir));
    assert.equal(result.ready, false, "an unadmitted named runtime is never ready");
    assert.deepEqual(result.reviewerRuntimes.map((probe) => probe.runtime), ["claude"], "only the named runtime is reported");
    assert.ok(!result.admittedReviewerRuntimes.includes("codex") && !result.installedReviewerRuntimes.includes("codex"), "no other runtime is offered in its place");
    assert.ok(bins.logged().length > 0 && bins.logged().every((line) => line.startsWith("claude ")), `only the named runtime is probed: ${bins.logged().join(" | ")}`);
  },

  // U6, readiness sentence 2: expected-version enforcement is caller-owned,
  // and a declared expected version that differs from the installed one is
  // never reported ready. Comparison is exact. The problem code and exit
  // status are doctor's own contract.
  "U6 a declared expected version that differs is never reported ready": () => {
    assert.ok(doctorModule !== null, "src/doctor.ts must export runDoctor");
    const bins = readinessBin("u6", { claude: "ok" });
    for (const expected of ["0.1.3", "99.0.0", `${packageVersion}+other`]) {
      const { result } = doctorModule.runDoctor({ expectVersion: expected }, readinessDependencies(bins.dir));
      assert.equal(result.ready, false, `${expected}: a mismatch is never ready`);
      assert.deepEqual(result.expectedVersion, { value: expected, matches: false }, expected);
    }
    const { result } = doctorModule.runDoctor({ expectVersion: packageVersion }, readinessDependencies(bins.dir));
    assert.deepEqual(result.expectedVersion, { value: packageVersion, matches: true });
  },

  // U9, readiness contract: doctor creates or changes nothing TORTURE owns
  // (the artifact root, any run directory, the temp parent, the home and
  // the working directory) and invokes no critic, on ready and not-ready
  // results alike. The fake reviewers write only to a log outside every
  // watched tree, so any change would be TORTURE's own. This makes no
  // claim about real reviewer CLIs' own behaviour.
  "U9 doctor has no TORTURE-owned side effects and invokes no critic": () => {
    const bins = readinessBin("u9", { claude: "ok", codex: "unknown-auth" });
    const empty = readinessBin("u9-empty", {});
    const homeDir = mkdtempSync(path.join(work, "u9-home-"));
    const tempDir = mkdtempSync(path.join(work, "u9-temp-"));
    const cwd = mkdtempSync(path.join(work, "u9-cwd-"));
    const watched = [homeDir, tempDir, cwd];
    const before = watched.map((dir) => snapshot(dir));
    for (const [label, pathDir, args] of [
      ["no flags", bins.dir, []],
      ["named", bins.dir, ["--reviewer", "claude", "--expect-version", packageVersion]],
      ["mismatch", bins.dir, ["--expect-version", "0.0.1"]],
      ["not ready", empty.dir, []],
      ["configured root", bins.dir, ["--reviewer", "codex"]]
    ] as const) {
      const env: NodeJS.ProcessEnv = { ...envWith({ HOME: homeDir, TMPDIR: tempDir }), PATH: pathDir };
      if (label === "configured root") env.TORTURE_HOME = path.join(homeDir, "configured");
      const ran = spawnSync(process.execPath, [cli, "doctor", ...args], { cwd, encoding: "utf8", env });
      assert.ok(ran.status === 0 || ran.status === 21, `U9 ${label}: doctor reports: ${ran.stdout}${ran.stderr}`);
      assert.deepEqual(watched.map((dir) => snapshot(dir)), before, `U9 ${label}: nothing TORTURE owns was created or changed`);
    }
    for (const line of [...bins.logged(), ...empty.logged()]) {
      assert.match(line, /^(claude (--version|auth status)|codex (--version|login status))$/, `U9: only probe commands ran, never a review invocation: ${line}`);
    }
  },

  // U14, readiness sentence 4: a readiness inspection selects no reviewer
  // runtime and grants a later review no authority. After a ready result
  // with exactly one admitted runtime, a live run without a selection is
  // still refused before anything runs, and a run selecting another
  // runtime is refused rather than given the admitted one.
  "U14 a readiness result grants a later review no reviewer authority": () => {
    assert.ok(doctorModule !== null, "src/doctor.ts must export runDoctor");
    const bins = readinessBin("u14", { claude: "ok" });
    const { result } = doctorModule.runDoctor({}, readinessDependencies(bins.dir));
    assert.equal(result.ready, true, "precondition: a ready result with one admitted runtime");
    assert.deepEqual(result.admittedReviewerRuntimes, ["claude"]);
    const probedByDoctor = bins.logged().length;
    const env = { ...envWith({}), PATH: `${bins.dir}${path.delimiter}${process.env.PATH ?? ""}` };
    const unselected = marked("u14-unselected");
    const refused = spawnSync(process.execPath, [cli, "run", "--intent", writeIntentFile(unselected.intent), "--out", path.join(work, "runs-u14")], { cwd: work, encoding: "utf8", env });
    assert.notEqual(refused.status, 0, "a live run without a selection is refused after a ready doctor result");
    assert.equal(existsSync(unselected.marker), false, "declared checks did not run");
    assert.equal(bins.logged().length, probedByDoctor, "the run probed no reviewer runtime on doctor's behalf");
    const other = marked("u14-other");
    const blocked = cycle({ intent: other.intent, reviewerName: "codex", resolveRuntime: (name) => resolveReviewer({ name, pathEnv: bins.dir }) });
    assert.equal(blocked.reviewerInvocation, "not-invoked", "the unadmitted selection is not replaced by the runtime doctor found");
    assert.notEqual(blocked.route, "APPROVED");
    assert.ok(bins.logged().slice(probedByDoctor).every((line) => !line.startsWith("claude ")), "the runtime doctor reported was not probed or invoked for another selection");
  },

  // F4, invocation and retry authority (I7) with the readiness limit R4:
  // reviewer invocation features are not preflighted, so a reviewer CLI
  // that rejects the boundary flags TORTURE passes is admitted and fails at
  // invocation. It never yields approval, is invoked at most once, and is
  // never re-invoked without those flags. Whether the stop reports invoked
  // and BLOCKED is current behaviour pinned in check.ts, so that a future
  // capability preflight is not forbidden.
  "F4 an incompatible reviewer CLI never yields approval or a second invocation": () => {
    for (const [name, boundaryFlag] of [["claude", "--restricted"], ["codex", "--sandbox"]] as const) {
      const bins = readinessBin(`f4-${name}`, name === "claude" ? { claude: "ok" } : { codex: "ok" }, boundaryFlag);
      const outcome = cycle({ reviewerName: name, resolveRuntime: (selected) => resolveReviewer({ name: selected, pathEnv: bins.dir }) });
      assert.notEqual(outcome.route, "APPROVED", `F4 ${name}: an incompatible reviewer never yields approval`);
      const invocations = bins.logged().filter((line) => line.startsWith("invoke "));
      assert.ok(invocations.length <= 1, `F4 ${name}: at most one invocation: ${invocations.join(" | ")}`);
      assert.ok(invocations.every((line) => line === `invoke ${name} with ${boundaryFlag}`), `F4 ${name}: never invoked without the boundary flags: ${invocations.join(" | ")}`);
    }
  },

  // S1, lifecycle stage 2: preparation is reachable through a supported
  // public command, not only a bundled script, and its structured result
  // names the preparation, the kernel, the source and prepared-subject
  // paths and the Git identities. Preparation is not a review: no route.
  "S1 prepare-subject is a public command with an identified structured result": () => {
    const source = buildRepo();
    const parent = mkdtempSync(path.join(work, "s1-parent-"));
    const { status, json } = runPrepare(["prepare-subject", "--source", source.dir, "--base", source.base, "--candidate", source.candidate, "--temp-parent", parent]);
    assert.equal(status, 0, JSON.stringify(json));
    assert.ok(json, "S1: prepare-subject prints a structured result");
    assert.equal(json.prepared, true);
    assert.equal(json.exitCode, 0);
    assert.equal(json.kernelVersion, packageVersion, "S1: the result names the kernel that prepared the subject");
    assert.equal(typeof json.preparationId, "string");
    assert.ok((json.preparationId as string).length > 0);
    assert.equal(json.source, realpathSync(source.dir));
    assert.ok(isWithin(json.temp as string, realpathSync(parent)), "S1: the prepared subject is under the temporary parent");
    assert.ok(isWithin(json.repo as string, json.temp as string), "S1: the prepared repository is inside the prepared subject");
    assert.ok(!isWithin(json.repo as string, source.dir), "S1: the prepared subject is outside the source");
    assert.equal(json.base, source.base);
    assert.equal(json.originalCandidate, source.candidate);
    assert.equal(json.candidate, source.candidate);
    assert.equal(json.candidateTree, git(source.dir, ["rev-parse", `${source.candidate}^{tree}`]));
    assert.equal(json.sourceHead, git(source.dir, ["rev-parse", "HEAD"]));
    assert.equal(json.temporaryCommit, false);
    assert.equal(git(json.repo as string, ["rev-parse", "HEAD"]), source.candidate);
    assert.equal(git(json.repo as string, ["status", "--porcelain", "--untracked-files=all"]), "");
    for (const key of ["route", "routeReason", "reviewerInvocation"]) {
      assert.equal(key in json, false, `S1: preparation reports no ${key}`);
    }
  },

  // S2, I11: the prepared subject carries a positive ownership record, so a
  // later cleanup never has to infer ownership from a name, a path shape or
  // a location. The record sits beside the prepared repository, never in
  // it, and each preparation gets its own identity and token.
  "S2 the prepared subject carries a positive ownership record": () => {
    const source = buildRepo();
    const parent = mkdtempSync(path.join(work, "s2-parent-"));
    const args = ["prepare-subject", "--source", source.dir, "--base", source.base, "--candidate", source.candidate, "--temp-parent", parent];
    const first = runPrepare(args).json;
    const second = runPrepare(args).json;
    assert.ok(first && second);
    const ownership = first.ownership as { marker?: string; token?: string; root?: string } | undefined;
    assert.ok(ownership, "S2: a prepared result carries an ownership record");
    assert.equal(ownership.root, first.temp, "S2: the record names the owned subject root");
    assert.match(ownership.token ?? "", /^[0-9a-f]{64}$/, "S2: the token is 256 random bits");
    assert.ok(typeof ownership.marker === "string" && existsSync(ownership.marker), "S2: the marker exists on disk");
    assert.ok(isWithin(ownership.marker, first.temp as string), "S2: the marker is inside the prepared subject root");
    assert.ok(!isWithin(ownership.marker, first.repo as string), "S2: the marker is not in the prepared repository");
    const marker = JSON.parse(readFileSync(ownership.marker, "utf8")) as Record<string, unknown>;
    assert.equal(marker.token, ownership.token);
    assert.equal(marker.preparationId, first.preparationId);
    assert.equal(marker.root, first.temp);
    assert.equal(marker.source, first.source);
    assert.equal(marker.kernelVersion, packageVersion);
    if (posixModes) assert.equal(mode(ownership.marker) & 0o077, 0, "S2: the marker is owner-only");
    const secondOwnership = second.ownership as { token?: string };
    assert.notEqual(second.preparationId, first.preparationId, "S2: each preparation has its own identity");
    assert.notEqual(secondOwnership.token, ownership.token, "S2: each preparation has its own token");
    assert.equal(git(first.repo as string, ["status", "--porcelain", "--untracked-files=all", "--ignored"]), "", "S2: the record does not dirty the prepared repository");
  },

  // S3, I1: preparing current work through the public command leaves the
  // source branch, index, HEAD and working files untouched.
  "S3 current-state preparation leaves the source untouched": () => {
    const source = buildRepo();
    writeFileSync(path.join(source.dir, "a.txt"), "three\n");
    writeFileSync(path.join(source.dir, "new.txt"), "untracked\n");
    const before = sourceState(source.dir);
    const { status, json } = runPrepare(["prepare-subject", "--source", source.dir, "--base", source.base, "--current", "--temp-parent", mkdtempSync(path.join(work, "s3-parent-"))]);
    assert.equal(status, 0, JSON.stringify(json));
    assert.ok(json);
    assert.equal(json.prepared, true);
    assert.equal(json.temporaryCommit, true);
    assert.deepEqual(json.includedUntracked, ["new.txt"]);
    assert.equal(readFileSync(path.join(json.repo as string, "a.txt"), "utf8"), "three\n");
    assert.deepEqual(sourceState(source.dir), before, "S3: the source is untouched");
  },

  // S4: when the only current change is dirty submodule state that the
  // superproject candidate cannot carry, preparation is a successful no-op:
  // prepared false, exit 0, the omission disclosed, and no subject left.
  "S4 no reviewable superproject change is a successful prepared:false no-op": () => {
    const sub = buildRepo();
    const superRepo = mkdtempSync(path.join(work, "s4-super-"));
    git(superRepo, ["init", "-q"]);
    writeFileSync(path.join(superRepo, "ordinary.txt"), "ordinary\n");
    git(superRepo, ["add", "ordinary.txt"]);
    git(superRepo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.dir, "sub"]);
    git(superRepo, ["-c", "user.email=t@conformance", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "super"]);
    const superBase = git(superRepo, ["rev-parse", "HEAD"]);
    writeFileSync(path.join(superRepo, "sub", "nested.txt"), "dirty nested\n");
    const parent = mkdtempSync(path.join(work, "s4-parent-"));
    const before = sourceState(superRepo);
    const { status, json } = runPrepare(["prepare-subject", "--source", superRepo, "--base", superBase, "--current", "--temp-parent", parent]);
    assert.equal(status, 0, JSON.stringify(json));
    assert.ok(json);
    assert.equal(json.prepared, false);
    assert.equal(json.problem, "no-reviewable-superproject-change");
    assert.equal(json.exitCode, 0);
    assert.equal(json.kernelVersion, packageVersion);
    assert.equal(typeof json.preparationId, "string");
    assert.deepEqual(json.omittedEvidence, ['dirty working state in submodule "sub" is excluded from the superproject candidate']);
    for (const key of ["repo", "temp", "candidate", "ownership", "route"]) {
      assert.equal(key in json, false, `S4: a no-op reports no ${key}`);
    }
    assert.deepEqual(readdirSync(parent), [], "S4: no prepared subject survives a no-op");
    assert.deepEqual(sourceState(superRepo), before, "S4: the source is untouched");
  },

  // S5, operational failure vs route: an expected preparation failure is a
  // structured operational failure (exit 21), never a stack trace and never
  // a review route, and it leaves neither a subject nor a source change.
  "S5 expected preparation failures are structured operational failures": () => {
    const source = buildRepo();
    const notRepo = mkdtempSync(path.join(work, "s5-not-repo-"));
    mkdirSync(path.join(source.dir, "nested"));
    const before = sourceState(source.dir);
    const valid = (extra: string[] = []) => ["--source", source.dir, "--base", source.base, "--candidate", source.candidate, ...extra];
    const failures: Array<[string, string[]]> = [
      ["source-unavailable", ["--source", path.join(work, "s5-missing"), "--base", "HEAD", "--current"]],
      ["source-not-repository", ["--source", notRepo, "--base", "HEAD", "--current"]],
      ["source-not-repository-root", ["--source", path.join(source.dir, "nested"), "--base", source.base, "--current"]],
      ["invalid-base", ["--source", source.dir, "--base", "no-such-base", "--current"]],
      ["invalid-candidate", ["--source", source.dir, "--base", source.base, "--candidate", "no-such-candidate"]],
      ["invalid-range", ["--source", source.dir, "--base", source.candidate, "--candidate", source.base]],
      ["temp-parent-inside-source", valid(["--temp-parent", path.join(source.dir, "nested")])],
      ["invalid-temp-parent", valid(["--temp-parent", path.join(work, "s5-no-such-parent")])],
      ["no-reviewable-change", ["--source", source.dir, "--base", source.base, "--current"]]
    ];
    for (const [problem, args] of failures) {
      const parent = mkdtempSync(path.join(work, "s5-parent-"));
      const withParent = args.includes("--temp-parent") ? args : [...args, "--temp-parent", parent];
      const { status, json, stderr } = runPrepare(["prepare-subject", ...withParent]);
      assert.equal(status, 21, `S5 ${problem}: exit 21 (${JSON.stringify(json)} ${stderr})`);
      assert.ok(json, `S5 ${problem}: a structured result`);
      assert.equal(json.prepared, false, `S5 ${problem}`);
      assert.equal(json.problem, problem, `S5 ${problem}: ${JSON.stringify(json)}`);
      assert.equal(json.exitCode, 21, `S5 ${problem}`);
      assert.equal(typeof json.detail, "string", `S5 ${problem}: detail`);
      assert.equal("route" in json, false, `S5 ${problem}: no route`);
      assert.doesNotMatch(stderr, /^\s+at /m, `S5 ${problem}: no stack trace`);
      assert.deepEqual(readdirSync(parent), [], `S5 ${problem}: no prepared subject survives`);
    }
    assert.deepEqual(sourceState(source.dir), before, "S5: the source is untouched");
  },

  // S6: usage errors are distinguishable from operational failures.
  "S6 usage errors exit 64": () => {
    const source = buildRepo();
    for (const args of [
      [],
      ["--source", source.dir],
      ["--source", source.dir, "--base", source.base],
      ["--source", source.dir, "--base", source.base, "--candidate", source.candidate, "--current"],
      ["--source", source.dir, "--base", source.base, "--current", "--bogus"],
      ["--source", source.dir, "--base", source.base, "--candidate"],
      ["--source", source.dir, "--source", source.dir, "--base", source.base, "--current"]
    ]) {
      const { status, stderr } = runPrepare(["prepare-subject", ...args]);
      assert.equal(status, 64, `S6 ${args.join(" ")}: exit 64`);
      assert.match(stderr, /prepare-subject/, "S6: usage names the command");
    }
  },

  // S7: preparation logic is importable, and an unexpected failure is a
  // bounded internal-error result (exit 1) that leaves no subject behind.
  "S7 unexpected preparation failures are internal-error and leave no subject": () => {
    assert.ok(prepareModule, "S7: the preparation logic is importable from src/prepare-subject.ts");
    const source = buildRepo();
    const parent = mkdtempSync(path.join(work, "s7-parent-"));
    const before = sourceState(source.dir);
    const outcome = prepareModule.prepareSubject(
      { source: source.dir, base: source.base, candidate: source.candidate, tempParent: parent },
      { runGit: (cwd, args, input) => {
        if (args[0] === "checkout") throw new Error("checkout exploded");
        return prepareModule.runGit(cwd, args, input);
      } }
    );
    assert.equal(outcome.exitCode, 1);
    assert.equal(outcome.result.prepared, false);
    assert.equal(outcome.result.problem, "internal-error");
    assert.match(String(outcome.result.detail), /checkout exploded/);
    assert.equal("route" in outcome.result, false);
    assert.deepEqual(readdirSync(parent), [], "S7: no prepared subject survives");
    assert.deepEqual(sourceState(source.dir), before, "S7: the source is untouched");
    const ok = prepareModule.prepareSubject({ source: source.dir, base: source.base, candidate: source.candidate, tempParent: parent });
    assert.equal(ok.exitCode, 0);
    assert.equal(ok.result.prepared, true);
  },

  // S8: the bundled skill script stays as a thin wrapper over the public
  // command: same result, same exit codes.
  "S8 the bundled skill script is a thin wrapper over prepare-subject": () => {
    const source = buildRepo();
    const parent = mkdtempSync(path.join(work, "s8-parent-"));
    const args = ["--source", source.dir, "--base", source.base, "--candidate", source.candidate, "--temp-parent", parent];
    const viaCommand = runPrepare(["prepare-subject", ...args]);
    const viaScript = runPrepare(args, { script: true });
    assert.equal(viaScript.status, 0, viaScript.stderr);
    assert.ok(viaCommand.json && viaScript.json);
    assert.deepEqual(Object.keys(viaScript.json).sort(), Object.keys(viaCommand.json).sort(), "S8: the same result fields");
    assert.equal(viaScript.json.kernelVersion, packageVersion);
    assert.equal(viaScript.json.candidateTree, viaCommand.json.candidateTree);
    const notRepo = mkdtempSync(path.join(work, "s8-not-repo-"));
    const failed = runPrepare(["--source", notRepo, "--base", "HEAD", "--current"], { script: true });
    assert.equal(failed.status, 21);
    assert.equal(failed.json?.problem, "source-not-repository");
    assert.equal(runPrepare(["--source", source.dir], { script: true }).status, 64);
  },

  // H1, handoff shape: caller-side importable logic with a thin public
  // command. The command and the module agree, the handoff makes no
  // external critic call (a marker-writing claude and codex first on PATH
  // never run), and it writes nothing into the run directory: it is a
  // command result, not a durable artifact.
  "H1 handoff is importable logic with a thin command and no critic call": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "APPROVED");
    const runDir = path.dirname(run.packetPath as string);
    const before = readdirSync(runDir).sort();
    const fakeBin = mkdtempSync(path.join(work, "h1-bin-"));
    const marker = path.join(work, "h1-critic-ran");
    for (const name of ["claude", "codex"]) {
      writeFileSync(path.join(fakeBin, name), `#!/bin/sh\nprintf ran > '${marker}'\n`, { mode: 0o755 });
    }
    const viaCli = runHandoffCli(
      ["--scope", "accepted", "--preparation", jsonFile("prep", preparation), "--run-result", jsonFile("run", run)],
      { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` }
    );
    assert.equal(viaCli.status, 0, `${viaCli.stderr} ${JSON.stringify(viaCli.json)}`);
    assert.ok(viaCli.json);
    const viaModule = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.deepEqual(viaCli.json, JSON.parse(JSON.stringify(viaModule.result)), "H1: the command prints what the module assembles");
    assert.equal(viaModule.exitCode, 0);
    assert.equal(viaCli.json.command, "handoff");
    assert.equal(existsSync(marker), false, "H1: no external critic was invoked");
    assert.deepEqual(readdirSync(runDir).sort(), before, "H1: nothing is written into the run directory");
  },

  // H2, I9, routes: a complete lifecycle verifies for every route, and the
  // route is the receipt's, verbatim. A verified BLOCKED review is a
  // verified lifecycle: lifecycle integrity and outcome are orthogonal.
  "H2 verified APPROVED, LOOP, BLOCKED and ESCALATE lifecycles": () => {
    for (const status of ["APPROVED", "LOOP", "BLOCKED", "ESCALATE"] as const) {
      const preparation = preparedSubject();
      const { outcome, run } = reviewed(preparation, status);
      assert.equal(outcome.route, status, `H2 ${status}: ${JSON.stringify(outcome.violations ?? outcome.problem)}`);
      const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
      assert.equal(result.lifecycle.state, "verified", `H2 ${status}: ${JSON.stringify(result.lifecycle)}`);
      assert.deepEqual(result.lifecycle.reasons, []);
      assert.equal(exitCode, 0, `H2 ${status}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.review.route, status, `H2 ${status}: the route is preserved`);
      assert.equal(result.review.routeReason, outcome.routeReason);
      assert.equal(result.review.routeSource, "receipt");
      assert.equal(result.review.occurred, true);
      assert.equal(result.verification.state, "verified");
      assert.equal(result.verification.receiptId, (outcome.receipt as { receiptId: string }).receiptId);
      assert.equal(result.preparation.continuity, "verified");
      assert.equal(result.preparation.subjectRecord, "matched");
      assert.equal(result.runResult.continuity, "consistent");
      assert.equal(result.invocation.state, "invoked");
      assert.equal(result.receiptPersistence.atRun, "persisted");
      assert.equal(result.scope.disposition, "accepted");
      assert.equal(result.scope.declaredBy, "caller", "H2: the scope disposition is the caller's declaration");
      if (status !== "APPROVED") assert.ok(Array.isArray(result.review.findings) && result.review.findings.length === 1, `H2 ${status}: findings are reported`);
    }
  },

  // H3, terminal diagnostic progression: a preparation failure still hands
  // off, incomplete, with no route. Declaring acceptance of a scope that
  // never existed is inconsistent.
  "H3 preparation failure hands off incomplete": () => {
    assert.ok(prepareModule);
    const source = buildRepo();
    const failed = prepareModule.prepareSubject({ source: source.dir, base: "no-such-base", candidate: source.candidate, tempParent: mkdtempSync(path.join(work, "h3-parent-")) });
    assert.equal(failed.exitCode, 21);
    const { exitCode, result } = handoff({ scope: "not-reached", preparation: supplied(failed.result) });
    assert.equal(exitCode, 21, "H3: an incomplete handoff fails closed");
    assert.equal(result.lifecycle.state, "incomplete");
    assertReason(result, "preparation-failed", "H3");
    assertReason(result, "scope-not-reached", "H3");
    assertReason(result, "verification-none", "H3");
    assert.equal(result.preparation.status, "failed");
    assert.equal(result.preparation.continuity, "not-checked");
    assert.equal(result.preparation.notCheckedReason, "no-reviewed-subject");
    assert.equal(result.verification.state, "none");
    assert.equal(result.review.route, null, "H3: no route is fabricated");
    assert.equal(result.review.occurred, null, "H3: nothing says whether a review occurred");
    assert.equal(result.invocation.state, "unavailable");
    const accepted = handoff({ scope: "accepted", preparation: supplied(failed.result) });
    assertReason(accepted.result, "scope-inconsistent", "H3 accepted");
  },

  // H4: a rejected scope is never represented as an accepted completed
  // review, whatever the artifacts say. The artifacts are still reported.
  "H4 a rejected scope never yields a verified lifecycle": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "APPROVED");
    const { exitCode, result } = handoff({ scope: "rejected", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(exitCode, 21);
    assert.equal(result.lifecycle.state, "incomplete");
    assertReason(result, "scope-rejected", "H4");
    assert.equal(result.scope.disposition, "rejected");
    assert.equal(result.verification.state, "verified", "H4: the artifacts are still reported");
    assert.equal(result.review.route, "APPROVED", "H4: the route is reported, not rewritten");
  },

  // H5, I8: an operational route-null run failure hands off with no
  // persisted artifacts, no route and the cause as the blocker.
  "H5 operational route-null failure hands off with verification none": () => {
    const preparation = preparedSubject();
    const { outcome, run } = reviewed(preparation, "APPROVED", { intent: intentFor(preparation, { mission: 5 }) });
    assert.equal(outcome.problem, "invalid-intent");
    const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(exitCode, 21);
    assert.equal(result.verification.state, "none");
    assert.equal(result.review.route, null);
    assert.equal(result.review.routeSource, null);
    assert.equal(result.review.occurred, false, "H5: an operational failure produced no review route");
    assert.equal(result.review.blocker.problem, "invalid-intent");
    assert.equal(result.invocation.state, "not-invoked");
    assert.equal(result.runResult.continuity, "consistent");
    assert.equal(result.preparation.continuity, "not-checked");
    assertReason(result, "no-review-occurred", "H5");
    assertReason(result, "verification-none", "H5");
  },

  // H6: a stop before the packet derives no route. It hands off as no
  // review, with the stop as the blocker; no critic was invoked.
  "H6 a pre-packet stop hands off as no review with the stop as its blocker": () => {
    const preparation = preparedSubject();
    writeFileSync(path.join(preparation.repo as string, "stray.txt"), "dirty\n");
    const { outcome, run } = reviewed(preparation, "APPROVED");
    assert.equal(outcome.route, null);
    assert.equal(outcome.problem, "workspace-not-clean");
    const { result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(result.verification.state, "none");
    assert.equal(result.review.route, null);
    assert.equal(result.review.routeReason, null);
    assert.equal(result.review.routeSource, null);
    assert.equal(result.review.occurred, false, "H6: no review route was derived");
    assert.equal(result.review.blocker?.problem, "workspace-not-clean", "H6: the stop is the blocker");
    assert.equal(result.invocation.state, "not-invoked");
    assert.equal(result.lifecycle.state, "incomplete");
    assertReason(result, "no-review-occurred", "H6");
  },

  // H7, I7: an indeterminate invocation state is carried through, never
  // upgraded or invented.
  "H7 indeterminate invocation is carried through": () => {
    const preparation = preparedSubject();
    const { outcome, run } = reviewed(preparation, "APPROVED", {
      resolveRuntime: admitted(stubRuntime({ invoke: () => { throw new Error("invoke failed"); } }))
    });
    assert.equal(outcome.reviewerInvocation, "indeterminate");
    const { result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(result.invocation.state, "indeterminate");
    assert.equal(result.review.route, "BLOCKED");
    assert.equal(result.verification.state, "verified");
  },

  // H8, I9: a receipt persistence failure is packet-only with the
  // unpersisted receipt value kept and its route preserved. The run's
  // unpersisted outcome is historical and its storage failure stays under
  // receiptPersistence, never as the review blocker. Only the same receipt
  // persisted later counts as persistedLater and verifies; a different one
  // does not, and breaks run-result continuity.
  "H8 receipt persistence failure is packet-only and stays historical": () => {
    const preparation = preparedSubject();
    const runs = path.join(work, "h8-runs");
    const store = { ...createFsArtifactStore({ baseDir: runs }), writeReceipt: () => ({ ok: false, problem: "disk-full" }) };
    const { outcome, run } = reviewed(preparation, "APPROVED", { artifactStore: store });
    assert.equal(outcome.receiptPersistence?.state, "unpersisted");
    const unpersisted = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) }).result;
    assert.equal(unpersisted.verification.state, "packet-only");
    assert.equal(unpersisted.verification.unpersistedReceipt.receiptId, (outcome.receipt as { receiptId: string }).receiptId);
    assert.equal(unpersisted.verification.unpersistedReceipt.route, "APPROVED");
    assert.equal(unpersisted.review.route, "APPROVED", "H8: the route survives the persistence failure");
    assert.equal(unpersisted.review.routeSource, "run-result");
    assert.equal(unpersisted.review.occurred, true);
    assert.equal(unpersisted.receiptPersistence.atRun, "unpersisted");
    assert.equal(unpersisted.receiptPersistence.persistedLater, false);
    assert.equal(unpersisted.receiptPersistence.problem, "disk-full", "H8: the storage failure is reported as persistence history");
    assert.equal(unpersisted.review.blocker, null, "H8: a storage failure is not a review blocker");
    assert.equal(unpersisted.lifecycle.state, "incomplete");
    assertReason(unpersisted, "verification-packet-only", "H8");

    const runDir = path.dirname(run.packetPath as string);
    const later = path.join(runDir, "receipt-later.json");
    writeFileSync(later, `${JSON.stringify(run.receipt, null, 2)}\n`);
    const persisted = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run), receiptPath: later }).result;
    assert.equal(persisted.verification.state, "verified", JSON.stringify(persisted.verification));
    assert.equal(persisted.receiptPersistence.atRun, "unpersisted", "H8: the run's outcome is not rewritten");
    assert.equal(persisted.receiptPersistence.persistedLater, true);
    assert.equal(persisted.runResult.continuity, "consistent", JSON.stringify(persisted.runResult));
    assert.equal(persisted.lifecycle.state, "verified");
    assert.equal(persisted.review.routeSource, "receipt");
    assert.equal(persisted.receiptPersistence.problem, "disk-full", "H8: the recovered failure stays visible as history");
    assert.equal(persisted.review.blocker, null, "H8: a recovered storage failure is not the current blocker");

    const other = path.join(runDir, "receipt-other.json");
    writeFileSync(other, `${JSON.stringify({ ...(run.receipt as Record<string, unknown>), createdAt: "2000-01-01T00:00:00.000Z" }, null, 2)}\n`);
    const different = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run), receiptPath: other }).result;
    assert.equal(different.runResult.continuity, "failed", "H8: a different receipt is not the run's receipt");
    assert.equal(different.receiptPersistence.atRun, "unpersisted");
    assert.equal(different.receiptPersistence.persistedLater, false, "H8: a different receipt was not persisted later");
    assert.equal(different.review.route, "APPROVED");
    assert.equal(different.review.routeSource, "receipt", "H8: the persisted receipt stays authoritative for the route");
    assert.equal(different.review.blocker, null);
    assert.equal(different.invocation.state, "unavailable");
    assert.equal(different.lifecycle.state, "incomplete");
  },

  // H9, I9: a persisted receipt that fails verification is reported as
  // such, and its recorded route is not rewritten.
  "H9 a receipt that fails verification keeps its recorded route": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "APPROVED");
    const receiptPath = run.receiptPath as string;
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { subject: Record<string, unknown> };
    receipt.subject.mission = "a different mission";
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(exitCode, 21);
    assert.equal(result.verification.state, "verification-failed");
    assert.ok(result.verification.violations.some((entry: { rule: string }) => entry.rule === "verify.binding.subject.mission"));
    assert.equal(result.review.route, "APPROVED", "H9: the recorded route is unchanged");
    assert.equal(result.review.routeSource, "receipt");
    assertReason(result, "verification-failed", "H9");
  },

  // H10, I7: a lost run result is not reconstructed. Invocation state is
  // unavailable even though the artifacts verify.
  "H10 a lost run result leaves invocation state unavailable": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "APPROVED");
    const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), receiptPath: run.receiptPath as string });
    assert.equal(exitCode, 21);
    assert.equal(result.verification.state, "verified", "H10: the packet defaults to packet.json beside the receipt");
    assert.equal(result.runResult.supplied, false);
    assert.equal(result.runResult.continuity, "unavailable");
    assert.equal(result.invocation.state, "unavailable");
    assert.equal(result.review.route, "APPROVED");
    assert.equal(result.review.occurred, true);
    assertReason(result, "run-result-unavailable", "H10");
  },

  // H11, prepare-only: not a review, and the handoff says so.
  "H11 prepare-only hands off as no review occurred": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "prepare-only");
    const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(exitCode, 21);
    assert.equal(result.verification.state, "packet-only");
    assert.equal(result.review.occurred, false);
    assert.equal(result.review.route, null);
    assert.equal(result.receiptPersistence.atRun, "no-receipt");
    assert.equal(result.verification.unpersistedReceipt, undefined);
    assert.equal(result.preparation.continuity, "verified", "H11: continuity is checked against the persisted packet");
    assertReason(result, "no-review-occurred", "H11");
  },

  // H12, I2: a preparation that is not the reviewed subject breaks
  // preparation continuity; the review route is untouched.
  "H12 preparation and review subject mismatch": () => {
    const first = preparedSubject();
    const second = preparedSubject({}, true);
    const { run } = reviewed(second, "APPROVED");
    const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(first), runResult: supplied(run) });
    assert.equal(exitCode, 21);
    assert.equal(result.preparation.continuity, "failed");
    const rules = (result.preparation.violations as Array<{ rule: string }>).map((entry) => entry.rule);
    for (const rule of ["handoff.preparation.repo", "handoff.preparation.base", "handoff.preparation.candidate"]) {
      assert.ok(rules.includes(rule), `H12: ${rule} in ${JSON.stringify(rules)}`);
    }
    assert.equal(result.review.route, "APPROVED", "H12: the route is untouched");
    assert.equal(result.verification.state, "verified");
    assertReason(result, "preparation-continuity-failed", "H12");
  },

  // H13, I3: every omission preparation reported must reach the persisted
  // packet, by exact string; a missing one is named.
  "H13 a preparation omission missing from the packet breaks continuity": () => {
    assert.ok(prepareModule);
    const sub = buildRepo();
    const superRepo = mkdtempSync(path.join(work, "h13-super-"));
    git(superRepo, ["init", "-q"]);
    writeFileSync(path.join(superRepo, "a.txt"), "one\n");
    git(superRepo, ["add", "a.txt"]);
    git(superRepo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.dir, "sub"]);
    git(superRepo, ["-c", "user.email=t@conformance", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "super"]);
    const superBase = git(superRepo, ["rev-parse", "HEAD"]);
    writeFileSync(path.join(superRepo, "a.txt"), "two\n");
    writeFileSync(path.join(superRepo, "sub", "nested.txt"), "dirty nested\n");
    const prepared = prepareModule.prepareSubject({ source: superRepo, base: superBase, current: true, tempParent: mkdtempSync(path.join(work, "h13-parent-")) });
    assert.equal(prepared.exitCode, 0, JSON.stringify(prepared.result));
    const omission = (prepared.result.omittedEvidence as string[])[0];
    assert.ok(omission, "H13: preparation reports the submodule omission");
    const dropped = reviewed(prepared.result, "APPROVED", { intent: intentFor(prepared.result, { omittedEvidence: [] }) });
    assert.equal(dropped.outcome.route, "APPROVED", JSON.stringify(dropped.outcome.problem ?? dropped.outcome.violations));
    const missing = handoff({ scope: "accepted", preparation: supplied(prepared.result), runResult: supplied(dropped.run) }).result;
    assert.equal(missing.preparation.continuity, "failed");
    const violation = (missing.preparation.violations as Array<{ rule: string; detail: string }>).find((entry) => entry.rule === "handoff.preparation.omittedEvidence");
    assert.ok(violation && violation.detail.includes(omission), `H13: the missing omission is named: ${JSON.stringify(missing.preparation.violations)}`);
    const carried = reviewed(prepared.result, "APPROVED");
    const kept = handoff({ scope: "accepted", preparation: supplied(prepared.result), runResult: supplied(carried.run) }).result;
    assert.equal(kept.preparation.continuity, "verified", JSON.stringify(kept.preparation.violations));
    assert.match(String(kept.preparation.omissionScope), /ignored files/i, "H13: continuity is bounded to reported omissions");
  },

  // H14, authority hierarchy: verified artifacts stitched to a run result
  // from another attempt keep the receipt's route; run-result continuity
  // fails and invocation state is unavailable.
  "H14 a run result from another attempt never overrides verified artifacts": () => {
    const preparation = preparedSubject();
    const first = reviewed(preparation, "LOOP");
    const second = reviewed(preparation, "APPROVED");
    const { exitCode, result } = handoff({
      scope: "accepted",
      preparation: supplied(preparation),
      runResult: supplied(first.run),
      packetPath: second.run.packetPath as string,
      receiptPath: second.run.receiptPath as string
    });
    assert.equal(exitCode, 21);
    assert.equal(result.verification.state, "verified");
    assert.equal(result.review.route, "APPROVED", "H14: the receipt's route stands");
    assert.equal(result.review.routeSource, "receipt");
    assert.equal(result.runResult.continuity, "failed");
    assert.ok((result.runResult.violations as unknown[]).length > 0);
    assert.equal(result.invocation.state, "unavailable");
    assert.equal(result.lifecycle.state, "incomplete");
    assertReason(result, "run-result-continuity-failed", "H14");

    // A failed run result from another attempt contributes no blocker.
    const failedRun = reviewed(preparation, "APPROVED", { intent: intentFor(preparation, { mission: 5 }) });
    assert.equal(failedRun.run.problem, "invalid-intent");
    const stitchedFailure = handoff({
      scope: "accepted",
      preparation: supplied(preparation),
      runResult: supplied(failedRun.run),
      packetPath: second.run.packetPath as string,
      receiptPath: second.run.receiptPath as string
    }).result;
    assert.equal(stitchedFailure.runResult.continuity, "failed");
    assert.equal(stitchedFailure.review.route, "APPROVED");
    assert.equal(stitchedFailure.review.blocker, null, "H14: an inconsistent run result contributes no blocker");
    assert.equal(stitchedFailure.invocation.state, "unavailable");

    // Without a receipt, an inconsistent run result does not supply the
    // blocker either: a pre-packet stop from another attempt stitched to a
    // prepare-only packet reports no route and no blocker.
    const dirty = preparedSubject();
    const stray = path.join(dirty.repo as string, "stray.txt");
    writeFileSync(stray, "dirty\n");
    const blockedRun = reviewed(dirty, "APPROVED");
    assert.equal(blockedRun.run.problem, "workspace-not-clean");
    const prepareOnly = reviewed(preparation, "prepare-only");
    const stitchedBlocked = handoff({
      scope: "accepted",
      runResult: supplied(blockedRun.run),
      packetPath: prepareOnly.run.packetPath as string
    }).result;
    assert.equal(stitchedBlocked.runResult.continuity, "failed");
    assert.equal(stitchedBlocked.verification.state, "packet-only");
    assert.equal(stitchedBlocked.review.route, null, "H14: an inconsistent run result supplies no route");
    assert.equal(stitchedBlocked.review.routeSource, null);
    assert.equal(stitchedBlocked.review.blocker, null);
  },

  // H15, equivalent preparation: without a TORTURE preparation result,
  // continuity is not-checked. The command succeeds, but the lifecycle is
  // unverified even though the artifacts verify.
  "H15 no preparation result is not-checked and never a verified lifecycle": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "APPROVED");
    const { exitCode, result } = handoff({ scope: "accepted", runResult: supplied(run) });
    assert.equal(exitCode, 0, "H15: not-checked does not fail the command");
    assert.equal(result.preparation.supplied, false);
    assert.equal(result.preparation.continuity, "not-checked");
    assert.equal(result.preparation.notCheckedReason, "no-preparation-result");
    assert.equal(result.verification.state, "verified");
    assert.equal(result.lifecycle.state, "unverified");
    assert.deepEqual(result.lifecycle.reasons, ["preparation-continuity-not-checked"]);
    assert.equal(result.remainingState.preparedSubject, null);
  },

  // H16: superficially similar artifact states stay distinguishable.
  // packet-only means a packet was read and passes its own validation with
  // no persisted receipt; a packet that cannot be read or does not validate
  // is none, with the read or validation failure named; a receipt whose
  // receipt or packet cannot be read is receipt-unverified.
  "H16 packet-only, none, unreadable packets and receipt-unverified stay distinct": () => {
    const preparation = preparedSubject();
    const store = { ...createFsArtifactStore({ baseDir: path.join(work, "h16-runs") }), writeReceipt: () => ({ ok: false, problem: "disk-full" }) };
    const failedWrite = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(reviewed(preparation, "APPROVED", { artifactStore: store }).run) }).result;
    const prepareOnly = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(reviewed(preparation, "prepare-only").run) }).result;
    const { run } = reviewed(preparation, "APPROVED");
    writeFileSync(run.receiptPath as string, "{ not json");
    const unreadable = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) }).result;
    assert.equal(failedWrite.verification.state, "packet-only");
    assert.equal(prepareOnly.verification.state, "packet-only");
    assert.equal(unreadable.verification.state, "receipt-unverified");
    assert.equal(failedWrite.review.occurred, true);
    assert.equal(prepareOnly.review.occurred, false);
    assert.ok(failedWrite.verification.unpersistedReceipt);
    assert.equal(prepareOnly.verification.unpersistedReceipt, undefined);
    assert.equal(unreadable.review.route, "APPROVED", "H16: the run result's route stands when the receipt cannot be read");
    assertReason(unreadable, "verification-receipt-unverified", "H16");
    assert.deepEqual(prepareOnly.verification.packetViolations, [], "H16: a valid packet with no receipt is packet-only");

    // No packet at all.
    const operational = reviewed(preparation, "APPROVED", { intent: intentFor(preparation, { mission: 5 }) });
    const noPacket = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(operational.run) }).result;
    assert.equal(noPacket.verification.state, "none");
    assert.equal(noPacket.verification.packetPath, null);
    assert.deepEqual(noPacket.verification.packetViolations, []);

    // A packet path that names a missing, unparseable or self-inconsistent
    // packet is not packet-only.
    const packetRules = (result: HandoffResult): string[] => (result.verification.packetViolations as Array<{ rule: string }>).map((entry) => entry.rule);
    const missing = reviewed(preparation, "prepare-only").run;
    rmSync(missing.packetPath as string);
    const missingPacket = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(missing) }).result;
    assert.equal(missingPacket.verification.state, "none", "H16: a missing packet is not packet-only");
    assert.equal(missingPacket.verification.packetPath, missing.packetPath, "H16: the named packet path is still reported");
    assert.ok(packetRules(missingPacket).includes("handoff.packet.unreadable"), JSON.stringify(missingPacket.verification));
    assertReason(missingPacket, "verification-none", "H16 missing packet");
    const garbled = reviewed(preparation, "prepare-only").run;
    writeFileSync(garbled.packetPath as string, "{ not json");
    const garbledPacket = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(garbled) }).result;
    assert.equal(garbledPacket.verification.state, "none");
    assert.ok(packetRules(garbledPacket).includes("handoff.packet.unreadable"));
    const altered = reviewed(preparation, "prepare-only").run;
    const alteredPacket = JSON.parse(readFileSync(altered.packetPath as string, "utf8")) as Record<string, unknown>;
    writeFileSync(altered.packetPath as string, JSON.stringify({ ...alteredPacket, mission: "altered" }));
    const alteredResult = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(altered) }).result;
    assert.equal(alteredResult.verification.state, "none", "H16: a packet that fails its own validation is not packet-only");
    assert.ok(packetRules(alteredResult).includes("packet.binding.packetSha256"), JSON.stringify(alteredResult.verification));

    // A receipt whose packet cannot be read.
    const orphan = reviewed(preparation, "APPROVED").run;
    rmSync(orphan.packetPath as string);
    const orphaned = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(orphan) }).result;
    assert.equal(orphaned.verification.state, "receipt-unverified");
    assert.ok((orphaned.verification.violations as Array<{ rule: string }>).some((entry) => entry.rule === "handoff.packet.unreadable"));
  },

  // H17, ownership: a supplied preparation result is cross-checked against
  // the subject's own record while the subject exists. A removed subject is
  // not a failure, but the lifecycle can no longer be newly verified.
  "H17 the preparation record is cross-checked and its absence is unverified": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "APPROVED");
    const ownership = preparation.ownership as { marker: string; token: string; root: string };
    const present = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) }).result;
    assert.equal(present.remainingState.preparedSubject.root, ownership.root);
    assert.equal(present.remainingState.preparedSubject.present, true);
    assert.deepEqual(present.remainingState.preparedSubject.ownership, ownership);

    const tampered = { ...preparation, ownership: { ...ownership, token: "0".repeat(64) } };
    const forged = handoff({ scope: "accepted", preparation: supplied(tampered), runResult: supplied(run) }).result;
    assert.equal(forged.preparation.subjectRecord, "mismatch");
    assert.equal(forged.preparation.continuity, "failed");
    assert.equal(forged.lifecycle.state, "incomplete");

    rmSync(ownership.root, { recursive: true, force: true });
    const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(result.preparation.subjectRecord, "absent");
    assert.equal(result.preparation.continuity, "verified", "H17: the supplied values still match the review");
    assert.equal(result.verification.state, "verified", "H17: the durable artifacts survive subject disposal");
    assert.equal(result.lifecycle.state, "unverified", "H17: an absent record is not evidence");
    assert.deepEqual(result.lifecycle.reasons, ["preparation-subject-record-unavailable"]);
    assert.equal(exitCode, 0, "H17: absence is not a failure");
    assert.equal(result.remainingState.preparedSubject.present, false);
  },

  // H18, I8: every handoff conveys that TORTURE grants no workflow
  // authority, and none carries an actionable flag. Usage errors exit 64.
  "H18 every handoff states the authority boundary and has no actionable flag": () => {
    assert.ok(handoffs.length > 0, "H18: handoff results were observed");
    for (const result of handoffs) {
      assert.deepEqual(result.authority?.granted, [], "H18: nothing is granted");
      for (const action of ["repair", "replay", "re-review", "commit-source-changes", "merge", "deploy", "continue-workflow"]) {
        assert.ok((result.authority?.notGranted as string[] | undefined)?.includes(action), `H18: ${action} is not granted`);
      }
      assert.equal(typeof result.authority?.statement, "string");
      assert.equal(hasKey(result, "actionable"), false, "H18: no actionable flag");
    }
    // The boundary cannot be weakened through one result: mutation attempts
    // fail, and a later handoff still grants nothing.
    const first = handoff({ scope: "not-reached" }).result;
    const expected = ["repair", "replay", "re-review", "commit-source-changes", "merge", "deploy", "continue-workflow"];
    const attempts: Array<() => void> = [
      () => { (first.authority.granted as string[]).push("merge"); },
      () => { (first.authority.notGranted as string[]).splice(0); },
      () => { (first.authority.notGranted as string[])[0] = "nothing"; },
      () => { first.authority.statement = "TORTURE grants merge authority"; },
      () => { first.authority.granted = ["merge"]; }
    ];
    for (const attempt of attempts) {
      try {
        attempt();
      } catch {
        // A frozen boundary refuses the write; either way the check below decides.
      }
    }
    const second = handoff({ scope: "not-reached" }).result;
    assert.deepEqual(second.authority.granted, [], "H18: no authority leaks into a later handoff");
    assert.deepEqual(second.authority.notGranted, expected, "H18: every action stays not granted in a later handoff");
    assert.doesNotMatch(String(second.authority.statement), /grants merge/);
    assert.deepEqual(first.authority.granted, [], "H18: the mutated result still grants nothing");
    assert.deepEqual(first.authority.notGranted, expected, "H18: the mutated result still withholds every action");
    for (const args of [[], ["--scope"], ["--scope", "approved"], ["--scope", "accepted", "--bogus"], ["--scope", "accepted", "--scope", "rejected"], ["--scope", "accepted", "--receipt"]]) {
      const { status, stderr } = runHandoffCli(args);
      assert.equal(status, 64, `H18 ${args.join(" ")}: exit 64`);
      assert.match(stderr, /handoff/, "H18: usage names the command");
    }
  },

  // H19, provenance: preparation and review kernel versions are reported;
  // a difference is provenance, not a defect.
  "H19 differing preparation and review versions are reported, not failed": () => {
    const preparation = preparedSubject({ kernelVersionReader: () => "0.0.0-older" });
    const { run } = reviewed(preparation, "APPROVED");
    const { exitCode, result } = handoff({ scope: "claims-narrowed", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(result.provenance.preparationKernelVersion, "0.0.0-older");
    assert.equal(result.provenance.reviewKernelVersion, packageVersion);
    assert.equal(result.provenance.versionsDiffer, true);
    assert.equal(result.provenance.reviewer.runtime, "stub");
    assert.equal(result.kernelVersion, packageVersion);
    assert.equal(result.lifecycle.state, "verified", JSON.stringify(result.lifecycle));
    assert.equal(result.scope.disposition, "claims-narrowed");
    assert.equal(exitCode, 0);
  },

  // H20, prepare-only (docs/integration-protocol.md "Prepare-only"): a
  // prepare-only run that stopped, before or after its checks, is not a
  // review and is not handed off as one. The handoff takes no route from a
  // prepare-only run result; the stop is the blocker. A live run with the
  // same stop keeps its route (H6).
  "H20 a stopped prepare-only run hands off as no review": () => {
    const stops: Array<[string, (preparation: Record<string, unknown>) => Partial<CycleOptions>]> = [
      ["workspace-not-clean", (preparation) => {
        writeFileSync(path.join(preparation.repo as string, "stray.txt"), "dirty\n");
        return {};
      }],
      ["packet-over-budget", () => ({ maxPacketBytes: 10 })]
    ];
    for (const [problem, options] of stops) {
      const preparation = preparedSubject();
      const { outcome, run } = reviewed(preparation, "prepare-only", options(preparation));
      assert.equal(outcome.problem, problem, `H20 ${problem}: ${JSON.stringify(outcome)}`);
      const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
      assert.equal(exitCode, 21);
      assert.equal(result.lifecycle.state, "incomplete");
      assertReason(result, "no-review-occurred", `H20 ${problem}`);
      assert.equal(result.review.occurred, false, `H20 ${problem}: no review occurred`);
      assert.equal(result.review.route, null, `H20 ${problem}: no review route is handed off`);
      assert.equal(result.review.routeReason, null);
      assert.equal(result.review.routeSource, null);
      assert.deepEqual(result.review.blocker?.problem, problem, `H20 ${problem}: the stop is the blocker`);
      assert.equal(result.verification.state, "none");
      assert.equal(result.invocation.state, "not-invoked");
      assert.equal(result.runResult.continuity, "consistent");
    }
  },

  // H21-H26, refused judgments: the handoff carries the persisted receipt's
  // recorded validation as review.judgmentValidation, so a BLOCKED
  // invalid-judgment handoff names the admission rules that refused the
  // judgment instead of an empty findings list and a null blocker. It is
  // the receipt's record, verbatim. For a receipt that records a judgment,
  // verification.state says whether its validity flag and rule ids were
  // re-derived; for one that records none, H26 pins that the rule ids are not.
  // Reference: docs/integration-protocol.md "Verification and handoff".

  // H21: an APPROVED judgment against a failing declared check is refused,
  // and the handoff names the rule. findings stays the refused judgment's
  // own (empty) list.
  "H21 a refused approval hands off the admission rule that refused it": () => {
    const preparation = preparedSubject();
    const { outcome, run } = reviewed(preparation, "APPROVED", { intent: intentFor(preparation, { checks: [{ command: "cat a.txt" }, { command: "exit 3" }] }) });
    assert.equal(outcome.routeReason, "invalid-judgment", `H21: ${JSON.stringify(outcome.violations ?? outcome.problem)}`);
    const { exitCode, result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(exitCode, 0);
    assert.equal(result.lifecycle.state, "verified", JSON.stringify(result.lifecycle));
    assert.equal(result.verification.state, "verified");
    assert.equal(result.review.route, "BLOCKED");
    assert.equal(result.review.routeReason, "invalid-judgment");
    assert.equal(result.review.judgmentValidation?.valid, false, `H21: ${JSON.stringify(result.review)}`);
    assert.ok(
      (result.review.judgmentValidation.violations as Array<{ rule: string }>).some((entry) => entry.rule === "judgment.contradiction.approvedWithFailedPacketEvidence"),
      `H21: the refusing rule is handed off: ${JSON.stringify(result.review.judgmentValidation)}`
    );
    const receipt = JSON.parse(readFileSync(run.receiptPath as string, "utf8")) as { validation: unknown };
    assert.deepEqual(result.review.judgmentValidation, receipt.validation, "H21: the receipt's validation, verbatim");
    assert.deepEqual(result.review.findings, [], "H21: findings are unchanged: the refused judgment recorded none");
    assert.equal(result.review.blocker, null, "H21: the blocker is unchanged");
  },

  // H22: an admitted judgment hands off its validation too.
  "H22 an admitted judgment hands off valid validation": () => {
    const preparation = preparedSubject();
    const { run } = reviewed(preparation, "APPROVED");
    const { result } = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(result.review.route, "APPROVED");
    assert.equal(result.verification.state, "verified");
    assert.deepEqual(result.review.judgmentValidation, { valid: true, violations: [] });
  },

  // H23: receipts written by earlier kernels (frozen, never edited) hand
  // off with the validation they record, the pre-review skip receipt
  // included.
  "H23 frozen receipts hand off their recorded validation": () => {
    const compat = path.join(root, "fixtures", "receipt-compat");
    let count = 0;
    for (const version of readdirSync(compat, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      for (const scenario of readdirSync(path.join(compat, version.name), { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
        const dir = path.join(compat, version.name, scenario.name);
        const receiptPath = path.join(dir, "receipt.json");
        const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { validation: unknown };
        const { result } = handoff({ scope: "accepted", packetPath: path.join(dir, "packet.json"), receiptPath });
        const label = `H23 ${version.name}/${scenario.name}`;
        assert.equal(result.verification.state, "verified", `${label}: ${JSON.stringify(result.verification.violations)}`);
        assert.deepEqual(result.review.judgmentValidation, receipt.validation, `${label}: the recorded validation, verbatim`);
        count += 1;
      }
    }
    assert.ok(count > 0);
  },

  // H24: with no persisted receipt there is no recorded validation to
  // relay. That includes a receipt the run could not persist: the run
  // result's own violations are not verified from a persisted receipt, so
  // the handoff does not promote them.
  "H24 without a persisted receipt judgmentValidation is null": () => {
    const prepareOnly = preparedSubject();
    const prepared = handoff({ scope: "accepted", preparation: supplied(prepareOnly), runResult: supplied(reviewed(prepareOnly, "prepare-only").run) }).result;
    assert.equal(prepared.verification.state, "packet-only");
    assert.equal(prepared.review.judgmentValidation, null, "H24 prepare-only");

    const invalidIntent = preparedSubject();
    const operational = handoff({ scope: "accepted", preparation: supplied(invalidIntent), runResult: supplied(reviewed(invalidIntent, "APPROVED", { intent: intentFor(invalidIntent, { mission: 5 }) }).run) }).result;
    assert.equal(operational.review.blocker?.problem, "invalid-intent");
    assert.equal(operational.review.judgmentValidation, null, "H24 route-null operational failure");

    const dirty = preparedSubject();
    writeFileSync(path.join(dirty.repo as string, "stray.txt"), "dirty\n");
    const prePacket = handoff({ scope: "accepted", preparation: supplied(dirty), runResult: supplied(reviewed(dirty, "APPROVED").run) }).result;
    assert.equal(prePacket.review.blocker?.problem, "workspace-not-clean");
    assert.equal(prePacket.review.judgmentValidation, null, "H24 pre-packet stop");

    const unstored = preparedSubject();
    const store = { ...createFsArtifactStore({ baseDir: path.join(work, "h24-runs") }), writeReceipt: () => ({ ok: false, problem: "disk-full" }) };
    const { run } = reviewed(unstored, "APPROVED", { artifactStore: store, intent: intentFor(unstored, { checks: [{ command: "cat a.txt" }, { command: "exit 3" }] }) });
    assert.equal(run.routeReason, "invalid-judgment");
    assert.ok(Array.isArray(run.violations) && run.violations.length > 0, "H24: the run result still carries its own violations");
    const unpersisted = handoff({ scope: "accepted", preparation: supplied(unstored), runResult: supplied(run) }).result;
    assert.equal(unpersisted.receiptPersistence.atRun, "unpersisted");
    assert.equal(unpersisted.review.judgmentValidation, null, "H24 unpersisted receipt");
  },

  // H25: a readable receipt that fails verification still hands off what it
  // records, and verification.state keeps it apart from verified
  // validation; the field is never rewritten. For this judgment-bearing
  // receipt verification binds the validity flag and the ordered rule ids,
  // not the detail wording, so a receipt whose detail alone differs still
  // verifies.
  "H25 recorded validation stays distinguishable from verified validation": () => {
    const frozen = path.join(root, "fixtures", "receipt-compat", "v1.4", "approved-with-failed-check");
    const packetPath = path.join(frozen, "packet.json");
    const original = JSON.parse(readFileSync(path.join(frozen, "receipt.json"), "utf8")) as { validation: { valid: boolean; violations: Array<{ rule: string; detail: string }> } };
    const altered = (change: (entry: { rule: string; detail: string }) => { rule: string; detail: string }) => ({
      ...original,
      validation: { ...original.validation, violations: original.validation.violations.map(change) }
    });

    const wrongRule = altered((entry) => ({ ...entry, rule: "judgment.contradiction.approvedWithFinding" }));
    const unverified = handoff({ scope: "accepted", packetPath, receiptPath: jsonFile("h25-rule", wrongRule) }).result;
    assert.equal(unverified.verification.state, "verification-failed");
    assert.ok((unverified.verification.violations as Array<{ rule: string }>).some((entry) => entry.rule === "verify.judgment.validation"), JSON.stringify(unverified.verification.violations));
    assert.deepEqual(unverified.review.judgmentValidation, wrongRule.validation, "H25: the recorded validation is relayed, not replaced by a re-derived one");

    const reworded = altered((entry) => ({ ...entry, detail: "reworded by a later kernel" }));
    const verified = handoff({ scope: "accepted", packetPath, receiptPath: jsonFile("h25-detail", reworded) }).result;
    assert.equal(verified.verification.state, "verified", "H25: detail wording is not part of what verification binds");
    assert.deepEqual(verified.review.judgmentValidation, reworded.validation, "H25: the detail is the receipt's own wording");
  },

  // H26: a receipt that records no judgment (here the pre-review
  // prompt-unavailable skip) has nothing to re-validate, so verify checks
  // its validity flag is false and its route, not its rule ids: a
  // schema-valid receipt whose recorded rule id was changed still verifies,
  // and the handoff relays the changed rule. The documentation must not
  // claim verification confirmed rule ids for such a receipt. This pins
  // current verify behaviour; it is not a request to tighten it.
  // Reference: docs/integration-protocol.md "Handoff interface";
  // src/verify.ts, the judgment === null path.
  "H26 verification of a receipt with no judgment does not confirm its rule ids": () => {
    const frozen = path.join(root, "fixtures", "receipt-compat", "v1.4", "blocked-before-review");
    const packetPath = path.join(frozen, "packet.json");
    const original = JSON.parse(readFileSync(path.join(frozen, "receipt.json"), "utf8")) as { judgment: unknown; routeReason: string; validation: { valid: boolean; violations: Array<{ rule: string; detail: string }> } };
    assert.equal(original.judgment, null, "H26: the frozen receipt records no judgment");
    assert.equal(original.routeReason, "prompt-unavailable");
    const changed = {
      ...original,
      validation: { valid: false, violations: original.validation.violations.map((entry) => ({ ...entry, rule: "judgment.contradiction.approvedWithFinding" })) }
    };
    const { result } = handoff({ scope: "accepted", packetPath, receiptPath: jsonFile("h26-rule", changed) });
    assert.equal(result.verification.state, "verified", `H26: rule ids are not re-derived without a judgment: ${JSON.stringify(result.verification.violations)}`);
    assert.deepEqual(result.review.judgmentValidation, changed.validation, "H26: the changed rule is relayed as recorded");
    assert.equal(result.review.findings, null, "H26: findings is null when the receipt records no judgment");

    const claimsValid = { ...original, validation: { valid: true, violations: [] } };
    const refused = handoff({ scope: "accepted", packetPath, receiptPath: jsonFile("h26-valid", claimsValid) }).result;
    assert.equal(refused.verification.state, "verification-failed", "H26: the validity flag is still checked");
    assert.ok((refused.verification.violations as Array<{ rule: string }>).some((entry) => entry.rule === "verify.skip.validation"), JSON.stringify(refused.verification.violations));
  },

  // C1, I11: a valid owned subject is removed through a thin public
  // command backed by importable logic. The source is untouched, no
  // external critic runs (a marker-writing claude and codex first on PATH
  // never run), and the result carries no route and no authority.
  "C1 a valid owned subject is removed with no critic call": () => {
    const preparation = preparedSubject();
    const before = sourceState(preparation.source as string);
    const fakeBin = mkdtempSync(path.join(work, "c1-bin-"));
    const marker = path.join(work, "c1-critic-ran");
    for (const name of ["claude", "codex"]) {
      writeFileSync(path.join(fakeBin, name), `#!/bin/sh\nprintf ran > '${marker}'\n`, { mode: 0o755 });
    }
    const viaCli = runCleanupCli(["--preparation", jsonFile("c1", preparation)], { ...envWith({ TORTURE_HOME: cleanupHome }), PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` });
    assert.equal(viaCli.status, 0, `${viaCli.stdout}${viaCli.stderr}`);
    assert.ok(viaCli.json);
    assert.equal(viaCli.json.command, "cleanup-subject");
    assert.equal(viaCli.json.cleanup, "removed");
    assert.equal(viaCli.json.preparationId, preparation.preparationId);
    assert.equal(viaCli.json.root, preparation.temp);
    assert.equal(existsSync(preparation.temp as string), false, "C1: the subject root is gone");
    assert.deepEqual(sourceState(preparation.source as string), before, "C1: the source is untouched");
    assert.equal(existsSync(marker), false, "C1: no external critic was invoked");
    const second = preparedSubject();
    const viaModule = cleanup(second);
    assertRemoved(viaModule, second, "C1 via module");
    assert.deepEqual(Object.keys(viaCli.json).sort(), Object.keys(JSON.parse(JSON.stringify(viaModule.result)) as object).sort(), "C1: the command prints what the module returns");
    for (const result of [viaCli.json, viaModule.result]) {
      for (const key of ["route", "routeReason", "actionable", "authority"]) {
        assert.equal(hasKey(result, key), false, `C1: no ${key} in a cleanup result`);
      }
    }
  },

  // C2: a wrong token refuses, and no token value is ever printed.
  "C2 a wrong token refuses without printing either token": () => {
    const preparation = preparedSubject();
    const before = snapshot(preparation.temp as string);
    const wrong = "0".repeat(64);
    const forged = withOwnership(preparation, { token: wrong });
    const real = (preparation.ownership as { token: string }).token;
    const outcome = cleanup(forged);
    assertRefused(outcome, "marker-mismatch", "C2");
    const viaCli = runCleanupCli(["--preparation", jsonFile("c2", forged)]);
    assert.equal(viaCli.status, 21);
    for (const text of [JSON.stringify(outcome.result), viaCli.stdout, viaCli.stderr]) {
      assert.equal(text.includes(real), false, "C2: the marker's token is not printed");
      assert.equal(text.includes(wrong), false, "C2: the supplied token is not printed");
    }
    assert.deepEqual(snapshot(preparation.temp as string), before, "C2: the subject is intact");
  },

  // C3: a wrong preparationId refuses.
  "C3 a wrong preparationId refuses": () => {
    const preparation = preparedSubject();
    const before = snapshot(preparation.temp as string);
    assertRefused(cleanup({ ...preparation, preparationId: "00000000-0000-4000-8000-000000000000" }), "marker-mismatch", "C3");
    assert.deepEqual(snapshot(preparation.temp as string), before, "C3: the subject is intact");
  },

  // C4: the marker must record the requested root, and the preparation
  // result's ownership record must name its own subject root and marker.
  "C4 a root mismatch refuses": () => {
    const preparation = preparedSubject();
    const elsewhere = mkdtempSync(path.join(work, "c4-elsewhere-"));
    const forgeries: Array<[string, Record<string, unknown>]> = [
      ["preparation-invalid", withOwnership(preparation, { root: elsewhere })],
      ["preparation-invalid", withOwnership(preparation, { marker: path.join(elsewhere, "torture-ownership.json") })],
      ["preparation-invalid", { ...preparation, temp: elsewhere }]
    ];
    const before = snapshot(preparation.temp as string);
    for (const [problem, forged] of forgeries) assertRefused(cleanup(forged), problem, `C4 ${problem}`);
    rewriteMarker(preparation, { root: elsewhere });
    const recorded = snapshot(preparation.temp as string);
    assertRefused(cleanup(preparation), "marker-mismatch", "C4 marker root");
    assert.deepEqual(snapshot(preparation.temp as string), recorded, "C4: the subject is intact");
    assert.notDeepEqual(recorded, before);
  },

  // C5, I11: an unmarked torture-review-* directory beside a real subject
  // is never owned, whatever its name or location.
  "C5 an unmarked torture-review directory is refused": () => {
    const preparation = preparedSubject();
    const unmarked = mkdtempSync(path.join(path.dirname(preparation.temp as string), "torture-review-"));
    mkdirSync(path.join(unmarked, "repo"));
    writeFileSync(path.join(unmarked, "repo", "keep.txt"), "keep\n");
    const before = snapshot(unmarked);
    const subject = snapshot(preparation.temp as string);
    const forged = { ...withOwnership(preparation, { root: unmarked, marker: path.join(unmarked, "torture-ownership.json") }), temp: unmarked, repo: path.join(unmarked, "repo") };
    assertRefused(cleanup(forged), "marker-absent", "C5");
    assert.deepEqual(snapshot(unmarked), before, "C5: the unmarked directory is intact");
    assert.deepEqual(snapshot(preparation.temp as string), subject, "C5: the neighbouring subject is intact");
  },

  // C6: substitutions already in place when cleanup is called. Concurrent
  // same-user races are out of scope.
  "C6 symlink and path substitutions in place are refused": () => {
    // The root replaced by a symlink to another valid marked subject.
    const first = preparedSubject();
    const other = preparedSubject();
    const moved = `${first.temp as string}-moved`;
    renameSync(first.temp as string, moved);
    symlinkSync(other.temp as string, first.temp as string);
    const otherBefore = snapshot(other.temp as string);
    const movedBefore = snapshot(moved);
    assertRefused(cleanup(first), "subject-root-not-canonical", "C6 symlinked root");
    assert.deepEqual(snapshot(other.temp as string), otherBefore, "C6: the symlink target subject is intact");
    assert.deepEqual(snapshot(moved), movedBefore, "C6: the moved subject is intact");
    assert.equal(lstatSync(first.temp as string).isSymbolicLink(), true, "C6: the symlink itself is left");

    // The marker replaced by a symlink to a matching marker elsewhere.
    const linked = preparedSubject();
    const marker = (linked.ownership as { marker: string }).marker;
    const copy = path.join(work, "c6-marker-copy.json");
    writeFileSync(copy, readFileSync(marker));
    unlinkSync(marker);
    symlinkSync(copy, marker);
    const linkedBefore = snapshot(linked.temp as string);
    assertRefused(cleanup(linked), "marker-not-regular-file", "C6 symlinked marker");
    assert.deepEqual(snapshot(linked.temp as string), linkedBefore, "C6: the subject with a symlinked marker is intact");
    assert.ok(existsSync(copy), "C6: the marker copy is intact");

    // An ancestor of the root replaced by a symlink after preparation.
    const parent = realpathSync(mkdtempSync(path.join(work, "c6-parent-")));
    const ancestor = preparedIn(parent);
    const relocated = `${parent}-real`;
    renameSync(parent, relocated);
    symlinkSync(relocated, parent);
    const relocatedBefore = snapshot(relocated);
    assertRefused(cleanup(ancestor), "subject-root-not-canonical", "C6 symlinked ancestor");
    assert.deepEqual(snapshot(relocated), relocatedBefore, "C6: the subject behind the symlinked ancestor is intact");

    // A symlink inside the review repository is unlinked, never followed.
    const inner = preparedSubject();
    const outsideFile = path.join(work, "c6-outside.txt");
    const outsideDir = mkdtempSync(path.join(work, "c6-outside-dir-"));
    writeFileSync(outsideFile, "outside\n");
    writeFileSync(path.join(outsideDir, "kept.txt"), "kept\n");
    symlinkSync(outsideFile, path.join(inner.repo as string, "file-link"));
    symlinkSync(outsideDir, path.join(inner.repo as string, "dir-link"));
    assertRemoved(cleanup(inner), inner, "C6 inner symlinks");
    assert.equal(readFileSync(outsideFile, "utf8"), "outside\n", "C6: a symlinked file outside survives");
    assert.equal(readFileSync(path.join(outsideDir, "kept.txt"), "utf8"), "kept\n", "C6: a symlinked directory outside survives");
  },

  // C7, I1: the source is never the target. Each forged subject carries a
  // matching marker, so only the location check can refuse it.
  "C7 a root overlapping the source is refused": () => {
    const equal = buildRepo();
    const equalForged = forgeOwned(equal.dir, realpathSync(equal.dir));
    const equalBefore = snapshot(equal.dir);
    assertRefused(cleanup(equalForged), "target-overlaps-source", "C7 root is the source");
    assert.deepEqual(snapshot(equal.dir), equalBefore, "C7: the source is intact");

    const outer = buildRepo();
    const inside = path.join(outer.dir, "nested");
    mkdirSync(inside);
    const insideForged = forgeOwned(inside, realpathSync(outer.dir));
    const outerBefore = snapshot(outer.dir);
    assertRefused(cleanup(insideForged), "target-overlaps-source", "C7 root inside the source");
    assert.deepEqual(snapshot(outer.dir), outerBefore, "C7: the source around the root is intact");

    const preparation = preparedSubject();
    rewriteMarker(preparation, { source: preparation.repo });
    const ancestorBefore = snapshot(preparation.temp as string);
    assertRefused(cleanup({ ...preparation, source: preparation.repo }), "target-overlaps-source", "C7 root contains the source");
    assert.deepEqual(snapshot(preparation.temp as string), ancestorBefore, "C7: the root containing the source is intact");
  },

  // C8, I11: durable run artifacts survive. A run directory written inside
  // the subject root refuses the cleanup, and so does a root that is,
  // contains or lies inside the default artifact root.
  "C8 durable artifacts are never removed": () => {
    const preparation = preparedSubject();
    const { outcome } = reviewed(preparation, "prepare-only", { artifactStore: undefined, outDir: path.join(preparation.temp as string, "out") });
    assert.ok(outcome.packetPath !== undefined && isWithin(outcome.packetPath, preparation.temp as string), "C8: run accepts --out beside the review repository");
    const before = snapshot(preparation.temp as string);
    assertRefused(cleanup(preparation), "unexpected-subject-content", "C8 run directory in the subject");
    assert.deepEqual(snapshot(preparation.temp as string), before, "C8: the packet and subject are intact");

    const containing = preparedSubject();
    const containingBefore = snapshot(containing.temp as string);
    assertRefused(cleanup(containing, { env: envWith({ TORTURE_HOME: path.join(containing.temp as string, "home") }) }), "target-overlaps-artifact-root", "C8 root contains the artifact root");
    assert.deepEqual(snapshot(containing.temp as string), containingBefore, "C8: the subject containing the artifact root is intact");

    const home = realpathSync(mkdtempSync(path.join(work, "c8-home-")));
    mkdirSync(path.join(home, "runs"));
    const inside = preparedIn(path.join(home, "runs"));
    const insideBefore = snapshot(inside.temp as string);
    assertRefused(cleanup(inside, { env: envWith({ TORTURE_HOME: home }) }), "target-overlaps-artifact-root", "C8 root inside the artifact root");
    assert.deepEqual(snapshot(inside.temp as string), insideBefore, "C8: the subject inside the artifact root is intact");

    const equalHome = realpathSync(mkdtempSync(path.join(work, "c8-equal-")));
    mkdirSync(path.join(equalHome, "runs"));
    const from = preparedSubject();
    const equal = forgeOwned(path.join(equalHome, "runs"), from.source as string, from);
    const equalBefore = snapshot(equal.temp as string);
    assertRefused(cleanup(equal, { env: envWith({ TORTURE_HOME: equalHome }) }), "target-overlaps-artifact-root", "C8 root is the artifact root");
    assert.deepEqual(snapshot(equal.temp as string), equalBefore, "C8: the artifact root is intact");
  },

  // C9: a repeated cleanup is idempotent while nothing is there, and never
  // removes a replacement at the same path.
  "C9 repeated cleanup never removes a replacement path": () => {
    const preparation = preparedSubject();
    assertRemoved(cleanup(preparation), preparation, "C9 first");
    const again = cleanup(preparation);
    assert.equal(again.result.cleanup, "already-absent", JSON.stringify(again.result));
    assert.equal(again.exitCode, 0, "C9: nothing to remove is not a failure");
    const temp = preparation.temp as string;
    mkdirSync(temp);
    writeFileSync(path.join(temp, "replacement.txt"), "mine\n");
    const unmarked = snapshot(temp);
    assertRefused(cleanup(preparation), "marker-absent", "C9 unmarked replacement");
    assert.deepEqual(snapshot(temp), unmarked, "C9: the unmarked replacement is intact");
    rmSync(path.join(temp, "replacement.txt"));
    writeFileSync(path.join(temp, "torture-ownership.json"), `${JSON.stringify({ kind: "torture-prepared-subject", preparationId: preparation.preparationId, token: "d".repeat(64), root: temp, source: preparation.source, kernelVersion: preparation.kernelVersion })}\n`, { mode: 0o600 });
    const remarked = snapshot(temp);
    assertRefused(cleanup(preparation), "marker-mismatch", "C9 replacement with another token");
    assert.deepEqual(snapshot(temp), remarked, "C9: the re-marked replacement is intact");
  },

  // C10: a malformed marker refuses.
  "C10 a malformed marker refuses": () => {
    const preparation = preparedSubject();
    const marker = (preparation.ownership as { marker: string }).marker;
    for (const [contents, problem] of [["not json\n", "marker-malformed"], ["[]\n", "marker-malformed"], ["\"text\"\n", "marker-malformed"]] as const) {
      writeFileSync(marker, contents);
      const before = snapshot(preparation.temp as string);
      assertRefused(cleanup(preparation), problem, `C10 ${contents.trim()}`);
      assert.deepEqual(snapshot(preparation.temp as string), before, "C10: the subject is intact");
    }
    const kinded = preparedSubject();
    rewriteMarker(kinded, { kind: "something-else" });
    assertRefused(cleanup(kinded), "marker-mismatch", "C10 wrong kind");
    assert.ok(existsSync(kinded.temp as string), "C10: the subject with a wrong kind is intact");
  },

  // C11, I9, I11: after a verified review, cleanup removes the subject and
  // the durable packet and receipt survive and still verify.
  "C11 cleanup after a verified review keeps durable artifacts": () => {
    const preparation = preparedSubject();
    const { outcome, run } = reviewed(preparation, "APPROVED");
    const handed = handoff({ scope: "accepted", preparation: supplied(preparation), runResult: supplied(run) });
    assert.equal(handed.result.lifecycle.state, "verified", JSON.stringify(handed.result.lifecycle));
    const packetPath = outcome.packetPath as string;
    const receiptPath = run.receiptPath as string;
    assertRemoved(cleanup(preparation), preparation, "C11");
    const verified = verifyReceipt({ receipt: JSON.parse(readFileSync(receiptPath, "utf8")), packet: JSON.parse(readFileSync(packetPath, "utf8")) });
    assert.equal(verified.verified, true, `C11: the receipt still verifies: ${JSON.stringify(verified.violations)}`);
  },

  // C12, terminal diagnostic progression: a run stopped before any packet
  // still permits cleanup.
  "C12 cleanup after an early lifecycle failure": () => {
    const preparation = preparedSubject();
    const outcome = cycle({ intent: intentFor(preparation, { supportingFiles: [{ path: "missing.txt" }] }), resolveRuntime: judging("APPROVED") });
    assert.equal(outcome.route, null, JSON.stringify(buildRunCommandOutput(outcome)));
    assert.equal(outcome.problem, "supporting-content");
    assert.equal(outcome.packetPath, undefined, "C12: the run stopped before the packet");
    assertRemoved(cleanup(preparation), preparation, "C12");
  },

  // C13, E7: a prepared subject that was never reviewed and has no handoff
  // can still be disposed of.
  "C13 cleanup with no run and no handoff": () => {
    const preparation = preparedSubject();
    assertRemoved(cleanup(preparation), preparation, "C13");
  },

  // C14: argument errors are usage (64); a preparation result that cannot
  // be read, or does not describe a prepared subject, refuses (21).
  "C14 inputs are checked before anything else": () => {
    const preparation = preparedSubject();
    const file = jsonFile("c14", preparation);
    for (const args of [[], ["--preparation"], ["--preparation", file, "--preparation", file], ["--preparation", file, "--bogus"], ["--root", preparation.temp as string]]) {
      const { status, stderr } = runCleanupCli(args);
      assert.equal(status, 64, `C14 ${args.join(" ")}: exit 64`);
      assert.match(stderr, /cleanup-subject/, "C14: usage names the command");
    }
    const help = runCleanupCli(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /not atomic/, "C14: the help states the race bound");
    const missing = runCleanupCli(["--preparation", path.join(work, "c14-missing.json")]);
    assert.equal(missing.status, 21);
    assert.equal(missing.json?.problem, "preparation-unreadable");
    const garbled = path.join(work, "c14-garbled.json");
    writeFileSync(garbled, "{not json");
    assert.equal(runCleanupCli(["--preparation", garbled]).json?.problem, "preparation-unreadable");
    assertRefused(cleanup({ ...preparation, prepared: false }), "preparation-invalid", "C14 prepared false");
    assertRefused(cleanup({ ...preparation, source: "relative/source" }), "preparation-invalid", "C14 relative source");
    assertRefused(cleanup(withOwnership(preparation, { token: "short" })), "preparation-invalid", "C14 malformed token");
    assertRefused(cleanup([preparation]), "preparation-invalid", "C14 not an object");
    assert.ok(existsSync(preparation.temp as string), "C14: nothing was removed");
  },

  // C15: the marker is the ownership authority. An interrupted cleanup
  // (repo already gone) finishes, and preparation.json need not match.
  "C15 an interrupted cleanup finishes while the marker is valid": () => {
    const interrupted = preparedSubject();
    rmSync(interrupted.repo as string, { recursive: true });
    assertRemoved(cleanup(interrupted), interrupted, "C15 repo gone");
    const missing = preparedSubject();
    unlinkSync(path.join(missing.temp as string, "preparation.json"));
    assertRemoved(cleanup(missing), missing, "C15 preparation.json missing");
    const corrupted = preparedSubject();
    writeFileSync(path.join(corrupted.temp as string, "preparation.json"), "{corrupt");
    assertRemoved(cleanup(corrupted), corrupted, "C15 preparation.json corrupted");
  },

  // C16: on POSIX the root and the marker must both belong to the current
  // user. The uid seam is consulted root first, then marker.
  "C16 a root or marker owned by another user refuses": () => {
    if (process.platform === "win32") return;
    const uid = process.getuid?.() as number;
    const rootOwned = preparedSubject();
    const before = snapshot(rootOwned.temp as string);
    assertRefused(cleanup(rootOwned, { currentUid: () => uid + 1 }), "subject-root-not-owned", "C16 root");
    assert.deepEqual(snapshot(rootOwned.temp as string), before, "C16: the subject is intact");
    let calls = 0;
    assertRefused(cleanup(rootOwned, { currentUid: () => (calls++ === 0 ? uid : uid + 1) }), "marker-not-owned", "C16 marker");
    assert.deepEqual(snapshot(rootOwned.temp as string), before, "C16: the subject is still intact");
  },

  // C17: macOS Finder can write .DS_Store into a subject root it shows.
  // Cleanup removes one only after every ownership check passes, and only
  // when it is a regular file the current user owns that starts with
  // Finder's header. A replacement by that name is unexpected content, and
  // the rest of the guard is unchanged.
  "C17 Finder metadata in a subject is removed only when it is Finder's": () => {
    const finder = (target: string): void => writeFileSync(target, Buffer.concat([FINDER_HEADER, Buffer.alloc(24)]));
    const dsStore = (preparation: Record<string, unknown>): string => path.join(preparation.temp as string, ".DS_Store");
    const refusedIntact = (preparation: Record<string, unknown>, label: string, dependencies: { currentUid?: () => number | null } = {}): HandoffResult => {
      const before = snapshot(preparation.temp as string);
      const outcome = cleanup(preparation, dependencies);
      assertRefused(outcome, "unexpected-subject-content", label);
      assert.deepEqual(snapshot(preparation.temp as string), before, `${label}: the subject is intact`);
      return outcome.result;
    };

    // Finder metadata in the root and inside the review repository.
    const inserted = preparedSubject();
    finder(dsStore(inserted));
    finder(path.join(inserted.repo as string, ".DS_Store"));
    finder(path.join(inserted.repo as string, ".git", ".DS_Store"));
    assertRemoved(cleanup(inserted), inserted, "C17 Finder metadata");

    // Replacements by the same name. Each is refused and left in place.
    const outsideFile = path.join(work, "c17-outside.DS_Store");
    finder(outsideFile);
    const outsideBytes = readFileSync(outsideFile);
    const linked = preparedSubject();
    symlinkSync(outsideFile, dsStore(linked));
    const linkedResult = refusedIntact(linked, "C17 symlink");
    assert.match(String(linkedResult.detail), /"\.DS_Store".*regular file you own that starts with Finder's header/, "C17: the refusal says why a .DS_Store was kept");
    assert.deepEqual(readFileSync(outsideFile), outsideBytes, "C17: the symlink target is intact");
    const directory = preparedSubject();
    mkdirSync(dsStore(directory));
    finder(path.join(dsStore(directory), "inside"));
    refusedIntact(directory, "C17 directory");
    const foreign = preparedSubject();
    writeFileSync(dsStore(foreign), "notes the user kept here\n");
    refusedIntact(foreign, "C17 content without Finder's header");
    const short = preparedSubject();
    writeFileSync(dsStore(short), FINDER_HEADER.subarray(0, 4));
    refusedIntact(short, "C17 truncated header");
    const empty = preparedSubject();
    writeFileSync(dsStore(empty), "");
    refusedIntact(empty, "C17 empty file");
    if (process.platform !== "win32") {
      const uid = process.getuid?.() as number;
      // The uid seam is consulted for the root, the marker, then the file.
      const owned = preparedSubject();
      finder(dsStore(owned));
      let calls = 0;
      refusedIntact(owned, "C17 another user's file", { currentUid: () => (calls++ < 2 ? uid : uid + 1) });
      assert.equal(calls, 3, "C17: the file's owner was checked after the root and marker");
      // A FIFO is refused without blocking; snapshot would block on it.
      const fifo = preparedSubject();
      const made = spawnSync("mkfifo", [dsStore(fifo)]);
      if (made.status === 0) {
        assertRefused(cleanup(fifo), "unexpected-subject-content", "C17 FIFO");
        assert.equal(lstatSync(dsStore(fifo)).isFIFO(), true, "C17: the FIFO is left in place");
      }
    }

    // A hard link to Finder metadata elsewhere is a regular file the user
    // owns; removing the subject unlinks only its name.
    const hardLinked = preparedSubject();
    linkSync(outsideFile, dsStore(hardLinked));
    assertRemoved(cleanup(hardLinked), hardLinked, "C17 hard link");
    assert.deepEqual(readFileSync(outsideFile), outsideBytes, "C17: the hard-linked file outside survives");

    // Unrelated content is still refused beside valid Finder metadata, and
    // only the unrelated entry is named.
    const unrelated = preparedSubject();
    finder(dsStore(unrelated));
    writeFileSync(path.join(unrelated.temp as string, "notes.txt"), "kept\n");
    const unrelatedResult = refusedIntact(unrelated, "C17 unrelated content");
    assert.match(String(unrelatedResult.detail), /"notes\.txt"/);
    assert.doesNotMatch(String(unrelatedResult.detail), /DS_Store/, "C17: valid Finder metadata is not reported as unexpected");

    // An interrupted cleanup finishes with Finder metadata present, and a
    // refused cleanup finishes once the replacement is gone.
    const interrupted = preparedSubject();
    rmSync(interrupted.repo as string, { recursive: true });
    unlinkSync(path.join(interrupted.temp as string, "preparation.json"));
    finder(dsStore(interrupted));
    assertRemoved(cleanup(interrupted), interrupted, "C17 interrupted");
    unlinkSync(dsStore(linked));
    finder(dsStore(linked));
    assertRemoved(cleanup(linked), linked, "C17 retry after refusal");
    assert.deepEqual(readFileSync(outsideFile), outsideBytes, "C17: the former symlink target is still intact");
  },

  // C18: preparation ignores untracked Finder metadata in the disposable
  // clone's own exclude file, so it does not make the subject unclean for
  // preparation or the kernel. Nothing in the candidate, the source or user
  // configuration changes, and a tracked .DS_Store is still reviewed.
  "C18 preparation ignores untracked Finder metadata only in the disposable clone": () => {
    const finder = (target: string): void => writeFileSync(target, Buffer.concat([FINDER_HEADER, Buffer.alloc(24)]));
    const source = buildRepo();
    const sourceExclude = path.join(source.dir, ".git", "info", "exclude");
    const sourceExcludeBefore = existsSync(sourceExclude) ? readFileSync(sourceExclude) : null;
    const before = sourceState(source.dir);
    assert.ok(prepareModule, "the preparation logic is importable");
    const prepared = prepareModule.prepareSubject({ source: source.dir, base: source.base, candidate: source.candidate, tempParent: mkdtempSync(path.join(work, "c18-parent-")) });
    assert.equal(prepared.exitCode, 0, JSON.stringify(prepared.result));
    const preparation = prepared.result;
    const repoDir = preparation.repo as string;
    assert.equal(preparation.candidateTree, git(source.dir, ["rev-parse", `${source.candidate}^{tree}`]), "C18: the candidate tree is the source's");
    assert.deepEqual(sourceState(source.dir), before, "C18: the source is unchanged");
    assert.deepEqual(existsSync(sourceExclude) ? readFileSync(sourceExclude) : null, sourceExcludeBefore, "C18: the source's exclude file is unchanged");
    const exclude = path.join(repoDir, ".git", "info", "exclude");
    assert.match(readFileSync(exclude, "utf8"), /^\.DS_Store$/m, "C18: the clone's own exclude file lists .DS_Store");

    mkdirSync(path.join(repoDir, "nested"));
    finder(path.join(repoDir, ".DS_Store"));
    finder(path.join(repoDir, "nested", ".DS_Store"));
    finder(path.join(preparation.temp as string, ".DS_Store"));
    const observed = createGitSnapshotReader().observeWorkspace(repoDir);
    assert.equal(observed.kind, "observed");
    assert.equal(observed.kind === "observed" && observed.clean, true, `C18: the kernel sees the subject clean: ${JSON.stringify(observed)}`);
    const { outcome } = reviewed(preparation, "prepare-only");
    assert.ok(outcome.packetPath !== undefined, `C18: the kernel builds a packet: ${JSON.stringify(outcome.problem)}`);
    assert.doesNotMatch(readFileSync(outcome.packetPath, "utf8"), /DS_Store/, "C18: untracked Finder metadata is not evidence");

    // Finder writes .DS_Store only as a file. A directory by that name, at
    // the root or nested, and its contents stay visible, so the rule cannot
    // hide untracked content from preparation or the kernel. Git's default
    // per-user ignore file is pointed at an empty directory so a host rule
    // cannot decide the result.
    const savedXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = mkdtempSync(path.join(work, "c18-xdg-"));
    try {
      const hidden = path.join(repoDir, ".DS_Store");
      const finderBytes = readFileSync(hidden);
      rmSync(hidden);
      mkdirSync(hidden);
      writeFileSync(path.join(hidden, "evil.js"), "export {};\n");
      finder(path.join(hidden, ".DS_Store"));
      mkdirSync(path.join(repoDir, "foo", ".DS_Store"), { recursive: true });
      writeFileSync(path.join(repoDir, "foo", ".DS_Store", "payload.js"), "export {};\n");
      const surfaced = createGitSnapshotReader().observeWorkspace(repoDir);
      assert.equal(surfaced.kind, "observed");
      const surfacedStatus = surfaced.kind === "observed" ? surfaced.status : "";
      assert.equal(surfaced.kind === "observed" && surfaced.clean, false, `C18: a directory named .DS_Store makes the subject unclean: ${JSON.stringify(surfaced)}`);
      assert.match(surfacedStatus, /^\?\? \.DS_Store\/evil\.js$/m, "C18: untracked content in a root .DS_Store directory is surfaced");
      assert.match(surfacedStatus, /^\?\? foo\/\.DS_Store\/payload\.js$/m, "C18: untracked content in a nested .DS_Store directory is surfaced");
      assert.doesNotMatch(surfacedStatus, /\.DS_Store\/\.DS_Store$|nested\/\.DS_Store$/m, "C18: Finder metadata files stay ignored, even inside such a directory");
      rmSync(hidden, { recursive: true });
      rmSync(path.join(repoDir, "foo"), { recursive: true });
      writeFileSync(hidden, finderBytes);
      const restored = createGitSnapshotReader().observeWorkspace(repoDir);
      assert.equal(restored.kind === "observed" && restored.clean, true, `C18: with only Finder metadata files the subject is clean again: ${JSON.stringify(restored)}`);
    } finally {
      if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = savedXdg;
    }
    assert.match(readFileSync(exclude, "utf8"), /^!\.DS_Store\/$/m, "C18: the clone's exclude file keeps directories named .DS_Store visible");
    assertRemoved(cleanup(preparation), preparation, "C18 cleanup");

    // A .DS_Store the candidate tracks is in the tree, the packet diff and
    // the kernel's status when it changes. The source's own ignore rules do
    // not decide that, so it is force-added here.
    const tracked = buildRepo();
    finder(path.join(tracked.dir, ".DS_Store"));
    git(tracked.dir, ["add", "-f", ".DS_Store"]);
    git(tracked.dir, ["-c", "user.email=t@conformance", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "tracked Finder metadata"]);
    tracked.base = tracked.candidate;
    tracked.candidate = git(tracked.dir, ["rev-parse", "HEAD"]);
    const trackedPrepared = prepareModule.prepareSubject({ source: tracked.dir, base: tracked.base, candidate: tracked.candidate, tempParent: mkdtempSync(path.join(work, "c18-parent-")) });
    assert.equal(trackedPrepared.exitCode, 0, JSON.stringify(trackedPrepared.result));
    const trackedPreparation = trackedPrepared.result;
    const trackedRepo = trackedPreparation.repo as string;
    assert.equal(git(trackedRepo, ["ls-files", "--", ".DS_Store"]), ".DS_Store", "C18: the tracked .DS_Store stays tracked");
    const trackedReview = reviewed(trackedPreparation, "prepare-only").outcome;
    assert.ok(trackedReview.packetPath !== undefined, JSON.stringify(trackedReview.problem));
    assert.match((JSON.parse(readFileSync(trackedReview.packetPath, "utf8")) as { diff: string }).diff, /^diff --git a\/\.DS_Store b\/\.DS_Store$/m, "C18: the tracked .DS_Store is in the packet diff");
    writeFileSync(path.join(trackedRepo, ".DS_Store"), "changed\n");
    const changed = createGitSnapshotReader().observeWorkspace(trackedRepo);
    assert.equal(changed.kind === "observed" && changed.clean, false, "C18: a change to a tracked .DS_Store is still observed");
    assertRemoved(cleanup(trackedPreparation), trackedPreparation, "C18 tracked cleanup");

    // --current keeps a tracked .DS_Store's working change as candidate
    // content.
    writeFileSync(path.join(tracked.dir, ".DS_Store"), Buffer.concat([FINDER_HEADER, Buffer.from("current")]));
    const current = prepareModule.prepareSubject({ source: tracked.dir, base: tracked.base, current: true, tempParent: mkdtempSync(path.join(work, "c18-parent-")) });
    assert.equal(current.exitCode, 0, JSON.stringify(current.result));
    const currentRepo = current.result.repo as string;
    assert.equal(spawnSync("git", ["show", `${current.result.candidate as string}:.DS_Store`], { cwd: currentRepo }).stdout.toString("latin1"), Buffer.concat([FINDER_HEADER, Buffer.from("current")]).toString("latin1"), "C18: --current carries the tracked .DS_Store change");
    assertRemoved(cleanup(current.result), current.result, "C18 current cleanup");
  },

  // L1, composed lifecycle (I1, I3, I7, I9, I10, I11): APPROVED, LOOP and
  // ESCALATE each run as an independent complete lifecycle through the
  // public verify, handoff and cleanup-subject commands, with the stub
  // reviewer and no external critic. Only the APPROVED lifecycle carries a
  // real preparation omission from a dirty submodule through intent,
  // packet and handoff. ESCALATE carries no finding: its disposition is the
  // route, the escalation reason and the routing to Human, which the
  // handoff does not surface, so they are checked on the persisted receipt
  // the handoff verified.
  "L1 APPROVED, LOOP and ESCALATE each complete an independent lifecycle": () => {
    const judges: Record<"APPROVED" | "LOOP" | "ESCALATE", (request: CriticRequest) => unknown> = {
      APPROVED: (request) => judgmentFor("APPROVED", request),
      LOOP: (request) => judgmentFor("LOOP", request),
      ESCALATE: escalatingJudgment
    };
    for (const route of ["APPROVED", "LOOP", "ESCALATE"] as const) {
      const lifecycle = startLifecycle(`L1 ${route}`, { submodule: route === "APPROVED" });
      const { outcome, run, runFile } = runLifecycle(lifecycle, { resolveRuntime: countedResolver(lifecycle, judgedBy(judges[route])) });
      assert.equal(outcome.route, route, `L1 ${route}: ${JSON.stringify(outcome.violations ?? outcome.problem)}`);
      assert.equal(outcome.routeReason, "valid-judgment");
      assert.deepEqual(lifecycle.counts, { resolutions: 1, invokes: 1 }, `L1 ${route}: one resolution, one critic invocation`);
      const receiptPath = run.receiptPath as string;
      assert.ok(isWithin(receiptPath, path.join(lifecycle.home, "runs")), `L1 ${route}: the artifacts are in the lifecycle's own default root`);
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { receiptId: string; route: string; routeReason: string; judgment: Record<string, unknown> };
      const { before, after } = completeVerifiedLifecycle(lifecycle, run, runFile, "invoked");
      assert.equal(before.verification.receiptId, receipt.receiptId);

      if (route === "APPROVED") {
        const omitted = lifecycle.preparation.omittedEvidence as string[];
        const packet = JSON.parse(readFileSync(run.packetPath as string, "utf8")) as { omittedEvidence: string[] };
        for (const omission of omitted) {
          assert.ok(packet.omittedEvidence.includes(omission), `L1 APPROVED: the omission reaches the packet: ${omission}`);
          assert.ok((before.review.subject.omittedEvidence as string[]).includes(omission), "L1 APPROVED: the omission reaches the handoff");
        }
      }
      if (route === "LOOP") {
        const findings = receipt.judgment.findings as unknown[];
        assert.equal(findings.length, 1, "L1 LOOP: the receipt records the finding");
        assert.deepEqual(before.review.findings, findings, "L1 LOOP: the finding reaches the handoff");
        assert.deepEqual(after.review.findings, findings, "L1 LOOP: the finding survives cleanup");
      }
      if (route === "ESCALATE") {
        const persisted = JSON.parse(readFileSync(receiptPath, "utf8")) as typeof receipt;
        assert.deepEqual(persisted, receipt, "L1 ESCALATE: the receipt is unchanged by cleanup");
        assert.equal(persisted.route, "ESCALATE");
        assert.equal(persisted.routeReason, "valid-judgment");
        assert.equal(persisted.judgment.status, "ESCALATE");
        assert.deepEqual(persisted.judgment.criticRouting, { returnTo: "Human", reason: ESCALATION_REASON }, "L1 ESCALATE: the routing to Human and the reason survive");
        assert.equal(after.review.route, "ESCALATE");
      }
      assert.deepEqual(lifecycle.counts, { resolutions: 1, invokes: 1 }, `L1 ${route}: consuming the review invoked nothing more`);
    }
  },

  // L2, terminal diagnostic progression (I7, I8): a run stopped before the
  // critic still hands off, incomplete, as no review with the stop as its
  // blocker, and the subject is still disposed of.
  "L2 a stop before the critic is handed off as no review and cleaned up": () => {
    const variants: Array<[string, (lifecycle: Lifecycle) => Partial<CycleOptions>, Counts]> = [
      ["workspace-not-clean", (lifecycle) => {
        writeFileSync(path.join(lifecycle.preparation.repo as string, "stray.txt"), "dirty\n");
        return { resolveRuntime: countedResolver(lifecycle, judgedBy((request) => approvingJudgment(request))) };
      }, { resolutions: 0, invokes: 0 }],
      ["no-admitted-reviewer", (lifecycle) => ({
        resolveRuntime: countedResolver(lifecycle, {}, { ok: false, problem: "no-admitted-reviewer", probes: [] })
      }), { resolutions: 1, invokes: 0 }]
    ];
    for (const [reason, options, counts] of variants) {
      const lifecycle = startLifecycle(`L2 ${reason}`);
      const { outcome, runFile } = runLifecycle(lifecycle, options(lifecycle));
      assertOperational(outcome, reason, `L2 ${reason}`);
      assert.equal(outcome.packetPath, undefined, `L2 ${reason}: no packet`);
      assert.equal(outcome.receipt, undefined, `L2 ${reason}: no receipt`);
      assert.equal(existsSync(path.join(lifecycle.home, "runs")) && readdirSync(path.join(lifecycle.home, "runs")).length > 0, false, `L2 ${reason}: no run directory`);
      assert.deepEqual(lifecycle.counts, counts, `L2 ${reason}: resolution and invocation counts`);
      const { status, json } = handOffLifecycle(lifecycle, runFile);
      assert.equal(status, 21);
      assert.equal(json.lifecycle.state, "incomplete");
      assert.deepEqual(json.lifecycle.reasons, ["preparation-continuity-not-checked", "no-review-occurred", "verification-none"], `L2 ${reason}: ${JSON.stringify(json.lifecycle)}`);
      assert.equal(json.review.route, null);
      assert.equal(json.review.routeReason, null);
      assert.equal(json.review.routeSource, null);
      assert.equal(json.review.occurred, false);
      assert.equal(json.review.blocker?.problem, reason);
      assert.equal(json.verification.state, "none");
      assert.equal(json.invocation.state, "not-invoked");
      cleanUpLifecycle(lifecycle);
      assert.deepEqual(lifecycle.counts, counts, `L2 ${reason}: consuming the stop invoked nothing`);
    }
  },

  // L3 (I7, I9): a reviewer failure after the packet is a verified BLOCKED
  // lifecycle that carries the invocation state, and its artifacts survive
  // cleanup and still verify.
  "L3 reviewer failure after the packet completes a verified BLOCKED lifecycle": () => {
    const variants: Array<[string, Partial<ReviewerRuntimePort>, string]> = [
      ["reviewer-timed-out", { invoke: () => ({ status: "failed", failureReason: "timed-out", exitStatus: null, signal: "SIGTERM", errorCode: null, stdout: "", stderr: "" }) }, "invoked"],
      ["reviewer-adapter-error", { invoke: () => { throw new Error("invoke failed"); } }, "indeterminate"],
      ["invalid-judgment", {}, "invoked"]
    ];
    for (const [reason, overrides, invocation] of variants) {
      const lifecycle = startLifecycle(`L3 ${reason}`);
      const { outcome, run, runFile } = runLifecycle(lifecycle, { resolveRuntime: countedResolver(lifecycle, overrides) });
      assert.equal(outcome.route, "BLOCKED", `L3 ${reason}: ${JSON.stringify(outcome)}`);
      assert.equal(outcome.routeReason, reason);
      assert.equal(outcome.reviewerInvocation, invocation);
      assert.equal(outcome.receiptPersistence?.state, "persisted");
      assert.deepEqual(lifecycle.counts, { resolutions: 1, invokes: 1 }, `L3 ${reason}: one critic invocation`);
      completeVerifiedLifecycle(lifecycle, run, runFile, invocation);
      assert.deepEqual(lifecycle.counts, { resolutions: 1, invokes: 1 }, `L3 ${reason}: consuming the failure invoked nothing more`);
    }
  },

  // L4, prepare-only: not a review. The handoff says so, the subject is
  // disposed of, and the packet survives and still validates.
  "L4 a prepare-only lifecycle reports no review and keeps its packet": () => {
    const lifecycle = startLifecycle("L4");
    const { outcome, run, runFile } = runLifecycle(lifecycle, { prepareOnly: true, resolveRuntime: countedResolver(lifecycle, {}) });
    assert.equal(outcome.route, null);
    assert.equal(outcome.reviewerInvocation, "not-invoked");
    assert.deepEqual(lifecycle.counts, { resolutions: 0, invokes: 0 }, "L4: prepare-only resolves no reviewer and invokes nothing");
    const { status, json } = handOffLifecycle(lifecycle, runFile);
    assert.equal(status, 21);
    assert.equal(json.lifecycle.state, "incomplete");
    assertReason(json, "no-review-occurred", "L4");
    assert.equal(json.verification.state, "packet-only");
    assert.equal(json.review.occurred, false);
    assert.equal(json.review.route, null);
    assert.equal(json.receiptPersistence.atRun, "no-receipt");
    assert.equal(json.preparation.continuity, "verified");
    const packetPath = run.packetPath as string;
    cleanUpLifecycle(lifecycle, path.dirname(packetPath));
    assert.deepEqual(validatePacket(JSON.parse(readFileSync(packetPath, "utf8"))), [], "L4: the packet survives cleanup and still validates");
    assert.deepEqual(lifecycle.counts, { resolutions: 0, invokes: 0 });
  },

  // L5 (I9): a persisted receipt that no longer verifies never yields a
  // verified handoff, the recorded route is not rewritten, cleanup is still
  // permitted, and nothing replays the review. Only subject.mission, a
  // binding field, is tampered: route, routeReason and the judgment are the
  // ones recorded before the tamper.
  "L5 verification failure never yields a verified handoff and never replays": () => {
    const lifecycle = startLifecycle("L5");
    const { run, runFile } = runLifecycle(lifecycle, { resolveRuntime: countedResolver(lifecycle, judgedBy((request) => approvingJudgment(request))) });
    const receiptPath = run.receiptPath as string;
    const original = JSON.parse(readFileSync(receiptPath, "utf8")) as Record<string, unknown> & { subject: Record<string, unknown> };
    assert.equal(original.route, "APPROVED");
    const tampered: Record<string, unknown> & { subject: Record<string, unknown> } = { ...original, subject: { ...original.subject, mission: "a different mission" } };
    for (const key of Object.keys(original)) {
      if (key !== "subject") assert.deepEqual(tampered[key], original[key], `L5: ${key} is untouched`);
    }
    for (const key of Object.keys(original.subject)) {
      if (key !== "mission") assert.deepEqual(tampered.subject[key], original.subject[key], `L5: subject.${key} is untouched`);
    }
    writeFileSync(receiptPath, `${JSON.stringify(tampered, null, 2)}\n`);
    const tamperedBytes = readFileSync(receiptPath);
    const packetBytes = readFileSync(run.packetPath as string);

    const verified = verifyLifecycle(lifecycle, receiptPath);
    assert.equal(verified.status, 21);
    assert.equal(verified.json.verified, false);
    assert.deepEqual(verificationRules(verified.json), ["verify.binding.subject.mission"], JSON.stringify(verified.json.violations));
    const { status, json } = handOffLifecycle(lifecycle, runFile);
    assert.equal(status, 21);
    assert.equal(json.lifecycle.state, "incomplete");
    assertReason(json, "verification-failed", "L5");
    assert.equal(json.verification.state, "verification-failed");
    assert.ok(verificationRules(json.verification).includes("verify.binding.subject.mission"));
    assert.equal(json.review.route, original.route, "L5: the route is the one recorded before the tamper");
    assert.equal(json.review.routeReason, original.routeReason);
    assert.equal(json.review.routeSource, "receipt");

    cleanUpLifecycle(lifecycle, path.dirname(receiptPath));
    assert.deepEqual(readFileSync(receiptPath), tamperedBytes, "L5: cleanup leaves the receipt as it was");
    assert.deepEqual(readFileSync(run.packetPath as string), packetBytes, "L5: cleanup leaves the packet as it was");
    assert.deepEqual(lifecycle.counts, { resolutions: 1, invokes: 1 }, "L5: verification failure replays nothing");
  },

  // L6 (I7, I9): after every post-boundary failure shape, consuming the
  // result (handoff, verify, cleanup) never buys another review. Each row is
  // its own lifecycle; routes and reasons are proven by the R, H and check.ts
  // cases, so only resolution and invocation are asserted here.
  "L6 consuming a failed review never invokes another critic": () => {
    const failed = (failureReason: string, extra: Partial<RuntimeInvocationResult> = {}): Partial<ReviewerRuntimePort> => ({
      invoke: () => ({ status: "failed", failureReason, exitStatus: null, signal: null, errorCode: null, stdout: "", stderr: "", ...extra } as RuntimeInvocationResult)
    });
    const approving = judgedBy((request) => approvingJudgment(request));
    const store = (lifecycle: Lifecycle, writeReceipt: ReturnType<typeof createFsArtifactStore>["writeReceipt"]) => ({ ...createFsArtifactStore({ baseDir: path.join(lifecycle.home, "runs") }), writeReceipt });
    const rows: Array<[string, string, (lifecycle: Lifecycle) => Partial<CycleOptions>]> = [
      ["nonzero-exit", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, failed("nonzero-exit", { exitStatus: 1 })) })],
      ["signalled", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, failed("signalled", { signal: "SIGKILL" })) })],
      ["timed-out", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, failed("timed-out", { signal: "SIGTERM" })) })],
      ["spawn-failed", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, failed("spawn-failed", { errorCode: "ENOENT" })) })],
      ["invoke throw", "indeterminate", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, { invoke: () => { throw new Error("invoke failed"); } }) })],
      ["extractJudgment throw", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, { extractJudgment: () => { throw new Error("extract failed"); } }) })],
      ["absent judgment", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, {}) })],
      ["critic-time subject mutation", "invoked", (lifecycle) => ({
        resolveRuntime: countedResolver(lifecycle, {
          ...approving,
          invoke: () => {
            writeFileSync(path.join(lifecycle.preparation.repo as string, "mutated.txt"), "changed during review\n");
            return completed();
          }
        })
      })],
      ["exit observation unavailable", "invoked", (lifecycle) => ({
        resolveRuntime: countedResolver(lifecycle, approving),
        snapshotReader: { ...createGitSnapshotReader(), observeWorkspace: observeThenThrow() }
      })],
      ["receipt write returns a failure", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, approving), artifactStore: store(lifecycle, () => ({ ok: false, problem: "disk-full" })) })],
      ["receipt write throws", "invoked", (lifecycle) => ({ resolveRuntime: countedResolver(lifecycle, approving), artifactStore: store(lifecycle, () => { throw new Error("disk exploded"); }) })],
      ["internal-error after route derivation", "invoked", (lifecycle) => {
        let calls = 0;
        return {
          resolveRuntime: countedResolver(lifecycle, approving),
          now: () => {
            calls += 1;
            if (calls > 1) throw new Error("clock failed after route derivation");
            return "2026-10-05T00:00:00.000Z";
          }
        };
      }]
    ];
    assert.ok(cleanupModule && handoffModule);
    for (const [label, invocation, options] of rows) {
      const lifecycle = startLifecycle(`L6 ${label}`);
      const { outcome, run, runFile } = runLifecycle(lifecycle, options(lifecycle));
      assert.equal(outcome.reviewerInvocation, invocation, `L6 ${label}: ${JSON.stringify(outcome)}`);
      assert.deepEqual(lifecycle.counts, { resolutions: 1, invokes: 1 }, `L6 ${label}: one resolution, one invocation`);
      handoff({ scope: "accepted", preparation: supplied(lifecycle.preparation), runResult: supplied(run) });
      assert.notEqual(handOffLifecycle(lifecycle, runFile).status, null);
      if (typeof run.receiptPath === "string") verifyLifecycle(lifecycle, run.receiptPath);
      const disposed = cleanupModule.cleanupSubject({ preparation: supplied(lifecycle.preparation) }, { env: envWith({ TORTURE_HOME: lifecycle.home }) });
      assert.equal(disposed.result.cleanup, "removed", `L6 ${label}: ${JSON.stringify(disposed.result)}`);
      lifecycle.assertSourceUnchanged("cleanup");
      assert.deepEqual(lifecycle.counts, { resolutions: 1, invokes: 1 }, `L6 ${label}: consuming the failure invoked nothing more`);
    }
  },

  // L7, prepare-only (docs/integration-protocol.md "Prepare-only"): a
  // prepare-only lifecycle that stops, before its checks or after them,
  // hands off through the public command as no review, invokes nothing, and
  // still permits cleanup with the source unchanged.
  "L7 a stopped prepare-only lifecycle hands off as no review and is cleaned up": () => {
    const variants: Array<[string, (lifecycle: Lifecycle) => Partial<CycleOptions>]> = [
      ["workspace-not-clean", (lifecycle) => {
        writeFileSync(path.join(lifecycle.preparation.repo as string, "stray.txt"), "dirty\n");
        return {};
      }],
      ["packet-over-budget", () => ({ maxPacketBytes: 10 })]
    ];
    for (const [problem, options] of variants) {
      const lifecycle = startLifecycle(`L7 ${problem}`);
      const { outcome, runFile } = runLifecycle(lifecycle, { prepareOnly: true, resolveRuntime: countedResolver(lifecycle, {}), ...options(lifecycle) });
      assert.equal(outcome.problem, problem, `L7 ${problem}: ${JSON.stringify(outcome)}`);
      assert.equal(outcome.prepareOnly, true);
      assert.equal(outcome.route, null, `L7 ${problem}: prepare-only derives no route`);
      assert.equal(outcome.packetPath, undefined, `L7 ${problem}: no packet`);
      assert.deepEqual(lifecycle.counts, { resolutions: 0, invokes: 0 }, `L7 ${problem}: prepare-only resolves no reviewer and invokes nothing`);
      const { status, json } = handOffLifecycle(lifecycle, runFile);
      assert.equal(status, 21);
      assert.equal(json.lifecycle.state, "incomplete");
      assertReason(json, "no-review-occurred", `L7 ${problem}`);
      assert.equal(json.review.occurred, false);
      assert.equal(json.review.route, null);
      assert.equal(json.review.blocker?.problem, problem);
      assert.equal(json.verification.state, "none");
      cleanUpLifecycle(lifecycle);
      assert.deepEqual(lifecycle.counts, { resolutions: 0, invokes: 0 });
    }
  },

  // A1, review contract: the policy chain. The bundled critic policy states
  // the adversarial contract; runCycle passes exactly that policy through
  // the reviewer port; each bundled adapter's buildInvocation() keeps it in
  // the effective prompt argument (zero-model, no adapter is run); and the
  // generic policy-identity mechanism records the effective prompt's hash on
  // the receipt, shown here with the stub runtime. This shows what TORTURE
  // hands a reviewer, not that any model received, obeyed or processed it.
  "A1 the bundled critic policy carries the adversarial contract into every bundled adapter invocation": () => {
    const bundled = readFileSync(path.join(root, "prompts", "critic.md"), "utf8");
    for (const term of ADVERSARIAL_CONTRACT_TERMS) {
      assert.ok(bundled.includes(term), `A1: the bundled policy states "${term}"`);
    }
    let seen: CriticRequest | undefined;
    const runtime = stubRuntime({
      invoke: (request) => {
        seen = request;
        return completed();
      },
      extractJudgment: (_result, request) => ({ judgment: approvingJudgment(request) as CriticJudgment, outputBounded: "", usage: null })
    });
    const outcome = cycle({ resolveRuntime: admitted(runtime) });
    assert.equal(outcome.route, "APPROVED", JSON.stringify(outcome.violations ?? outcome.problem));
    const request = seen as CriticRequest;
    assert.ok(request.promptText.startsWith(bundled.trim()), "A1: runCycle passes the bundled policy to the reviewer port");
    for (const name of ["claude", "codex"]) {
      const invocation = createRuntimeFactory("")(name).buildInvocation(request);
      const effective = String(invocation.args[invocation.promptArgIndex]);
      assert.ok(effective.includes(request.promptText), `A1: the ${name} adapter keeps the whole policy in its prompt argument`);
      for (const term of ADVERSARIAL_CONTRACT_TERMS) {
        assert.ok(effective.includes(term), `A1: the ${name} adapter's effective prompt states "${term}"`);
      }
    }
    const packetSha256 = outcome.packetSha256 as string;
    const expected = createHash("sha256").update(request.promptText.split(packetSha256).join("<packetSha256>")).digest("hex");
    assert.equal(outcome.receipt?.policyIdentity?.effectiveCriticPromptSha256, expected, "A1: the receipt identifies the effective policy");
    assertReceiptVerifies(outcome, "A1");
  },

  // A2-A7, review contract: deterministic admission. Each case hands the
  // kernel a canned judgment through the stub reviewer and proves the
  // admission decision on the persisted receipt. These cases prove what the
  // kernel does with what a critic recorded. They do not prove that a real
  // critic would record it.
  "A2 every declared criterion and worker claim needs exactly one verdict": () => {
    assertAdmitted(admission("A2 covered", (judgment) => judgment), "APPROVED", "A2 covered");
    assertNotAdmitted(admission("A2 missing", (judgment) => ({
      ...judgment,
      obligationVerdicts: [{ obligation: "criterion", index: 0, result: "PASS", evidence: "diff" }]
    })), ["judgment.coverage.missingObligation"], "A2 missing");
    assertNotAdmitted(admission("A2 duplicate", (judgment) => ({
      ...judgment,
      obligationVerdicts: [...verdictsOf(judgment), { obligation: "claim", index: 0, result: "PASS", evidence: "diff" }]
    })), ["judgment.coverage.duplicateObligation"], "A2 duplicate");
    assertNotAdmitted(admission("A2 unknown", (judgment) => ({
      ...judgment,
      obligationVerdicts: [...verdictsOf(judgment), { obligation: "claim", index: 1, result: "PASS", evidence: "diff" }]
    })), ["judgment.coverage.unknownObligation"], "A2 unknown");
    assertNotAdmitted(admission("A2 absent", (judgment) => {
      const { obligationVerdicts: _omitted, ...rest } = judgment;
      return rest;
    }), ["judgment.coverage.missingVerdicts"], "A2 absent");
  },

  "A3 a FAIL or UNSUPPORTED obligation verdict blocks approval": () => {
    for (const result of ["FAIL", "UNSUPPORTED"]) {
      assertNotAdmitted(admission(`A3 ${result}`, (judgment) => ({
        ...judgment,
        obligationVerdicts: verdictsOf(judgment).map((verdict) => verdict.obligation === "claim" ? { ...verdict, result } : verdict)
      })), ["judgment.contradiction.approvedWithUnmetObligation"], `A3 ${result}`);
    }
  },

  "A4 an unsupported or ambiguous claim, or non-PASS checked evidence, blocks approval": () => {
    for (const status of ["UNSUPPORTED", "AMBIGUOUS"]) {
      assertNotAdmitted(admission(`A4 ${status}`, (judgment) => ({
        ...judgment,
        unsupportedOrAmbiguousClaims: [{ claim: "Changed a.txt", status, requiredResolution: "show the change" }]
      })), ["judgment.contradiction.approvedWithUnsupportedClaim"], `A4 ${status}`);
    }
    for (const result of ["FAIL", "NOT_RUN"]) {
      assertNotAdmitted(admission(`A4 ${result}`, (judgment) => ({
        ...judgment,
        evidenceChecked: [{ label: "cat a.txt", result, notes: "not established" }]
      })), ["judgment.contradiction.approvedWithUnpassedJudgmentEvidence"], `A4 ${result}`);
    }
  },

  "A5 any recorded finding, minor included, blocks approval": () => {
    assertNotAdmitted(admission("A5", (judgment) => ({
      ...judgment,
      findings: [{
        severity: "minor",
        faultDomain: "IMPLEMENTATION_DEFECT",
        confidence: "HIGH",
        issue: "a narrow material problem",
        evidence: "the packet diff",
        requiredAction: "fix it",
        requiredEvidence: "a corrected diff",
        suggestedResolution: "correct the line"
      }]
    })), ["judgment.contradiction.approvedWithFinding"], "A5");
  },

  // A6 is the asymmetry: the kernel reads the packet's recorded check
  // results itself, so a failed or timed-out declared check blocks approval
  // even when the critic recorded nothing against it.
  "A6 a failed or timed-out declared check blocks approval whatever the critic recorded": () => {
    for (const [label, check] of [["failed", { command: "exit 3" }], ["timed out", { command: "exec sleep 5", timeoutMs: 300 }]] as const) {
      const outcome = admission(`A6 ${label}`, (judgment) => judgment, { intent: { ...intent, checks: [{ command: "cat a.txt" }, check] } });
      const packet = JSON.parse(readFileSync(outcome.packetPath as string, "utf8")) as { checkEvidence: Array<{ exitStatus: number; timedOut: boolean }> };
      assert.ok(packet.checkEvidence.some((entry) => entry.exitStatus !== 0 || entry.timedOut), `A6 ${label}: the packet records the ${label} check`);
      assertNotAdmitted(outcome, ["judgment.contradiction.approvedWithFailedPacketEvidence"], `A6 ${label}`);
    }
  },

  "A7 the judgment binds to the packet and respects routing constraints": () => {
    assertNotAdmitted(admission("A7 binding", (judgment) => ({ ...judgment, packetSha256: "0".repeat(64) })), ["judgment.binding.packetSha256"], "A7 binding");
    const finding = {
      severity: "major",
      faultDomain: "IMPLEMENTATION_DEFECT",
      confidence: "HIGH",
      issue: "a material problem",
      evidence: "the packet diff",
      requiredAction: "fix it",
      requiredEvidence: "a corrected diff",
      suggestedResolution: "correct the line"
    };
    const routings: Array<[string, (judgment: Record<string, unknown>) => unknown, string]> = [
      ["APPROVED to Worker", (judgment) => ({ ...judgment, criticRouting: { returnTo: "Worker", reason: "r" } }), "judgment.contradiction.approvedReturnTo"],
      ["LOOP to Landing", (judgment) => ({ ...judgment, status: "LOOP", findings: [finding] }), "judgment.contradiction.nonApprovedReturnToLanding"],
      ["ESCALATE to Worker", (judgment) => ({ ...judgment, status: "ESCALATE", findings: [finding], criticRouting: { returnTo: "Worker", reason: "r" } }), "judgment.contradiction.escalateReturnTo"],
      ["LOOP without findings", (judgment) => ({ ...judgment, status: "LOOP", criticRouting: { returnTo: "Worker", reason: "r" } }), "judgment.contradiction.loopWithoutFindings"],
      ["BLOCKED without a reason", (judgment) => ({ ...judgment, status: "BLOCKED", criticRouting: { returnTo: "Worker", reason: "r" } }), "judgment.contradiction.nonApprovalWithoutReason"]
    ];
    for (const [label, judge, rule] of routings) {
      assertNotAdmitted(admission(`A7 ${label}`, judge), [rule], `A7 ${label}`);
    }
    assertAdmitted(admission("A7 LOOP with a finding", (judgment) => ({ ...judgment, status: "LOOP", findings: [finding], criticRouting: { returnTo: "Worker", reason: "r" } })), "LOOP", "A7 LOOP with a finding");
  },

  "Canonical JSON binds every own key, including nested __proto__": () => {
    assert.equal(canonicalize({ z: [{ b: 1, a: 2 }], a: true }), '{"a":true,"z":[{"a":2,"b":1}]}');
    const extraField = JSON.parse('{"__proto__":{"label":"data"}}');
    assert.equal(Object.hasOwn(extraField, "__proto__"), true);
    assert.equal(canonicalize({ nested: [extraField] }), '{"nested":[{"__proto__":{"label":"data"}}]}');
    const frozen = path.join(root, "fixtures", "receipt-compat", "v1.4", "blocked-before-review");
    const packet = JSON.parse(readFileSync(path.join(frozen, "packet.json"), "utf8"));
    const receipt = JSON.parse(readFileSync(path.join(frozen, "receipt.json"), "utf8"));
    assert.equal(verifyReceipt({ receipt, packet }).verified, true);
    const altered = { ...packet, reviewInstructions: { ...packet.reviewInstructions, ...extraField } };
    const outcome = verifyReceipt({ receipt, packet: altered });
    assert.equal(outcome.verified, false);
    for (const field of ["packetSha256", "packetBytes"]) {
      assert.ok(outcome.violations.some((entry) => entry.rule === "verify.packet.schema" && entry.detail.includes(`packet.binding.${field}`)));
    }
  },

  "Frozen receipts still verify": () => {
    const compat = path.join(root, "fixtures", "receipt-compat");
    let count = 0;
    for (const version of readdirSync(compat, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      for (const scenario of readdirSync(path.join(compat, version.name), { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
        const dir = path.join(compat, version.name, scenario.name);
        const outcome = verifyReceipt({
          receipt: JSON.parse(readFileSync(path.join(dir, "receipt.json"), "utf8")),
          packet: JSON.parse(readFileSync(path.join(dir, "packet.json"), "utf8"))
        });
        assert.equal(outcome.verified, true, `${version.name}/${scenario.name}: ${JSON.stringify(outcome.violations)}`);
        count += 1;
      }
    }
    assert.ok(count > 0);
  }
};

// The environment a CLI child sees: an isolated TORTURE_HOME, or none at all
// (with a private HOME) so the built-in default is exercised without ever
// touching the real home directory.
function envWith(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.TORTURE_HOME;
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

function isWithin(candidate: string, directory: string): boolean {
  const relative = path.relative(directory, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function mode(target: string): number {
  return statSync(target).mode & 0o777;
}

const posixModes = process.platform !== "win32";

// The entry and pre-critic observations succeed; the exit observation (after
// the critic boundary) throws.
function observeThenThrow(): SnapshotReaderPort["observeWorkspace"] {
  const real = createGitSnapshotReader();
  let calls = 0;
  return (dir: string) => {
    calls += 1;
    if (calls > 2) throw new Error("exit observation exploded");
    return real.observeWorkspace(dir);
  };
}

function approvingJudgment(request: CriticRequest): unknown {
  const packet = JSON.parse(readFileSync(request.packetPath, "utf8")) as { packetSha256: string };
  return {
    packageType: "torture-judgment",
    version: "1.0",
    packetSha256: packet.packetSha256,
    status: "APPROVED",
    findings: [],
    evidenceChecked: [{ label: "cat a.txt", result: "PASS", notes: "exit 0" }],
    unsupportedOrAmbiguousClaims: [],
    obligationVerdicts: [
      { obligation: "criterion", index: 0, result: "PASS", evidence: "diff changes a.txt to two" },
      { obligation: "claim", index: 0, result: "PASS", evidence: "diff changes a.txt" }
    ],
    criticRouting: { returnTo: "Landing", reason: "no material findings" }
  };
}

// The normative adversarial contract terms the critic policy must state
// (docs/integration-protocol.md, Review contract). A1 checks they reach
// every bundled adapter's effective prompt.
const ADVERSARIAL_CONTRACT_TERMS = [
  "try to defeat the stated claims",
  "Observed evidence",
  "Declared review context",
  "Obligations and claims",
  "Actively falsify",
  "Review-relevant",
  "is material when",
  "Unclaimed problem",
  "Non-blocking notes have no output channel",
  "Every recorded finding blocks approval"
];

function verdictsOf(judgment: Record<string, unknown>): Array<Record<string, unknown>> {
  return judgment.obligationVerdicts as Array<Record<string, unknown>>;
}

// One cycle whose stub critic returns `judge` applied to a fully covered
// all-PASS approval. Zero external critic calls.
function admission(label: string, judge: (judgment: Record<string, unknown>, request: CriticRequest) => unknown, options: Partial<CycleOptions> = {}): CycleOutcome {
  const runtime = stubRuntime({
    extractJudgment: (_result, request) => ({ judgment: judge(approvingJudgment(request) as Record<string, unknown>, request) as CriticJudgment, outputBounded: "", usage: null })
  });
  const outcome = cycle({ resolveRuntime: admitted(runtime), ...options });
  assert.equal(outcome.reviewerInvocation, "invoked", `${label}: the stub critic boundary was crossed`);
  assertReceiptVerifies(outcome, label);
  return outcome;
}

function assertReceiptVerifies(outcome: CycleOutcome, label: string): void {
  assert.equal(outcome.receiptPersistence?.state, "persisted", `${label}: the receipt is persisted`);
  const verified = verifyReceipt({
    receipt: JSON.parse(readFileSync(outcome.receiptPath as string, "utf8")),
    packet: JSON.parse(readFileSync(outcome.packetPath as string, "utf8"))
  });
  assert.equal(verified.verified, true, `${label}: the receipt verifies: ${JSON.stringify(verified.violations)}`);
}

function assertAdmitted(outcome: CycleOutcome, route: string, label: string): void {
  assert.equal(outcome.receipt?.validation.valid, true, `${label}: admitted: ${JSON.stringify(outcome.receipt?.validation.violations)}`);
  assert.equal(outcome.route, route, `${label}: route`);
  assert.equal(outcome.receipt?.route, route, `${label}: receipt route`);
}

function assertNotAdmitted(outcome: CycleOutcome, rules: string[], label: string): void {
  assert.equal(outcome.receipt?.validation.valid, false, `${label}: the judgment is not admitted`);
  assert.equal(outcome.route, "BLOCKED", `${label}: route`);
  assert.equal(outcome.routeReason, "invalid-judgment", `${label}: route reason`);
  assert.equal(outcome.receipt?.route, "BLOCKED", `${label}: receipt route`);
  const recorded = (outcome.receipt?.validation.violations ?? []).map((entry) => entry.rule);
  for (const rule of rules) {
    assert.ok(recorded.includes(rule), `${label}: the receipt records ${rule}: ${JSON.stringify(recorded)}`);
  }
}

// Fake reviewer CLIs for the U and F4 cases. Each answers the bundled
// adapters' probe commands, logs one line per call to a log outside every
// watched tree, and rejects anything else. With an incompatibility flag,
// a non-probe call is logged as an invocation, noting whether that flag
// was passed, and rejected as an unknown option.
type FakeReviewerState = "ok" | "logged-out" | "unknown-auth";
function readinessBin(label: string, spec: { claude?: FakeReviewerState; codex?: FakeReviewerState }, rejectsFlag?: string): { dir: string; logged: () => string[] } {
  const dir = mkdtempSync(path.join(work, `${label}-bin-`));
  const log = path.join(work, `${label}-reviewer-log`);
  const versions: Record<"claude" | "codex", string> = { claude: "1.0.0 (Claude Code)", codex: "codex-cli 0.0.0-fake" };
  const auth: Record<"claude" | "codex", Record<FakeReviewerState, string>> = {
    claude: { ok: "echo '{\"loggedIn\": true}'", "logged-out": "echo '{\"loggedIn\": false}'; exit 1", "unknown-auth": "echo 'unparseable auth output'" },
    codex: { ok: "echo 'Logged in using ChatGPT'", "logged-out": "echo 'Not logged in'; exit 1", "unknown-auth": "echo 'unparseable auth output'" }
  };
  for (const name of ["claude", "codex"] as const) {
    const state = spec[name];
    if (state === undefined) continue;
    const authCommand = name === "claude" ? "auth" : "login";
    const other = rejectsFlag === undefined
      ? `printf '%s\\n' "${name} unexpected" >> '${log}'; exit 3`
      : `seen=without; for arg in "$@"; do if [ "$arg" = "${rejectsFlag}" ]; then seen=with; fi; done; printf '%s\\n' "invoke ${name} $seen ${rejectsFlag}" >> '${log}'; echo "error: unknown option '${rejectsFlag}'" >&2; exit 2`;
    const script = [
      "#!/bin/sh",
      'case "$1" in',
      `  --version) printf '%s\\n' "${name} --version" >> '${log}'; echo '${versions[name]}' ;;`,
      `  ${authCommand}) printf '%s\\n' "${name} $*" >> '${log}'; ${auth[name][state]} ;;`,
      `  *) ${other} ;;`,
      "esac"
    ].join("\n");
    writeFileSync(path.join(dir, name), `${script}\n`, { mode: 0o755 });
  }
  const gitPath = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  symlinkSync(gitPath, path.join(dir, "git"));
  return { dir, logged: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.length > 0) : []) };
}

function readinessDependencies(pathDir: string): { env: NodeJS.ProcessEnv; readHome: () => string; nodeVersion: string; tempParent: string } {
  const homeDir = mkdtempSync(path.join(work, "readiness-home-"));
  return { env: { PATH: pathDir, HOME: homeDir }, readHome: () => homeDir, nodeVersion: "v24.0.0", tempParent: work };
}

function writeIntentFile(body: unknown = intent): string {
  const file = path.join(work, "intent.json");
  writeFileSync(file, `${JSON.stringify(body)}\n`);
  return file;
}

let failures = 0;
try {
  for (const [name, body] of Object.entries(cases)) {
    try {
      body();
      console.log(`ok   ${name}`);
    } catch (error) {
      failures += 1;
      const message = (error as Error).message.split("\n").slice(0, 6).map((line) => line.slice(0, 160));
      console.log(`FAIL ${name}\n     ${message.join("\n     ")}`);
    }
  }
  // I7: invocation state is determinable from every structured run result.
  const missing = observed.filter((result) => !INVOCATION_STATES.includes(result.reviewerInvocation as string));
  if (missing.length > 0) {
    failures += 1;
    console.log(`FAIL every structured run result carries reviewerInvocation (${missing.length} of ${observed.length} do not)`);
  } else {
    console.log(`ok   every structured run result carries reviewerInvocation (${observed.length} results)`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`protocol conformance: ${failures} FAILED`);
  process.exitCode = 1;
} else {
  console.log("protocol conformance: PASS");
}
