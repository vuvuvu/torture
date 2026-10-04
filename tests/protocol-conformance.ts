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
// expected and unexpected preparation failures as structured results.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildRunCommandOutput } from "../src/cli-output.ts";
import { runCycle, type CycleOptions, type CycleOutcome } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";
import { createFsArtifactStore, resolveDefaultArtifactRoot } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import { resolveReviewer, type RuntimeResolution } from "../src/adapters/reviewer/resolve.ts";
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

// A preflight review stop keeps its existing BLOCKED classification.
function assertBlockedBeforeChecks(outcome: CycleOutcome | Record<string, unknown>, subject: Marked, routeReason: string, label: string): void {
  assert.equal(outcome.route, "BLOCKED", `${label}: ${JSON.stringify(outcome)}`);
  assert.equal(outcome.routeReason, routeReason, `${label}: routeReason`);
  assert.equal(outcome.exitCode, 21, `${label}: exit code`);
  assertBeforeChecks(outcome, subject, label);
}

function countingResolver(resolution: RuntimeResolution): { resolve: () => RuntimeResolution; calls: () => number } {
  let calls = 0;
  return { resolve: () => { calls += 1; return resolution; }, calls: () => calls };
}

const cases: Record<string, () => void> = {
  // R1, I8: an unreadable intent file is an input failure, not BLOCKED.
  "R1 unreadable intent is operational": () => {
    const { status, json } = runCli(["run", "--intent", path.join(work, "missing-intent.json")]);
    assertOperational(json, "file-unreadable", "R1");
    assert.equal(status, 21);
    const unparseable = path.join(work, "unparseable-intent.json");
    writeFileSync(unparseable, "{ not json\n");
    const second = runCli(["run", "--intent", unparseable]);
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
    const { status, json } = runCli(["run", "--intent", badIntent]);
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

  // Bounded classification: these stay review routes in slice 1.
  "Admission, workspace and evidence stops keep their BLOCKED route": () => {
    const noReviewer = cycle({ resolveRuntime: () => ({ ok: false, problem: "no-admitted-reviewer", probes: [] }) });
    assert.equal(noReviewer.route, "BLOCKED");
    assert.equal(noReviewer.routeReason, "no-admitted-reviewer");
    assert.equal(noReviewer.reviewerInvocation, "not-invoked");
    const badRange = cycle({ intent: { ...intent, base: "0".repeat(40) } });
    assert.equal(badRange.route, "BLOCKED");
    assert.equal(badRange.reviewerInvocation, "not-invoked");
  },

  // R5, I7: a throw before runtime.invoke is entered means the critic was
  // definitely not invoked.
  "R5 buildInvocation failure is not-invoked": () => {
    const outcome = cycle({ resolveRuntime: admitted(stubRuntime({ buildInvocation: () => { throw new Error("build failed"); } })) });
    assert.equal(outcome.reviewerInvocation, "not-invoked");
    const isolation = cycle({ resolveRuntime: admitted(stubRuntime({ isolationEvidence: () => { throw new Error("isolation failed"); } })) });
    assert.equal(isolation.reviewerInvocation, "not-invoked");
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
    assert.equal(readdirSync(runs).length, 2, "D1: each run gets its own run directory");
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
    assert.equal(second.route, "BLOCKED", JSON.stringify(second));
    assert.equal(second.problem, "packet-exists");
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
  // before checks. Whether the assembled packet fits the budget still
  // depends on check output, so that stop stays after evidence.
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
    assert.equal(over.routeReason, "packet-over-budget", JSON.stringify(over));
    assert.equal(existsSync(oversized.marker), true, "P1: the size limit itself is applied after evidence");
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
    const { status, json } = runCli(["run", "--intent", writeIntentFile(viaCli.intent), "--out", path.join(work, "runs-p2-cli")], { ...process.env, TORTURE_REVIEWER_TIMEOUT_MS: "abc" });
    assertOperational(json, "invalid-reviewer-timeout", "P2 via CLI");
    assertBeforeChecks(json, viaCli, "P2 via CLI");
    assert.equal(status, 21);
  },

  // P3, preflight ordering: reviewer availability and admission are
  // established before checks. The stop keeps its BLOCKED route.
  "P3 unavailable or unadmitted reviewer fails before checks": () => {
    const none = marked("p3-none");
    assertBlockedBeforeChecks(cycle({ intent: none.intent, resolveRuntime: () => ({ ok: false, problem: "no-admitted-reviewer", probes: [] }) }), none, "no-admitted-reviewer", "P3 none");
    const runtime = stubRuntime({});
    const unprobed = marked("p3-unprobed");
    assertBlockedBeforeChecks(cycle({ intent: unprobed.intent, resolveRuntime: () => ({ ok: true, runtime, probes: [] }) }), unprobed, "no-admitted-reviewer", "P3 unprobed");
    const refused = marked("p3-refused");
    const notAdmitted = { ...runtime.probe(), admitted: false, errors: ["not logged in"] };
    const outcome = cycle({ intent: refused.intent, resolveRuntime: () => ({ ok: true, runtime, probes: [notAdmitted] }) });
    assertBlockedBeforeChecks(outcome, refused, "no-admitted-reviewer", "P3 refused");
    assert.ok(outcome.violations?.some((entry) => entry.rule === "runtime.admission"), "P3: the probe summary is reported");
    const viaCli = marked("p3-cli");
    const { status, json } = runCli(["run", "--intent", writeIntentFile(viaCli.intent), "--reviewer", "no-such-reviewer", "--out", path.join(work, "runs-p3-cli")]);
    assertBlockedBeforeChecks(json, viaCli, "no-admitted-reviewer", "P3 via CLI");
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
      assertBlockedBeforeChecks(outcome, subject, routeReason, `P4 ${label}`);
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
    assertBlockedBeforeChecks(cycle({ intent: inside.intent, artifactStore: undefined, outDir: insideOut }), inside, "artifact-dir-inside-review-workspace", "P5 inside");
    assert.equal(existsSync(insideOut), false, "P5: nothing is created inside the review repository");
    writeFileSync(path.join(subject.dir, ".git", "info", "exclude"), "ignored-runs/\n");
    const ignored = marked("p5-ignored", subject);
    assertBlockedBeforeChecks(cycle({ intent: ignored.intent, artifactStore: undefined, outDir: path.join(subject.dir, "ignored-runs") }), ignored, "artifact-dir-inside-review-workspace", "P5 ignored");
    const atRoot = marked("p5-root", subject);
    assertBlockedBeforeChecks(cycle({ intent: atRoot.intent, artifactStore: undefined, outDir: subject.dir }), atRoot, "artifact-dir-inside-review-workspace", "P5 repository root");
    const relative = marked("p5-relative", subject);
    const { status, json } = runCli(["run", "--intent", writeIntentFile(relative.intent), "--out", "rel-runs"], process.env, subject.dir);
    assertBlockedBeforeChecks(json, relative, "artifact-dir-inside-review-workspace", "P5 relative via CLI");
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
    assertBlockedBeforeChecks(cycle({ intent: viaOut.intent, artifactStore: undefined, outDir: path.join(link, "runs") }), viaOut, "artifact-dir-inside-review-workspace", "P6 --out");
    const viaHome = marked("p6-home", subject);
    const outcome = withEnv("TORTURE_HOME", link, () => cycle({ intent: viaHome.intent, artifactStore: undefined }));
    assertBlockedBeforeChecks(outcome, viaHome, "artifact-dir-inside-review-workspace", "P6 TORTURE_HOME");
    assert.equal(git(subject.dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"]), "", "P6: the review repository is untouched");
  },

  // P7: the configured (TORTURE_HOME) and built-in (~/.torture/runs)
  // default roots are checked against the review repository before checks.
  "P7 configured or default artifact root inside the review repository fails before checks": () => {
    const subject = buildRepo();
    const configured = marked("p7-configured", subject);
    const first = runCli(["run", "--intent", writeIntentFile(configured.intent)], envWith({ TORTURE_HOME: path.join(subject.dir, "torture-home") }));
    assertBlockedBeforeChecks(first.json, configured, "artifact-dir-inside-review-workspace", "P7 TORTURE_HOME");
    assert.equal(first.status, 21);
    const builtIn = marked("p7-default", subject);
    const second = runCli(["run", "--intent", writeIntentFile(builtIn.intent)], envWith({ HOME: subject.dir, USERPROFILE: subject.dir }));
    assertBlockedBeforeChecks(second.json, builtIn, "artifact-dir-inside-review-workspace", "P7 ~/.torture/runs");
    assert.equal(second.status, 21);
    const prepareOnly = marked("p7-prepare", subject);
    const third = runCli(["run", "--intent", writeIntentFile(prepareOnly.intent), "--prepare-only"], envWith({ TORTURE_HOME: path.join(subject.dir, "torture-home") }));
    assertBlockedBeforeChecks(third.json, prepareOnly, "artifact-dir-inside-review-workspace", "P7 prepare-only");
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
      ["run", "--intent", writeIntentFile(viaCli.intent), "--prepare-only", "--reviewer", "no-such-reviewer", "--out", path.join(work, "runs-p8-cli")],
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
      resolveRuntime: (preference) => {
        resolutions += 1;
        markerAtResolution = existsSync(subject.marker);
        return resolveReviewer({ preference: preference ?? "stub", runtimeFactory: () => runtime });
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
  // review and on prepare-only. The stop keeps its BLOCKED route.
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
        assertBlockedBeforeChecks(outcome, subject, "supporting-content", tag);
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

  // Compatibility: verify is unchanged, so every frozen receipt, including
  // the prompt-unavailable skip receipt, still verifies.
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

// The entry observation succeeds; the exit observation (after the critic
// boundary) throws.
function observeThenThrow(): SnapshotReaderPort["observeWorkspace"] {
  const real = createGitSnapshotReader();
  let calls = 0;
  return (dir: string) => {
    calls += 1;
    if (calls > 1) throw new Error("exit observation exploded");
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
