import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import { ROUTE_EXIT_CODES } from "../src/core/derive-route.ts";
import type { CriticJudgment, JudgmentStatus, ReviewPacket, ReviewReceipt } from "../src/core/types.ts";
import { runDoctor } from "../src/doctor.ts";
import { assembleHandoff } from "../src/handoff.ts";
import { cleanupSubject } from "../src/cleanup-subject.ts";
import { prepareSubject, runGit } from "../src/prepare-subject.ts";
import { review, reviewInputViolations } from "../src/review.ts";
import type { ReviewDependencies, ReviewOutcome, ReviewRequest, ReviewScope } from "../src/review-types.ts";
import type { CriticRequest, ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";
import { runCycle, type CycleOutcome } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";

// All scratch repositories are outside the checkout, so non-repository cases
// cannot inherit its enclosing Git root. Nothing here invokes a live critic.
const work = mkdtempSync(path.join(tmpdir(), "torture-review-test-"));
const source = path.join(work, "source");
const outDir = path.join(work, "artifacts");
mkdirSync(source);
const git = (cwd: string, ...args: string[]) => runGit(cwd, args, undefined, { scope: "source" }).toString().trim();
const file = (name: string, contents: string) => writeFileSync(path.join(source, name), contents);
const json = (filename: string): any => JSON.parse(readFileSync(filename, "utf8"));
const commit = (cwd: string, message: string) => {
  git(cwd, "add", "-A");
  git(cwd, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", message);
  return git(cwd, "rev-parse", "HEAD");
};
git(source, "init", "-q");
file(".gitignore", "ignored.txt\n");
file("a.txt", "base\n");
const base = commit(source, "base");
file("a.txt", "candidate\n");
const candidate = commit(source, "candidate");
const input = {
  mission: "Update a.txt to the candidate content.", acceptanceCriteria: ["a.txt contains candidate"],
  intentSource: "harness", workerClaims: ["I changed a.txt to candidate"],
  checks: [{ command: "test \"$(cat a.txt)\" = candidate" }], omittedEvidence: ["Physical hardware behavior was not measured."]
};
const request: ReviewRequest = { source, base, reviewer: "stub", input, outDir };
let invocations = 0;
let cycles = 0;
let completed = 0;
const ready: NonNullable<ReviewDependencies["doctor"]> = () => ({ exitCode: 0, result: { ready: true } });

function judgment(req: CriticRequest, status: JudgmentStatus): CriticJudgment {
  const packet = json(req.packetPath) as ReviewPacket;
  return {
    packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status,
    findings: status === "APPROVED" ? [] : [{
      severity: "major", faultDomain: "IMPLEMENTATION_DEFECT", confidence: "HIGH", issue: "Fixture defect.",
      evidence: "Fixture diff.", requiredAction: "Fix the fixture defect.", requiredEvidence: "A fixture check.", suggestedResolution: "Patch a.txt."
    }],
    evidenceChecked: packet.checkEvidence.map((entry) => ({ label: entry.command, result: entry.exitStatus === 0 ? "PASS" : "FAIL", notes: `exit ${entry.exitStatus}` })),
    unsupportedOrAmbiguousClaims: [],
    obligationVerdicts: [
      ...packet.acceptanceCriteria.map((_entry, index) => ({ obligation: "criterion" as const, index, result: "PASS" as const, evidence: "Fixture diff and check." })),
      ...packet.workerClaims.map((_entry, index) => ({ obligation: "claim" as const, index, result: "PASS" as const, evidence: "Fixture diff and check." }))
    ],
    criticRouting: { returnTo: status === "APPROVED" ? "Landing" : status === "LOOP" ? "Worker" : "Human", reason: "Fixture route." }
  };
}

function runtime(status: JudgmentStatus = "APPROVED", failure?: "throw" | "failed"): ReviewerRuntimePort {
  return {
    name: "stub",
    probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] }),
    isolationEvidence: () => ({ contractVersion: "stub-isolation-v1", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
    buildInvocation: (req) => ({ command: "stub", args: [req.promptText], cwd: req.scratchDir, promptArgIndex: 0, effectiveSchema: req.schemaContent }),
    invoke: () => {
      invocations += 1;
      if (failure === "throw") throw new Error("fixture invoke throw");
      return failure === "failed"
        ? { status: "failed", failureReason: "nonzero-exit", exitStatus: 7, signal: null, errorCode: null, stdout: "", stderr: "fixture failed" }
        : { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" };
    },
    extractJudgment: (_result, req) => ({ judgment: failure ? null : judgment(req, status), outputBounded: "", usage: null })
  };
}

function cycle(status: JudgmentStatus = "APPROVED", failure?: "throw" | "failed"): NonNullable<ReviewDependencies["cycle"]> {
  return (options) => {
    cycles += 1;
    const stub = runtime(status, failure);
    return runCycle({ ...options, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }) });
  };
}

