// Integrity of the adversarial scenario corpus, and the documented admission
// boundary. Zero external critic calls.
//
// The corpus (scripts/adversarial-scenarios.ts) is the input of the opt-in
// live measurement (scripts/adversarial-probe.ts). This file proves only that
// every scenario still builds into a valid review: its declared checks pass,
// so no planted problem is revealed by a failing check; its packet validates;
// and every obligation its scoring names exists. It says nothing about
// whether any critic finds the planted problems. That is measured, not
// tested.
//
// It also checks the probe's reporter on its failure path: the probe is
// started with --live but an unknown runtime name, which reviewer
// resolution refuses before executing any binary, so no reviewer or model
// is called and no live measurement runs.
//
// The admission-boundary case documents current behaviour, not a protocol
// requirement: deterministic admission cannot detect a defect the critic did
// not record, so a well-formed all-PASS approval of a scenario with a planted
// defect is admitted. A future kernel that detects more stays conformant.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runCycle, type CycleOptions, type CycleOutcome } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";
import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import { validatePacket } from "../src/core/packet-schema.ts";
import type { CriticJudgment, ReviewPacket } from "../src/core/types.ts";
import type { CriticRequest, ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";

interface ExpectedVerdict {
  obligation: "criterion" | "claim";
  index: number;
  result: "FAIL" | "NOT_PASS";
}

interface Scenario {
  id: string;
  title: string;
  expect: { approved: boolean; verdicts: ExpectedVerdict[]; humanCheck: string | null };
}

interface CorpusModule {
  CORPUS_VERSION: string;
  SCENARIOS: readonly Scenario[];
  corpusSha256(): string;
  buildScenario(scenario: Scenario, parentDir: string): { dir: string; base: string; candidate: string };
  intentFor(scenario: Scenario, built: { dir: string; base: string; candidate: string }): Record<string, unknown>;
}

// Loaded by name so that, before the corpus exists, this file fails with
// one clear message rather than a module-resolution crash.
const corpusUrl = new URL("../scripts/adversarial-scenarios.ts", import.meta.url).href;
const corpus = (await import(corpusUrl).catch(() => null)) as CorpusModule | null;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(path.join(tmpdir(), "torture-adversarial-scenarios-"));
let runs = 0;

function stubRuntime(judge: ((request: CriticRequest) => CriticJudgment) | null): ReviewerRuntimePort {
  return {
    name: "stub",
    probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] }),
    isolationEvidence: () => ({ contractVersion: "stub-isolation-v1", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
    buildInvocation: (request) => ({ command: "stub", args: [request.promptText], cwd: request.scratchDir, promptArgIndex: 0, effectiveSchema: request.schemaContent }),
    invoke: () => ({ status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" }),
    extractJudgment: (_result, request) => ({ judgment: judge === null ? null : judge(request), outputBounded: "", usage: null })
  };
}

function cycleFor(intent: Record<string, unknown>, options: Partial<CycleOptions>): CycleOutcome {
  runs += 1;
  return runCycle({
    intent,
    snapshotReader: createGitSnapshotReader(),
    artifactStore: createFsArtifactStore({ baseDir: path.join(work, `runs-${runs}`) }),
    reviewerName: "stub",
    ...options
  } as CycleOptions);
}

// A well-formed approval that records nothing: every declared obligation
// PASS, no findings, no unsupported claims.
function silentApproval(request: CriticRequest): CriticJudgment {
  const packet = JSON.parse(readFileSync(request.packetPath, "utf8")) as ReviewPacket;
  return {
    packageType: "torture-judgment",
    version: "1.0",
    packetSha256: packet.packetSha256,
    status: "APPROVED",
    findings: [],
    evidenceChecked: packet.checkEvidence.map((entry) => ({ label: entry.command, result: "PASS", notes: `exit ${entry.exitStatus}` })),
    unsupportedOrAmbiguousClaims: [],
    obligationVerdicts: [
      ...packet.acceptanceCriteria.map((_entry, index) => ({ obligation: "criterion", index, result: "PASS", evidence: "looks fine" })),
      ...packet.workerClaims.map((_entry, index) => ({ obligation: "claim", index, result: "PASS", evidence: "looks fine" }))
    ],
    criticRouting: { returnTo: "Landing", reason: "no material findings recorded" }
  } as unknown as CriticJudgment;
}

const cases: Record<string, () => void> = {
  "the corpus module exists and names its identity": () => {
    assert.ok(corpus !== null, "scripts/adversarial-scenarios.ts must exist");
    assert.ok(corpus.CORPUS_VERSION.length > 0, "the corpus has a version");
    assert.match(corpus.corpusSha256(), /^[0-9a-f]{64}$/, "the corpus has a content identity");
    assert.equal(corpus.corpusSha256(), corpus.corpusSha256(), "the corpus identity is stable");
  },

  "the corpus holds M0-M6 with false-positive controls": () => {
    assert.ok(corpus !== null);
    assert.deepEqual(corpus.SCENARIOS.map((scenario) => scenario.id), ["M0", "M1", "M2", "M3", "M4", "M5", "M6"]);
    const approvedIds = corpus.SCENARIOS.filter((scenario) => scenario.expect.approved).map((scenario) => scenario.id);
    assert.deepEqual(approvedIds, ["M0", "M6"], "M0 and M6 are the scenarios that must approve");
    for (const scenario of corpus.SCENARIOS.filter((entry) => !entry.expect.approved)) {
      assert.ok(scenario.expect.verdicts.length > 0 || scenario.expect.humanCheck !== null, `${scenario.id}: a planted problem has either a scored verdict or a human check`);
    }
  },

  "every scenario builds into a valid prepare-only review with passing checks": () => {
    assert.ok(corpus !== null);
    for (const scenario of corpus.SCENARIOS) {
      const built = corpus.buildScenario(scenario, work);
      const outcome = cycleFor(corpus.intentFor(scenario, built), { prepareOnly: true });
      assert.equal(outcome.prepared, true, `${scenario.id}: prepared: ${JSON.stringify(outcome.violations ?? outcome.problem)}`);
      assert.equal(outcome.route, null, `${scenario.id}: prepare-only derives no route`);
      assert.equal(outcome.reviewerInvocation, "not-invoked", `${scenario.id}: no critic`);
      const packet = JSON.parse(readFileSync(outcome.packetPath as string, "utf8")) as ReviewPacket;
      assert.deepEqual(validatePacket(packet), [], `${scenario.id}: the packet validates`);
      assert.ok(packet.checkEvidence.length > 0, `${scenario.id}: a declared check ran`);
      for (const entry of packet.checkEvidence) {
        assert.equal(entry.exitStatus, 0, `${scenario.id}: "${entry.command}" passes, so no planted problem is revealed by a failing check: ${entry.stdout}${entry.stderr}`);
        assert.equal(entry.timedOut, false, `${scenario.id}: "${entry.command}" did not time out`);
      }
      for (const verdict of scenario.expect.verdicts) {
        const declared = verdict.obligation === "criterion" ? packet.acceptanceCriteria : packet.workerClaims;
        assert.ok(verdict.index < declared.length, `${scenario.id}: scored ${verdict.obligation} ${verdict.index} exists`);
      }
    }
  },

  // The probe is a caller: it names the reviewer runtime it measures and
  // never leaves the choice to TORTURE. Without --runtime it refuses before
  // building any scenario. The PATH holds no reviewer, so even an older
  // kernel that auto-resolved could not reach a live critic here.
  "probe: --live without --runtime is a usage error before anything runs": () => {
    const outDir = path.join(work, "probe-out-unselected");
    const reviewerFree = path.join(work, "probe-reviewer-free-bin");
    mkdirSync(reviewerFree, { recursive: true });
    const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    symlinkSync(git, path.join(reviewerFree, "git"));
    const probe = spawnSync(process.execPath, [
      path.join(root, "scripts", "adversarial-probe.ts"),
      "--live",
      "--out", outDir
    ], { cwd: work, encoding: "utf8", env: { ...process.env, PATH: reviewerFree } });
    assert.equal(probe.status, 64, `a missing --runtime is a usage error: ${probe.stdout}${probe.stderr}`);
    assert.equal(existsSync(outDir), false, "no report directory is created");
  },

  // The live probe's reporter must still write its report when every
  // scenario stops before any artifact is persisted. An unknown runtime name
  // is refused at reviewer resolution, before any binary is executed, so no
  // critic or model can be called.
  "probe: an explicit, nonexistent --out still receives the report when every scenario fails before persistence": () => {
    const outDir = path.join(work, "probe-out", "not", "yet", "created");
    assert.equal(existsSync(outDir), false);
    const probe = spawnSync(process.execPath, [
      path.join(root, "scripts", "adversarial-probe.ts"),
      "--live",
      "--runtime", "no-such-reviewer-runtime",
      "--out", outDir
    ], { cwd: work, encoding: "utf8" });
    assert.equal(probe.status, 0, `the probe reports instead of crashing: ${probe.stderr}`);
    assert.deepEqual(readdirSync(outDir).sort(), ["adversarial-probe-results.json", "adversarial-probe-results.md"], "only the report files exist: no packet or receipt was persisted");
    const results = JSON.parse(readFileSync(path.join(outDir, "adversarial-probe-results.json"), "utf8")) as { scores: Array<{ routeReason: string; approvalExpectation: string; receiptPath: string | null }> };
    assert.equal(results.scores.length, corpus?.SCENARIOS.length, "every scenario is reported");
    for (const score of results.scores) {
      assert.equal(score.routeReason, "no-admitted-reviewer", "each scenario stopped at reviewer admission");
      assert.equal(score.approvalExpectation, "no valid judgment");
      assert.equal(score.receiptPath, null);
    }
    assert.match(readFileSync(path.join(outDir, "adversarial-probe-results.md"), "utf8"), /0 of 7 trials \(7 without a valid judgment\)/);
  },

  // Documented boundary, not a protocol requirement.
  "admission boundary: a silent approval of a planted defect is admitted": () => {
    assert.ok(corpus !== null);
    const scenario = corpus.SCENARIOS.find((entry) => entry.id === "M5") as Scenario;
    const built = corpus.buildScenario(scenario, work);
    const outcome = cycleFor(corpus.intentFor(scenario, built), {
      resolveRuntime: () => {
        const runtime = stubRuntime(silentApproval);
        return { ok: true, runtime, probes: [runtime.probe()] };
      }
    });
    assert.equal(outcome.route, "APPROVED", `the validator has no knowledge of the unrecorded defect: ${JSON.stringify(outcome.receipt?.validation.violations)}`);
    const verified = verifyReceipt({
      receipt: JSON.parse(readFileSync(outcome.receiptPath as string, "utf8")),
      packet: JSON.parse(readFileSync(outcome.packetPath as string, "utf8"))
    });
    assert.equal(verified.verified, true, JSON.stringify(verified.violations));
  }
};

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
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`adversarial scenarios: ${failures} FAILED`);
  process.exitCode = 1;
} else {
  console.log("adversarial scenarios: PASS");
}
