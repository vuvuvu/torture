// Protocol-conformance tests for docs/integration-protocol.md.
//
// Unlike check.ts, which pins current implementation behaviour, each case
// here proves one protocol requirement and names the clause it proves.
// Slice 1 covers operational failure vs route (I8) for the configuration
// and input failures the protocol baseline names, and invocation-state
// reporting (I7) on every structured run result.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildRunCommandOutput } from "../src/cli-output.ts";
import { runCycle, type CycleOptions, type CycleOutcome } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";
import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import type { RuntimeResolution } from "../src/adapters/reviewer/resolve.ts";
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

function withEnv<T>(name: string, value: string, body: () => T): T {
  const previous = process.env[name];
  process.env[name] = value;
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

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env): { status: number | null; json: Record<string, unknown> } {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: work, encoding: "utf8", env });
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(result.stdout) as Record<string, unknown>;
  } catch {
    assert.fail(`run must print a structured result (status ${result.status}): ${result.stdout}${result.stderr}`);
  }
  observed.push(json);
  return { status: result.status, json };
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
  // configuration. The packet already exists at that point; it is reported,
  // but no BLOCKED skip receipt is fabricated beside it.
  "R4 invalid timeout configuration is operational, no fabricated receipt": () => {
    const outcome = withEnv("TORTURE_REVIEWER_TIMEOUT_MS", "abc", () => cycle({}));
    assertOperational(outcome, "invalid-reviewer-timeout", "R4");
    assert.ok(outcome.packetPath !== undefined && existsSync(outcome.packetPath), "R4: the persisted packet is reported");
    assert.deepEqual(receiptFiles(outcome), [], "R4: no receipt file beside the packet");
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
    // stack trace and no JSON.
    const { status, json } = runCli(["run", "--intent", writeIntentFile(), "--out", path.join(work, "cli-runs")], { ...process.env, TMPDIR: path.join(work, "no-such-tmp") });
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

function writeIntentFile(): string {
  const file = path.join(work, "intent.json");
  writeFileSync(file, `${JSON.stringify(intent)}\n`);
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