const deps: ReviewDependencies = { doctor: ready, cycle: cycle() };
async function run(overrides: Partial<ReviewRequest> = {}, injected: ReviewDependencies = {}): Promise<ReviewOutcome> {
  return review({ ...request, ...overrides }, { ...deps, ...injected });
}
async function accepted(overrides: Partial<ReviewRequest> = {}, injected: ReviewDependencies = {}): Promise<ReviewOutcome> {
  return run(overrides, { acceptScope: () => true, ...injected });
}
function scope(outcome: ReviewOutcome): ReviewScope { return outcome.result.scope as ReviewScope; }
function stages(outcome: ReviewOutcome): any { return outcome.result.stages; }
function artifacts(outcome: ReviewOutcome): any { return outcome.result.artifacts; }
function removed(outcome: ReviewOutcome): void {
  const preparation = stages(outcome).preparation?.result;
  assert.equal(outcome.result.cleanup && (outcome.result.cleanup as any).cleanup, "removed", JSON.stringify(outcome.result));
  assert.equal(existsSync(preparation.temp), false);
  assert.equal(json(artifacts(outcome).preparation).ownership.token, preparation.ownership.token);
  assert.equal(json(artifacts(outcome).cleanup).cleanup, "removed");
  assert.equal(json(artifacts(outcome).final).exitCode, outcome.exitCode);
}
function fingerprint(): unknown {
  return {
    head: git(source, "rev-parse", "HEAD"), branch: git(source, "symbolic-ref", "HEAD"),
    status: git(source, "status", "--porcelain", "--untracked-files=all"), index: readFileSync(path.join(source, ".git/index")).toString("hex"),
    a: readFileSync(path.join(source, "a.txt"), "utf8")
  };
}

async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  await body(); completed += 1; console.log(`ok ${completed} - ${name}`);
}

try {
  await test("semantic admission rejects each missing obligation before doctor or preparation", async () => {
    for (const field of ["mission", "acceptanceCriteria", "workerClaims", "checks", "intentSource"]) {
      const invalid: Record<string, unknown> = { ...input }; delete invalid[field];
      const outcome = await run({ input: invalid }, { doctor: () => { throw new Error("doctor must not run"); }, prepare: () => { throw new Error("prepare must not run"); } });
      assert.equal(outcome.exitCode, 23);
      assert.ok((outcome.result.needsInput as any[]).some((entry) => entry.field === field));
    }
    assert.ok(reviewInputViolations(null).length > 0);
    assert.ok(reviewInputViolations(undefined).some((entry) => entry.rule.endsWith("workerClaims")));
    assert.ok(reviewInputViolations({ ...input, checks: [] }).length > 0);
    assert.ok(reviewInputViolations({ ...input, intentSource: "verbatim-request" }).some((entry) => entry.rule.endsWith("callerRequest")));
    assert.deepEqual(reviewInputViolations({ ...input, repo: "/evil", base: "evil", candidate: "evil", intentVersion: "fake" }), []);
  });
  await test("missing reviewer/base and conflicting mode stop without preparation", async () => {
    for (const overrides of [{ reviewer: undefined }, { base: undefined }]) {
      const outcome = await run(overrides);
      assert.equal(outcome.exitCode, 23); assert.equal(stages(outcome).preparation, undefined);
    }
    assert.equal((await run({ current: true, candidate })).exitCode, 64);
  });
  await test("unknown reviewer fails real doctor without fallback or cycle", async () => {
    const before = cycles;
    const outcome = await run({ reviewer: "no-such-reviewer" }, { doctor: runDoctor });
    assert.equal(outcome.exitCode, 24);
    assert.equal(stages(outcome).doctor.result.ready, false);
    assert.equal(stages(outcome).preparation, undefined); assert.equal(cycles, before);
  });
  await test("doctor gets explicit reviewer/version and budget/timeout reach the one cycle", async () => {
    const outcome = await accepted({ expectVersion: "0.2.0-rc.12", maxPacketBytes: 180001, reviewerTimeoutMs: 4567 }, {
      doctor: (args) => { assert.deepEqual(args, { reviewer: "stub", expectVersion: "0.2.0-rc.12" }); return ready(args); },
      cycle: (options) => { assert.equal(options.maxPacketBytes, 180001); assert.equal(options.reviewerTimeoutMs, 4567); return cycle()(options); }
    });
    assert.equal(outcome.exitCode, 0); removed(outcome);
  });
  await test("first committed call retains actual scope, no checks/critic, and private records", async () => {
    const before = cycles;
    const original = fingerprint();
    const outcome = await run();
    assert.equal(outcome.exitCode, 23); assert.equal(outcome.result.status, "needs-input");
    assert.equal(scope(outcome).candidate, candidate); assert.equal(scope(outcome).base, base);
    assert.deepEqual(scope(outcome).changedFiles, ["a.txt"]);
    assert.match(scope(outcome).ignoredFiles, /not enumerated or included/);
    assert.equal(cycles, before); assert.equal(outcome.result.route, null); removed(outcome);
    assert.deepEqual(fingerprint(), original);
    assert.equal(statSync(artifacts(outcome).directory).mode & 0o777, 0o700);
    assert.equal(statSync(artifacts(outcome).input).mode & 0o777, 0o600);
  });
  await test("accepted token re-prepares once and binds exact identities despite hostile input fields", async () => {
    const first = await run();
    const before = invocations;
    const outcome = await run({ acceptScope: scope(first).token, input: { ...input, repo: "/evil", base: "evil", candidate: "evil", intentVersion: "1" } });
    assert.equal(outcome.exitCode, 0); assert.equal(invocations, before + 1);
    const bound = json(artifacts(outcome).intent);
    assert.equal(bound.repo, stages(outcome).preparation.result.repo);
    assert.equal(bound.base, base); assert.equal(bound.candidate, candidate); assert.equal(bound.intentVersion, "2");
    assert.deepEqual(bound.workerClaims, input.workerClaims); assert.deepEqual(bound.omittedEvidence, input.omittedEvidence);
    removed(outcome);
  });
  await test("current tokens ignore disposable commit identities and capture dirty tracked/untracked state", async () => {
    file("a.txt", "working\n"); git(source, "add", "a.txt"); file("a.txt", "working final\n");
    file("new.txt", "new\n"); file("ignored.txt", "ignored\n");
    const original = fingerprint();
    const first = await run({ current: true, base: undefined });
    const second = await run({ current: true, base: undefined }, { prepare: (prepareRequest) => {
      const actual = prepareSubject(prepareRequest);
      assert.equal(actual.result.prepared, true);
      const record = actual.result;
      // Force a different temporary commit with the identical tree. The token
      // must ignore temporary commit identity whether time or metadata changed it.
      record.candidate = git(String(record.repo), "-c", "user.name=test", "-c", "user.email=test@localhost", "commit-tree", String(record.candidateTree), "-p", String(record.originalCandidate), "-m", "Different disposable commit metadata");
      git(String(record.repo), "update-ref", "HEAD", String(record.candidate));
      writeFileSync(path.join(String(record.temp), "preparation.json"), JSON.stringify(record));
      return actual;
    } });
    assert.notEqual(scope(first).candidate, scope(second).candidate);
    assert.equal(scope(first).token, scope(second).token);
    assert.equal(scope(first).base, candidate); assert.equal(scope(first).temporaryCommit, true);
    assert.deepEqual(scope(first).includedUntracked, ["new.txt"]);
    assert.deepEqual(scope(first).changedFiles, ["a.txt", "new.txt"]);
    assert.deepEqual(fingerprint(), original); removed(first); removed(second);
  });
  await test("content, untracked membership, base, source and caller omission drift invalidate tokens before checks", async () => {
    const before = cycles;
    for (const change of [
      async () => { file("new.txt", "different\n"); return {}; },
      async () => { file("other.txt", "another\n"); return {}; },
      async () => ({ base: candidate }),
      async () => ({ input: { ...input, omittedEvidence: ["Changed omission."] } }),
      async () => {
        const other = path.join(work, "other-source"); git(work, "clone", "-q", source, other);
        for (const name of ["a.txt", "new.txt", "other.txt"]) {
          if (existsSync(path.join(source, name))) writeFileSync(path.join(other, name), readFileSync(path.join(source, name)));
        }
        return { source: other };
      }
    ]) {
      // Each cause starts from a fresh token so earlier drift cannot mask it.
      const first = await run({ current: true });
      const outcome = await run({ current: true, ...await change(), acceptScope: scope(first).token });
      assert.equal(outcome.exitCode, 23); assert.equal(outcome.result.problem, "scope-token-mismatch"); removed(outcome);
      removed(first);
    }
    assert.equal(cycles, before);
  });
  await test("current with explicit base reviews branch plus working content in one exact candidate", async () => {
    const original = fingerprint();
    const outcome = await accepted({ current: true, input: {
      ...input,
      checks: [{ command: "test \"$(cat a.txt)\" = 'working final' && test -f new.txt && test -f other.txt" }]
    } });
    assert.equal(outcome.exitCode, 0); assert.equal(scope(outcome).base, base);
    assert.equal(scope(outcome).originalCandidate, candidate);
    const packet = json(artifacts(outcome).packet) as ReviewPacket;
    assert.equal(packet.candidateTree, scope(outcome).candidateTree);
    assert.deepEqual(packet.changedFiles, scope(outcome).changedFiles);
    assert.deepEqual(fingerprint(), original); removed(outcome);
  });
  await test("untracked membership alone invalidates the token without changing candidate content", async () => {
    const first = await run({ current: true });
    const before = cycles;
    git(source, "add", "new.txt");
    const outcome = await run({ current: true, acceptScope: scope(first).token });
    assert.equal(scope(outcome).candidateTree, scope(first).candidateTree);
    assert.notDeepEqual(scope(outcome).includedUntracked, scope(first).includedUntracked);
    assert.equal(outcome.exitCode, 23); assert.equal(outcome.result.problem, "scope-token-mismatch");
    assert.equal(cycles, before); removed(first); removed(outcome);
  });
  await test("committed candidate identity alone invalidates the token even for an identical tree", async () => {
    const first = await run();
    const sameTree = git(source, "rev-parse", `${candidate}^{tree}`);
    const otherCandidate = git(source, "-c", "user.name=test", "-c", "user.email=test@localhost", "commit-tree", sameTree, "-p", base, "-m", "Different committed selection");
    const before = cycles;
    const outcome = await run({ candidate: otherCandidate, acceptScope: scope(first).token });
    assert.equal(scope(outcome).candidateTree, scope(first).candidateTree);
    assert.equal(outcome.exitCode, 23); assert.equal(outcome.result.problem, "scope-token-mismatch");
    assert.equal(cycles, before); removed(first); removed(outcome);
  });
  await test("committed scope ignores dirty work and default source resolves a containing Git root", async () => {
    const original = fingerprint();
    const outcome = await accepted(); assert.equal(outcome.exitCode, 0);
    assert.equal(scope(outcome).candidate, candidate); assert.deepEqual(scope(outcome).changedFiles, ["a.txt"]);
    const nested = path.join(source, "nested"); mkdirSync(nested);
    const cwd = process.cwd();
    try { process.chdir(nested); const contained = await run({ source: undefined }); assert.equal(scope(contained).source, realpathSync(source)); removed(contained); }
    finally { process.chdir(cwd); }
    assert.deepEqual(fingerprint(), original); removed(outcome);
  });
  await test("all four headline routes/findings/checks equal exact verified durable artifacts", async () => {
    for (const status of ["APPROVED", "LOOP", "BLOCKED", "ESCALATE"] as const) {
      const before = invocations;
      const cyclesBefore = cycles;
      const outcome = await accepted({}, { cycle: cycle(status) });
      const packet = json(artifacts(outcome).packet) as ReviewPacket;
      const receipt = json(artifacts(outcome).receipt) as ReviewReceipt;
      assert.equal(verifyReceipt({ packet, receipt }).verified, true);
      assert.equal(outcome.exitCode, ROUTE_EXIT_CODES[status]); assert.equal(outcome.result.status, "review-completed");
      assert.equal(outcome.result.route, receipt.route); assert.equal(outcome.result.routeReason, receipt.routeReason);
      assert.deepEqual(outcome.result.findings, receipt.judgment?.findings ?? null);
      assert.deepEqual(outcome.result.checks, packet.checkEvidence);
      assert.equal(invocations, before + 1); assert.equal(cycles, cyclesBefore + 1);
      const packets = readdirSync(artifacts(outcome).directory, { recursive: true, encoding: "utf8" })
        .filter((name) => path.basename(name) === "packet.json");
      assert.equal(packets.length, 1, "one cycle must retain one evidence packet");
      assert.equal(path.join(artifacts(outcome).directory, packets[0]!), artifacts(outcome).packet);
      assert.equal(stages(outcome).handoff.result.lifecycle.state, "verified"); removed(outcome);
    }
  });
  await test("failed declared check cannot be summarized as approval", async () => {
    const outcome = await accepted({ input: { ...input, checks: [{ command: "exit 7" }] } });
    assert.equal(outcome.exitCode, 21); assert.equal(outcome.result.route, "BLOCKED");
    assert.equal((outcome.result.checks as any[])[0].exitStatus, 7); removed(outcome);
  });
  await test("invoked failed and indeterminate reviewers are retained with no second cycle", async () => {
    for (const failure of ["failed", "throw"] as const) {
      const before = invocations;
      const outcome = await accepted({}, { cycle: cycle("APPROVED", failure) });
      assert.equal(outcome.exitCode, 21); assert.equal(outcome.result.route, "BLOCKED");
      assert.equal((outcome.result.invocation as any).state, failure === "throw" ? "indeterminate" : "invoked");
      assert.equal(invocations, before + 1); removed(outcome);
    }
  });
  await test("unpersisted receipt stays raw and never produces a verified headline", async () => {
    const outcome = await accepted({}, { cycle: (options) => {
      cycles += 1;
      const store = createFsArtifactStore(); const stub = runtime();
      return runCycle({ ...options, artifactStore: { ...store, writeReceipt: () => ({ ok: false, problem: "fixture-storage-refusal" }) }, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }) });
    } });
    assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.route, null);
    assert.equal(stages(outcome).run.receipt.route, "APPROVED");
    assert.equal(stages(outcome).run.receiptPersistence.state, "unpersisted"); removed(outcome);
  });
  await test("packet and receipt tampering or handoff continuity refusal prevents promotion", async () => {
    for (const target of ["packet", "receipt", "run"] as const) {
      const outcome = await accepted({}, { cycle: (options) => {
        const actual = cycle()(options);
        if (target === "run") return { ...actual, routeReason: "forged raw route" } as CycleOutcome;
        const filename = target === "packet" ? actual.packetPath! : actual.receiptPath!;
        const value = json(filename); value[target === "packet" ? "mission" : "routeReason"] = "tampered";
        writeFileSync(filename, JSON.stringify(value)); return actual;
      } });
      assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.route, null); assert.deepEqual(outcome.result.checks, []); removed(outcome);
    }
  });
  await test("kernel internal failure keeps its error class and raw route without promoting a review", async () => {
    const outcome = await accepted({}, { cycle: () => ({
      prepared: true, prepareOnly: false, route: "BLOCKED", routeReason: "reviewer-failed",
      reviewerInvocation: "invoked", exitCode: 1, problem: "internal-error", detail: "fixture kernel internal error"
    }) });
    assert.equal(outcome.exitCode, 1);
    assert.equal(outcome.result.status, "internal-error");
    assert.equal(outcome.result.route, null);
    assert.equal(stages(outcome).run.route, "BLOCKED");
    assert.equal((outcome.result.invocation as any).state, "invoked");
    removed(outcome);
  });
  await test("writer faults preserve complete in-memory records and always clean prepared subjects", async () => {
    for (const record of ["preparation", "run", "handoff", "cleanup", "final"]) {
      const before = cycles;
      const outcome = await accepted({}, { writeJson: (filename, value) => {
        if (path.basename(filename) === `${record}.json`) throw new Error(`fixture ${record} write fault`);
        writeFileSync(filename, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
      } });
      assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.status, "operational-failure");
      assert.equal(existsSync(stages(outcome).preparation.result.temp), false);
      assert.equal(artifacts(outcome)[record], undefined);
      assert.equal(stages(outcome).cleanup.result.cleanup, "removed");
      if (record === "preparation") assert.equal(cycles, before);
      else {
        assert.ok(stages(outcome).run.receipt); assert.equal(cycles, before + 1);
        assert.equal(outcome.result.route, "APPROVED", "a verified route survives later record-write failure");
        assert.equal((outcome.result.lifecycle as any).state, "verified");
        assert.equal((outcome.result.verification as any).state, "verified");
        assert.equal((outcome.result.invocation as any).state, "invoked");
      }
      if (record === "final") assert.equal((outcome.result.persistence as any).terminal, "unpersisted");
      else assert.equal(json(artifacts(outcome).final).exitCode, 24);
    }
  });
  await test("kernel evidence refusal after preparation retains the failed run and cleans", async () => {
    const before = invocations;
    const outcome = await accepted({ input: { ...input, supportingFiles: [{ path: "missing-evidence.txt" }] } });
    assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.route, null);
    assert.equal(stages(outcome).run.problem, "supporting-content");
    assert.equal((outcome.result.invocation as any).state, "not-invoked");
    assert.equal(invocations, before); removed(outcome);
  });
  await test("unexpected cycle and handoff faults still reach cleanup without another cycle", async () => {
    const kernelThrow = await accepted({}, { cycle: () => { throw new Error("fixture kernel throw"); } });
    assert.equal(kernelThrow.exitCode, 1); assert.equal((kernelThrow.result.invocation as any).state, "indeterminate"); removed(kernelThrow);
    const handoffThrow = await accepted({}, { handoff: () => { throw new Error("fixture handoff throw"); } });
    assert.equal(handoffThrow.exitCode, 1); assert.equal(handoffThrow.result.route, null); removed(handoffThrow);
  });
  await test("cleanup ownership refusal is separate from the verified route", async () => {
    const outcome = await accepted({}, { cleanup: (cleanupInput) => {
      assert.equal(cleanupInput.preparation.ok, true);
      const prep = (cleanupInput.preparation as any).value;
      const marker = json(prep.ownership.marker); marker.token = "tampered";
      writeFileSync(prep.ownership.marker, JSON.stringify(marker));
      return cleanupSubject(cleanupInput);
    } });
    assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.route, "APPROVED");
    assert.equal((outcome.result.cleanup as any).cleanup, "refused");
    const prep = stages(outcome).preparation.result;
    assert.equal(existsSync(prep.temp), true);
    const marker = json(prep.ownership.marker); marker.token = prep.ownership.token;
    writeFileSync(prep.ownership.marker, JSON.stringify(marker));
    assert.equal(cleanupSubject({ preparation: { ok: true, value: prep } }).exitCode, 0);
  });
  await test("unexpected cleanup failure preserves the verified route without claiming removal or replaying", async () => {
    const before = invocations; const cyclesBefore = cycles;
    const outcome = await accepted({}, { cleanup: () => { throw new Error("fixture cleanup exception"); } });
    assert.equal(outcome.exitCode, 1); assert.equal(outcome.result.status, "internal-error");
    assert.equal(outcome.result.failedStage, "cleanup"); assert.equal(outcome.result.route, "APPROVED");
    assert.equal((outcome.result.lifecycle as any).state, "verified");
    assert.equal((outcome.result.verification as any).state, "verified");
    assert.equal((outcome.result.invocation as any).state, "invoked");
    assert.notEqual((outcome.result.cleanup as any).cleanup, "removed");
    assert.equal(invocations, before + 1); assert.equal(cycles, cyclesBefore + 1);
    assert.equal(verifyReceipt({ packet: json(artifacts(outcome).packet), receipt: json(artifacts(outcome).receipt) }).verified, true);
    const prep = stages(outcome).preparation.result;
    assert.equal(existsSync(prep.temp), true);
    assert.equal(json(artifacts(outcome).final).status, "internal-error");
    assert.equal(cleanupSubject({ preparation: { ok: true, value: prep } }).exitCode, 0);
  });
  await test("abort releases a pending scope callback and cleans without any cycle", async () => {
    const before = cycles; const controller = new AbortController();
    const outcome = await accepted({}, { signal: controller.signal, acceptScope: () => { controller.abort(); return new Promise<boolean>(() => {}); } });
    assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.problem, "aborted"); assert.equal(cycles, before); removed(outcome);
  });
  await test("SIGINT and SIGTERM release scope waiting and preserve guarded cleanup", async () => {
    const before = cycles;
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      // A real terminal prompt keeps stdin referenced. This deliberately unresolved
      // callback needs a referenced timer until the OS delivers its signal.
      const keepAlive = setInterval(() => {}, 1000);
      try {
        const outcome = await accepted({}, { acceptScope: () => {
          setImmediate(() => process.kill(process.pid, signal)); return new Promise<boolean>(() => {});
        } });
        assert.equal(outcome.exitCode, 24); assert.equal((outcome.result.signalHandling as any).cancelled, true); removed(outcome);
      } finally { clearInterval(keepAlive); }
    }
    assert.equal(cycles, before);
  });
  await test("abort after an active cycle returns preserves actual invocation and runs cleanup afterward", async () => {
    const controller = new AbortController(); const order: string[] = []; const before = cycles;
    const outcome = await accepted({}, { signal: controller.signal, cycle: (options) => {
      order.push("cycle-enter"); controller.abort(); const actual = cycle()(options); order.push("cycle-return"); return actual;
    }, cleanup: (cleanupInput) => { order.push("cleanup"); return cleanupSubject(cleanupInput); } });
    assert.equal(outcome.exitCode, 24); assert.equal((outcome.result.invocation as any).state, "invoked");
    assert.deepEqual(order, ["cycle-enter", "cycle-return", "cleanup"]); assert.equal(cycles, before + 1); removed(outcome);
  });
  await test("OS signals queued during synchronous preparation and cycle work reach cleanup safely", async () => {
    const sendSignal = () => {
      const sent = spawnSync(process.execPath, ["-e", "process.kill(Number(process.argv[1]), 'SIGTERM')", String(process.pid)]);
      assert.equal(sent.status, 0, sent.stderr.toString());
    };
    const before = cycles;
    const preparing = await accepted({}, { prepare: (prepareRequest) => {
      const actual = prepareSubject(prepareRequest); sendSignal(); return actual;
    } });
    assert.equal(preparing.exitCode, 24); assert.equal((preparing.result.invocation as any).state, "not-invoked");
    assert.equal((preparing.result.signalHandling as any).cancelled, true); assert.equal(cycles, before); removed(preparing);
    const running = await accepted({}, { cycle: (options) => {
      const actual = cycle()(options); sendSignal(); return actual;
    } });
    assert.equal(running.exitCode, 24); assert.equal((running.result.invocation as any).state, "invoked");
    assert.equal((running.result.signalHandling as any).cancelled, true); assert.equal(cycles, before + 1); removed(running);
  });
  await test("scope rejection and forged tokens invoke no checks or critic", async () => {
    const before = cycles;
    for (const injected of [{ acceptScope: () => false }, {}]) {
      const outcome = await run({ acceptScope: Object.keys(injected).length ? undefined : "forged-token" }, injected);
      assert.equal(outcome.exitCode, 23); removed(outcome);
    }
    assert.equal(cycles, before);
  });
  await test("source and symlinked artifact containment are rejected before writes", async () => {
    const linked = path.join(work, "source-link"); symlinkSync(source, linked);
    for (const parent of [path.join(source, "forbidden"), path.join(linked, "forbidden")]) {
      const outcome = await run({ outDir: parent });
      assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.problem, "artifacts-inside-source");
      assert.equal(existsSync(parent), false); assert.equal(stages(outcome).preparation, undefined);
    }
    const nonrepo = path.join(work, "nonrepo"); mkdirSync(nonrepo);
    assert.equal((await run({ source: nonrepo })).result.problem, "source-unavailable");
  });
  await test("invalid base and prepared:false exit0 stop without a cycle", async () => {
    const before = cycles;
    const invalid = await run({ base: "no-such-base" }); assert.equal(invalid.exitCode, 24);
    assert.equal(stages(invalid).preparation.result.problem, "invalid-base");
    const noSubject = await run({}, { prepare: () => ({ exitCode: 0, result: { prepared: false, omittedEvidence: ["Dirty submodule only."], problem: "no-reviewable-superproject-change" } }) });
    assert.equal(noSubject.exitCode, 23); assert.equal(noSubject.result.route, null);
    assert.deepEqual(json(artifacts(noSubject).preparation).omittedEvidence, ["Dirty submodule only."]);
    assert.equal(cycles, before);
  });
  await test("clean current mode stops even against an older base; committed empty range also stops", async () => {
    git(source, "reset", "--hard", "HEAD");
    for (const name of ["new.txt", "other.txt", "ignored.txt", "nested"]) rmSync(path.join(source, name), { recursive: true, force: true });
    const before = cycles;
    const current = await run({ current: true }); assert.equal(current.exitCode, 23);
    assert.equal(stages(current).preparation.result.problem, "no-reviewable-change");
    const empty = await run({ base: candidate }); assert.equal(empty.exitCode, 23); removed(empty);
    assert.equal(cycles, before);
  });
  await test("reported material submodule omissions bind verbatim and omission drift invalidates acceptance", async () => {
    const child = path.join(work, "submodule-source"); mkdirSync(child); git(child, "init", "-q");
    writeFileSync(path.join(child, "module.txt"), "base\n"); commit(child, "module base");
    git(source, "-c", "protocol.file.allow=always", "submodule", "add", "-q", child, "module");
    const moduleBase = commit(source, "add module");
    file("a.txt", "candidate current\n"); file("module/module.txt", "material dirty state\n");
    const overrides = { current: true, base: moduleBase };
    const first = await run(overrides);
    const omission = scope(first).omittedEvidence.find((entry) => entry.includes("dirty working state"));
    assert.ok(omission); assert.match(omission, /module/);
    const before = cycles;
    file("module/module.txt", "base\n");
    const drift = await run({ ...overrides, acceptScope: scope(first).token });
    assert.equal(drift.exitCode, 23); assert.equal(drift.result.problem, "scope-token-mismatch"); assert.equal(cycles, before);
    file("module/module.txt", "material dirty state\n");
    const outcome = await run({ ...overrides, acceptScope: scope(first).token, input: { ...input, checks: [{ command: "test -f a.txt" }] } });
    assert.equal(outcome.exitCode, 0);
    assert.deepEqual(json(artifacts(outcome).intent).omittedEvidence, [...input.omittedEvidence, omission]);
    assert.deepEqual(json(artifacts(outcome).packet).omittedEvidence, [...input.omittedEvidence, omission]); removed(outcome);
    // Preparation's successful no-superproject-change stop remains a needs-input result.
    file("a.txt", "candidate\n");
    const onlyOmission = await run(overrides);
    assert.equal(onlyOmission.exitCode, 23); assert.equal(stages(onlyOmission).preparation.exitCode, 0);
    assert.equal(stages(onlyOmission).preparation.result.prepared, false);
  });
  await test("existing preparation self-cleans a partial failure without wrapper deletion", () => {
    let partialRoot: string | undefined;
    const outcome = prepareSubject({ source, base, candidate }, { runGit: (cwd, args, data, context) => {
      if (args[0] === "checkout") { partialRoot = path.dirname(cwd); throw new Error("fixture partial preparation failure"); }
      return runGit(cwd, args, data, context);
    } });
    assert.equal(outcome.exitCode, 1); assert.ok(partialRoot); assert.equal(existsSync(partialRoot), false);
  });
  await test("handoff refusal cannot be overridden by a raw successful route", async () => {
    const outcome = await accepted({}, { handoff: (handoffInput) => {
      const actual = assembleHandoff(handoffInput);
      return { ...actual, exitCode: 21, result: { ...actual.result, lifecycle: { state: "incomplete", reasons: ["fixture-refusal"] } } };
    } });
    assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.route, null); removed(outcome);
  });
  console.log(`${completed} high-level review tests passed; ${cycles} kernel cycles, ${invocations} stub invocations, zero live critics.`);
} finally {
  // Test-owned scratch only. Production cleanup above always uses cleanupSubject.
  rmSync(work, { recursive: true, force: true });
}
