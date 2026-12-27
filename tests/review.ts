import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import { ROUTE_EXIT_CODES } from "../src/core/derive-route.ts";
import type { CriticJudgment, JudgmentStatus, ReviewPacket, ReviewReceipt } from "../src/core/types.ts";
import { validateIntent } from "../src/core/validate-intent.ts";
import { runDoctor } from "../src/doctor.ts";
import { assembleHandoff } from "../src/handoff.ts";
import { cleanupSubject } from "../src/cleanup-subject.ts";
import { prepareSubject, runGit } from "../src/prepare-subject.ts";
import { review, reviewInputViolations } from "../src/review.ts";
import { renderHuman } from "../src/review-cli.ts";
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

function runtime(status: JudgmentStatus = "APPROVED", failure?: "throw" | "failed", onInvoke: () => void = () => {}, changes: Partial<CriticJudgment> = {}): ReviewerRuntimePort {
  return {
    name: "stub",
    probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] }),
    isolationEvidence: () => ({ contractVersion: "stub-isolation-v1", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
    buildInvocation: (req) => ({ command: "stub", args: [req.promptText], cwd: req.scratchDir, promptArgIndex: 0, effectiveSchema: req.schemaContent }),
    invoke: () => {
      invocations += 1;
      onInvoke();
      if (failure === "throw") throw new Error("fixture invoke throw");
      return failure === "failed"
        ? { status: "failed", failureReason: "nonzero-exit", exitStatus: 7, signal: null, errorCode: null, stdout: "", stderr: "fixture failed" }
        : { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" };
    },
    extractJudgment: (_result, req) => ({ judgment: failure ? null : { ...judgment(req, status), ...changes }, outputBounded: "", usage: null })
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
    // The exit code and problem are the established readiness contract; the
    // detail names the doctor problem and that the name is not bundled.
    assert.equal(outcome.result.problem, "readiness-failed");
    assert.match(String(outcome.result.detail), /selected-reviewer-not-admitted \(no-such-reviewer: unknown reviewer runtime: no-such-reviewer; the bundled runtimes are claude, codex\)/);
    assert.match(String(outcome.result.detail), /Inspect stages\.doctor\.result\.$/);
  });
  await test("a readiness stop without doctor problems keeps the plain detail", async () => {
    const outcome = await run({}, { doctor: () => ({ exitCode: 21, result: { ready: false } }) });
    assert.equal(outcome.exitCode, 24);
    assert.equal(outcome.result.detail, "The selected reviewer or environment is not ready. Inspect stages.doctor.result.");
  });
  await test("doctor gets explicit reviewer/version and budget/timeout reach the one cycle", async () => {
    const outcome = await accepted({ expectVersion: "0.3.1", maxPacketBytes: 180001, reviewerTimeoutMs: 4567 }, {
      doctor: (args) => { assert.deepEqual(args, { reviewer: "stub", expectVersion: "0.3.1" }); return ready(args); },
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
  // INV-1, acceptance covers what is reviewed. The caller fields are read
  // from the published intent schema, not from review.ts's own field list, so
  // a field the implementation forgot is caught here: it would either fail to
  // reach the bound intent or fail to change the token. A field added to the
  // schema fails the two key-set assertions until this test supplies it.
  // A matching token shows consistency only: scope and input are what was
  // shown. Acceptance is the caller's act, recorded as the scope disposition,
  // and a token that does not match is not a rejection.
  // Reference: docs/high-level-review.md "Scope acceptance".
  await test("INV-1: an accepted token covers every caller field the intent schema defines", async () => {
    const schema = JSON.parse(readFileSync(new URL("../schemas/intent.schema.json", import.meta.url), "utf8")) as { properties: Record<string, unknown>; required: string[] };
    // Bound by the tool from preparation, never taken from caller input.
    const toolOwned = ["intentVersion", "repo", "base", "candidate"];
    const callerFields = Object.keys(schema.properties).filter((key) => !toolOwned.includes(key)).sort();
    const full: Record<string, unknown> = {
      ...input, callerRequest: "Please update a.txt to the candidate content.",
      supportingFiles: [{ path: "a.txt" }], knownRisks: ["A fixture risk."]
    };
    const alternative: Record<string, unknown> = {
      mission: "A different mission.", acceptanceCriteria: [...input.acceptanceCriteria, "a second criterion"],
      intentSource: "verbatim-request", callerRequest: "A different request.", workerClaims: ["A different claim"],
      checks: [{ command: "test -f a.txt" }], supportingFiles: [], knownRisks: ["Another risk."], omittedEvidence: ["Another omission."]
    };
    assert.deepEqual(Object.keys(full).sort(), callerFields, "the fixture supplies every caller field the schema defines");
    assert.deepEqual(Object.keys(alternative).sort(), callerFields, "and one different valid value for each");
    const disposition = (outcome: ReviewOutcome) => stages(outcome).handoff.result.scope.disposition;

    const first = await run({ input: full });
    assert.equal(first.result.problem, "scope-acceptance-required"); assert.equal(disposition(first), "not-reached");
    const token = scope(first).token;
    // Consistency: unchanged input gives the same token whatever the key order.
    const reordered = Object.fromEntries(Object.entries(full).reverse());
    const accepted = await run({ input: reordered, acceptScope: token });
    assert.equal(scope(accepted).token, token); assert.equal(scope(accepted).inputSha256, scope(first).inputSha256);
    assert.equal(accepted.exitCode, 0); assert.equal(disposition(accepted), "accepted");
    // Every caller field reaches the reviewed intent verbatim.
    const bound = json(artifacts(accepted).intent);
    for (const field of callerFields) assert.deepEqual(bound[field], full[field], `INV-1 ${field}: reaches the bound intent`);
    // And the verified packet, which is what the critic saw and the receipt binds.
    const packet = json(artifacts(accepted).packet);
    const inPacket: Record<string, () => unknown> = {
      ...Object.fromEntries(["mission", "acceptanceCriteria", "intentSource", "callerRequest", "workerClaims", "knownRisks", "omittedEvidence"].map((field) => [field, () => packet[field]])),
      checks: () => packet.checkEvidence.map((entry: { command: string }) => ({ command: entry.command })),
      supportingFiles: () => packet.supportingContents.map((entry: { path: string }) => ({ path: entry.path }))
    };
    assert.deepEqual(Object.keys(inPacket).sort(), callerFields, "every caller field has a packet projection");
    for (const field of callerFields) assert.deepEqual(inPacket[field]!(), full[field], `INV-1 ${field}: reaches the verified packet`);
    assert.equal(accepted.result.route, "APPROVED"); assert.equal(stages(accepted).handoff.result.verification.packetSha256, packet.packetSha256);
    removed(first); removed(accepted);

    // Changing or dropping any one caller field invalidates the token before any check or critic.
    const before = cycles;
    for (const field of callerFields) {
      const variants: Record<string, unknown>[] = [{ ...full, [field]: alternative[field] }];
      if (!schema.required.includes(field)) { const dropped = { ...full }; delete dropped[field]; variants.push(dropped); }
      for (const changed of variants) {
        assert.deepEqual(reviewInputViolations(changed), [], `INV-1 ${field}: the variant is valid input`);
        const outcome = await run({ input: changed, acceptScope: token });
        assert.equal(outcome.exitCode, 23, `INV-1 ${field}`); assert.equal(outcome.result.problem, "scope-token-mismatch", `INV-1 ${field}`);
        assert.notEqual(scope(outcome).token, token, `INV-1 ${field}`); assert.notEqual(scope(outcome).inputSha256, scope(first).inputSha256, `INV-1 ${field}`);
        assert.equal(disposition(outcome), "not-reached", `INV-1 ${field}: a stale token is not the caller rejecting this scope`);
        assert.equal(stages(outcome).run, undefined, `INV-1 ${field}`); removed(outcome);
      }
    }
    assert.equal(cycles, before, "INV-1: no check or critic ran under a stale token");
    // Rejection is recorded only for a caller's own decision.
    const declined = await run({ input: full }, { acceptScope: () => false });
    assert.equal(declined.exitCode, 23); assert.equal(disposition(declined), "rejected"); removed(declined);
  });
  // INV-1, caller mutation. review() copies the input before it first
  // suspends, so the token, the bound intent and the packet all describe the
  // input as it was at the call. Without the copy, a caller that edits its own
  // object during the doctor step or inside the scope callback would have one
  // input hashed and accepted and another reviewed. The scope handed to the
  // callback is a copy for the same reason.
  await test("INV-1: input or scope changed by the caller during the review does not reach the intent", async () => {
    const pristine = { ...structuredClone(input), knownRisks: ["A fixture risk."] };
    const reference = await run({ input: structuredClone(pristine) });
    assert.equal(reference.result.problem, "scope-acceptance-required"); removed(reference);

    const live: Record<string, any> = structuredClone(pristine);
    let shown: ReviewScope | undefined;
    const outcome = await run({ input: live }, {
      doctor: (args) => { live.mission = "A mission substituted during readiness."; return ready(args); },
      acceptScope: async (offered) => {
        shown = structuredClone(offered);
        live.workerClaims.push("Claim B, added while the scope was being accepted");
        live.acceptanceCriteria[0] = "A criterion rewritten while the scope was being accepted";
        live.checks[0].command = "false";
        live.knownRisks.length = 0;
        offered.omittedEvidence.push("An omission added by the callback");
        offered.changedFiles!.length = 0;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return true;
      }
    });
    assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result)); assert.equal(outcome.result.route, "APPROVED");
    assert.notDeepEqual(live, pristine, "the caller's own object did change");
    assert.equal(shown?.token, scope(reference).token, "the token shown is the token of the input at the call");
    assert.equal(scope(outcome).inputSha256, scope(reference).inputSha256);
    assert.deepEqual(scope(outcome).changedFiles, ["a.txt"]); assert.deepEqual(scope(outcome).omittedEvidence, scope(reference).omittedEvidence);
    assert.deepEqual(json(artifacts(outcome).input), pristine, "the persisted input is the input at the call");
    const bound = json(artifacts(outcome).intent);
    const packet = json(artifacts(outcome).packet);
    for (const field of ["mission", "acceptanceCriteria", "workerClaims", "knownRisks"] as const) {
      assert.deepEqual(bound[field], pristine[field], `INV-1 ${field}: the bound intent is the accepted input`);
      assert.deepEqual(packet[field], pristine[field], `INV-1 ${field}: so is the verified packet`);
    }
    assert.deepEqual(bound.checks, pristine.checks); assert.deepEqual(packet.checkEvidence.map((entry: { command: string }) => entry.command), pristine.checks.map((entry) => entry.command));
    assert.deepEqual(bound.omittedEvidence, scope(reference).omittedEvidence, "INV-1: the callback cannot add to the bound omissions");
    removed(outcome);

    // Input that is not JSON data is refused before anything is prepared.
    const cyclic: Record<string, unknown> = { ...structuredClone(pristine) }; cyclic.knownRisks = [cyclic];
    const refused = await run({ input: cyclic }, { doctor: () => { throw new Error("doctor must not run"); }, prepare: () => { throw new Error("prepare must not run"); } });
    assert.equal(refused.exitCode, 23); assert.equal(refused.result.problem, "missing-or-invalid-input"); assert.equal(refused.result.failedStage, "input");
  });
  // D8: an input key the intent schema does not define is refused, never
  // dropped. The key set is read from the published schema, not from
  // review.ts, so a schema field the implementation forgot would be refused
  // here as unknown and fail this test. The kernel's own intent validator
  // keeps ignoring unknown keys (historical compatibility).
  await test("unknown input keys are refused as needs-input before preparation, never dropped", async () => {
    const schema = JSON.parse(readFileSync(new URL("../schemas/intent.schema.json", import.meta.url), "utf8")) as { properties: Record<string, unknown> };
    const refuse = { doctor: () => { throw new Error("doctor must not run"); }, prepare: () => { throw new Error("prepare must not run"); } };
    const before = cycles;
    for (const key of ["knownRisk", "omittedEvidences", "acceptanceCriterias", "claims", "notes", "Mission"]) {
      assert.equal(Object.hasOwn(schema.properties, key), false, `${key} is not a schema property`);
      const outcome = await run({ input: { ...input, [key]: ["A disclosure the caller believes they made."] } }, refuse);
      assert.equal(outcome.exitCode, 23, key); assert.equal(outcome.result.status, "needs-input", key);
      assert.equal(outcome.result.problem, "missing-or-invalid-input", key);
      const entry = (outcome.result.needsInput as { field: string; detail: string }[]).find((item) => item.field === key);
      assert.ok(entry !== undefined, `${key}: named in needsInput`);
      assert.match(entry.detail, /not a review input field/, key); assert.match(entry.detail, /knownRisks/, `${key}: the detail lists the fields that exist`);
      assert.equal(outcome.result.scope, null, key); assert.equal(outcome.result.route, null, key);
      assert.equal(stages(outcome).preparation, undefined, key); assert.equal(stages(outcome).run, undefined, key);
      // The same input with a token is refused the same way: no path reviews it.
      assert.equal((await run({ input: { ...input, [key]: "x" }, acceptScope: "0".repeat(64) }, refuse)).exitCode, 23, key);
    }
    assert.equal(cycles, before, "no check or critic ran for an input with an unknown key");
    // Every property the schema defines is a key the boundary knows.
    const everyKey = Object.fromEntries(Object.keys(schema.properties).map((key) => [key, (input as Record<string, unknown>)[key] ?? "x"]));
    assert.deepEqual(reviewInputViolations(everyKey).filter((entry) => /not a review input field/.test(entry.detail)), [], "no schema property is refused as unknown");
    // The kernel validator is unchanged: it still ignores unknown keys.
    assert.deepEqual(validateIntent({ ...input, intentVersion: "2", repo: source, base, candidate, knownRisk: ["x"] }), []);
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
  // INV-2, one outcome model. Each row injects one fault into the real
  // pipeline and states which facts must hold. The facts are separate and
  // none implies another: a route was derived (`route` in the run result), a
  // receipt was built (`receipt`), it was persisted (`receiptPersistence`),
  // the durable pair verified (`verification.state`), and the route was
  // promoted to the review result (`route` at the top level). A stop before
  // the critic boundary derives no route and names its cause in `problem`; a
  // derived route names its cause in `routeReason`. run, handoff and review
  // must agree on every row.
  // Reference: docs/integration-protocol.md "Routes and operational failure".
  await test("INV-2: run, handoff and review agree on one outcome model for every stop and route", async () => {
    type Row = {
      label: string; overrides?: Partial<ReviewRequest>; cycle: NonNullable<ReviewDependencies["cycle"]>;
      derived: false; cause: string;
    } | {
      label: string; overrides?: Partial<ReviewRequest>; cycle: NonNullable<ReviewDependencies["cycle"]>;
      derived: true; cause: string; route: string; built?: false; persisted?: false; exit?: number;
    };
    const stubbed = (options: Parameters<typeof runCycle>[0], stub: ReviewerRuntimePort, extra: Partial<Parameters<typeof runCycle>[0]> = {}) => {
      cycles += 1;
      return runCycle({ ...options, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }), ...extra });
    };
    const repoOf = (options: Parameters<typeof runCycle>[0]) => String((options.intent as { repo: string }).repo);
    const rows: Row[] = [
      { label: "invalid intent", derived: false, cause: "invalid-intent", cycle: (options) => cycle()({ ...options, intent: { ...(options.intent as object), mission: 5 } }) },
      { label: "dirty review workspace", derived: false, cause: "workspace-not-clean", cycle: (options) => { writeFileSync(path.join(repoOf(options), "stray.txt"), "dirty\n"); return cycle()(options); } },
      { label: "reviewer not admitted", derived: false, cause: "no-admitted-reviewer", cycle: (options) => { cycles += 1; return runCycle({ ...options, resolveRuntime: () => ({ ok: false, problem: "no-admitted-reviewer", probes: [] }) }); } },
      { label: "supporting file missing", derived: false, cause: "supporting-content", overrides: { input: { ...input, supportingFiles: [{ path: "missing-evidence.txt" }] } }, cycle: cycle() },
      { label: "packet over budget", derived: false, cause: "packet-over-budget", overrides: { maxPacketBytes: 10 }, cycle: cycle() },
      // A stop after the packet was persisted and before the critic: the
      // packet exists, no route does (INV-3).
      { label: "review repository changed during evidence capture", derived: false, cause: "evidence-time-source-mutation", cycle: (options) => { const real = createGitSnapshotReader(); return stubbed(options, runtime(), { snapshotReader: { ...real, readEvidence: (request) => { const evidence = real.readEvidence(request); writeFileSync(path.join(repoOf(options), "stray.txt"), "dirty\n"); return evidence; } } }); } },
      { label: "reviewer exits nonzero", derived: true, route: "BLOCKED", cause: "reviewer-nonzero-exit", cycle: cycle("APPROVED", "failed") },
      { label: "judgment breaks an admission rule", derived: true, route: "BLOCKED", cause: "invalid-judgment", overrides: { input: { ...input, checks: [{ command: "exit 7" }] } }, cycle: cycle() },
      { label: "repository changed during the critic call", derived: true, route: "BLOCKED", cause: "critic-time-source-mutation", cycle: (options) => stubbed(options, runtime("APPROVED", undefined, () => writeFileSync(path.join(repoOf(options), "stray.txt"), "dirty\n"))) },
      ...(["APPROVED", "LOOP", "BLOCKED", "ESCALATE"] as const).map((status): Row => ({ label: `critic returns ${status}`, derived: true, route: status, cause: "valid-judgment", cycle: cycle(status) })),
      { label: "receipt cannot be written", derived: true, route: "APPROVED", cause: "valid-judgment", persisted: false, cycle: (options) => stubbed(options, runtime(), { artifactStore: { ...createFsArtifactStore(), writeReceipt: () => ({ ok: false, problem: "fixture-storage-refusal" }) } }) },
      // The one case of a route without a receipt: an unexpected failure after
      // derivation keeps the derived route and reports internal-error, exit 1.
      { label: "internal failure after the route is derived", derived: true, route: "APPROVED", cause: "valid-judgment", built: false, exit: 1, cycle: (options) => { let calls = 0; return stubbed(options, runtime(), { now: () => { calls += 1; if (calls > 1) throw new Error("fixture clock failure"); return "2026-01-01T00:00:00.000Z"; } }); } }
    ];
    for (const row of rows) {
      const outcome = await accepted(row.overrides ?? {}, { cycle: row.cycle });
      const run = stages(outcome).run; const handed = stages(outcome).handoff.result;
      const tag = `INV-2 ${row.label}: ${JSON.stringify({ run: { route: run.route, routeReason: run.routeReason, problem: run.problem }, review: handed.review.occurred, top: outcome.result.route })}`;
      const built = row.derived && row.built !== false;
      const persisted = built && row.persisted !== false;
      // Route derivation, in the run result.
      assert.equal(run.route, row.derived ? row.route : null, tag);
      assert.equal(run.routeReason, row.derived ? row.cause : undefined, tag);
      // Receipt construction and persistence are their own facts.
      assert.equal(run.receipt !== undefined, built, tag);
      assert.equal(run.receiptPersistence?.state, built ? (persisted ? "persisted" : "unpersisted") : undefined, tag);
      if (built) { assert.equal(run.receipt.route, row.route, tag); assert.equal(run.receipt.routeReason, row.cause, tag); }
      // A route without a receipt exists only beside internal-error.
      if (row.derived && !built) { assert.equal(run.problem, "internal-error", tag); assert.equal(run.exitCode, 1, tag); }
      // Handoff: a review occurred exactly when a route was derived.
      assert.equal(handed.review.occurred, row.derived, tag);
      assert.equal(handed.verification.state, persisted ? "verified" : row.derived || run.packetPath !== undefined ? "packet-only" : "none", tag);
      if (!row.derived) {
        // A stop: no route at any layer, the cause in `problem` at every layer.
        assert.equal(run.problem, row.cause, tag);
        assert.equal(run.reviewerInvocation, "not-invoked", tag);
        assert.equal(handed.review.route, null, tag); assert.equal(handed.review.routeReason, null, tag);
        assert.equal(handed.review.blocker?.problem, row.cause, tag);
        assert.equal(outcome.result.route, null, tag); assert.equal(outcome.result.status, "operational-failure", tag);
        assert.equal(outcome.result.problem, row.cause, tag); assert.equal(outcome.exitCode, 24, tag);
        assert.equal(outcome.result.failedStage, "run", tag); assert.match(String(outcome.result.nextAction), /^No critic was invoked\./, tag);
        assert.equal(JSON.stringify(outcome.result.stages).includes('"route":"'), false, `${tag}: no stage reports a route`);
        assert.match(renderHuman(outcome.result), new RegExp(`Route: none[^\n]*\nProblem: ${row.cause}`), tag);
      } else {
        // A route: its cause is routeReason, a non-empty string, at every layer that reports the route.
        assert.equal(handed.review.route, row.route, tag); assert.equal(handed.review.routeReason, row.cause, tag);
        assert.equal(handed.review.routeSource, persisted ? "receipt" : "run-result", tag);
        if (persisted) {
          // Verified, so promoted: the review result carries the receipt's route and reason.
          assert.equal(handed.review.blocker, null, `${tag}: a verified route has no blocker; routeReason is its cause`);
          assert.equal(outcome.result.status, "review-completed", tag);
          assert.equal(outcome.result.route, row.route, tag); assert.equal(outcome.result.routeReason, row.cause, tag);
          assert.equal(outcome.exitCode, ROUTE_EXIT_CODES[row.route as JudgmentStatus], tag);
          assert.match(renderHuman(outcome.result), new RegExp(`Route: ${row.route} \\(${row.cause}\\)`), tag);
          if (row.cause === "invalid-judgment") assert.equal(handed.review.judgmentValidation.valid, false, tag);
        } else {
          // Derived but not verified: never promoted, whatever the raw route reads.
          assert.equal(outcome.result.route, null, tag); assert.notEqual(outcome.result.status, "review-completed", tag);
          assert.equal(outcome.exitCode, row.exit ?? 24, tag);
          assert.match(renderHuman(outcome.result), /Route: none/, tag);
        }
      }
      removed(outcome);
    }
  });
  // The codes read like orders, so the human output says what each one means.
  // Each row is a real pipeline result with a stub critic. The pairs that are
  // easy to confuse must read differently, and the JSON result must carry the
  // code alone. This pins the words; it does not show that a reader, human or
  // agent, understands them.
  // Reference: docs/glossary.md "Outcomes that look alike"; docs/routes.md.
  await test("human output tells look-alike outcomes apart and leaves the JSON result alone", async () => {
    const answering = (status: JudgmentStatus, changes: Partial<CriticJudgment>, extra: Partial<Parameters<typeof runCycle>[0]> = {}): NonNullable<ReviewDependencies["cycle"]> => (options) => {
      cycles += 1;
      const stub = runtime(status, undefined, undefined, changes);
      return runCycle({ ...options, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }), ...extra });
    };
    const verdicts = (claim: "FAIL" | "UNSUPPORTED", evidence: string): Partial<CriticJudgment> => ({ obligationVerdicts: [
      { obligation: "criterion", index: 0, result: "PASS", evidence: "Fixture diff and check." },
      { obligation: "claim", index: 0, result: claim, evidence }
    ] });
    const gap = { unsupportedOrAmbiguousClaims: [{ claim: "claim:0 (I changed a.txt)", status: "UNSUPPORTED" as const, requiredResolution: "The author record." }] };
    const finding = (faultDomain: "EVIDENCE_GAP" | "IMPLEMENTATION_DEFECT", issue: string) => ({ findings: [{
      severity: "major" as const, faultDomain, confidence: "HIGH" as const, issue, evidence: "Fixture diff.",
      requiredAction: "Fixture action.", requiredEvidence: "Fixture evidence.", suggestedResolution: "Fixture resolution."
    }] });
    const APPROVED = "Meaning: no material issue found in this review. This is not proof that the work is correct, and not permission to merge.";
    const LOOP = "Meaning: repairable findings. A finding can ask for missing evidence rather than report a defect. TORTURE repairs and retries nothing.";
    const BLOCKED = "Meaning: no admissible review decision. ";
    const CAUSE = `${BLOCKED}The route reason names the cause. The code alone does not show that the work is wrong; any findings can still be useful.`;
    const ESCALATE = "Meaning: human decision required. Identify the decision and who owns it. TORTURE contacts nobody.";
    const refusedCleanup: NonNullable<ReviewDependencies["cleanup"]> = (options) => {
      const real = cleanupSubject(options);
      return { exitCode: 21, result: { ...real.result, cleanup: "refused", problem: "fixture-refusal" } } as typeof real;
    };
    const rows: { label: string; cycle: NonNullable<ReviewDependencies["cycle"]>; overrides?: Partial<ReviewRequest>; deps?: ReviewDependencies; status?: string; exit: number; route: string | null; lines: string[]; absent?: RegExp }[] = [
      { label: "approval", cycle: cycle(), exit: 0, route: "APPROVED", lines: ["Route: APPROVED (valid-judgment)", APPROVED] },
      { label: "contradicted claim", exit: 20, route: "LOOP",
        cycle: answering("LOOP", { ...verdicts("FAIL", "a.txt says otherwise."), ...finding("IMPLEMENTATION_DEFECT", "a.txt contradicts the claim.") }),
        lines: ["Route: LOOP (valid-judgment)", LOOP, "  1. [major, IMPLEMENTATION_DEFECT, HIGH] a.txt contradicts the claim.", "  - claim:0 [FAIL] I changed a.txt to candidate"], absent: /EVIDENCE_GAP|UNSUPPORTED/ },
      { label: "repairable evidence gap", exit: 20, route: "LOOP",
        cycle: answering("LOOP", { ...verdicts("UNSUPPORTED", "The packet does not show who changed it."), ...gap, ...finding("EVIDENCE_GAP", "The author record is not in the packet.") }),
        lines: ["Route: LOOP (valid-judgment)", LOOP, "  1. [major, EVIDENCE_GAP, HIGH] The author record is not in the packet.", "  - claim:0 [UNSUPPORTED] I changed a.txt to candidate"], absent: /IMPLEMENTATION_DEFECT|\[FAIL\]/ },
      { label: "critic's own BLOCKED, without findings", exit: 21, route: "BLOCKED",
        cycle: answering("BLOCKED", { ...verdicts("UNSUPPORTED", "No record exists."), ...gap, findings: [] }),
        lines: ["Route: BLOCKED (valid-judgment)", `${BLOCKED}The critic chose this itself, in a valid judgment. Read what it says is missing. The code alone does not show that the work is wrong.`, "Findings: none recorded", "  - claim:0 [UNSUPPORTED] I changed a.txt to candidate"], absent: /route reason names/ },
      { label: "refused judgment", exit: 21, route: "BLOCKED", cycle: cycle(), overrides: { input: { ...input, checks: [{ command: "exit 7" }] } },
        lines: ["Route: BLOCKED (invalid-judgment)", CAUSE, "Refused judgment (rules as the receipt records them):"], absent: /critic chose this itself/ },
      { label: "failed reviewer", exit: 21, route: "BLOCKED", cycle: cycle("APPROVED", "failed"),
        lines: ["Route: BLOCKED (reviewer-nonzero-exit)", CAUSE], absent: /critic chose this itself/ },
      { label: "human decision", exit: 22, route: "ESCALATE", cycle: cycle("ESCALATE"), lines: ["Route: ESCALATE (valid-judgment)", ESCALATE] },
      { label: "operational stop", status: "operational-failure", exit: 24, route: null, cycle: cycle(), overrides: { maxPacketBytes: 10 },
        lines: ["Route: none (no verified review route)"], absent: /Meaning:|APPROVED|LOOP|BLOCKED|ESCALATE/ },
      { label: "approval, then cleanup refused", status: "operational-failure", exit: 24, route: "APPROVED", cycle: cycle(), deps: { cleanup: refusedCleanup },
        lines: ["TORTURE review: operational-failure (exit 24)", "Route: APPROVED (valid-judgment)", APPROVED, "Cleanup: refused (fixture-refusal)"] },
      { label: "receipt not saved", status: "operational-failure", exit: 24, route: null,
        cycle: answering("APPROVED", {}, { artifactStore: { ...createFsArtifactStore(), writeReceipt: () => ({ ok: false, problem: "fixture-storage-refusal" }) } }),
        lines: ["Route: none (no verified review route)"], absent: /Meaning:|Route: APPROVED/ }
    ];
    for (const row of rows) {
      const outcome = await accepted(row.overrides ?? {}, { cycle: row.cycle, ...row.deps });
      const before = JSON.stringify(outcome.result);
      const human = renderHuman(outcome.result);
      const lines = human.split("\n");
      const tag = `${row.label}:\n${human}`;
      const status = row.status ?? "review-completed";
      assert.deepEqual([outcome.result.status, outcome.exitCode, outcome.result.route], [status, row.exit, row.route], tag);
      assert.equal(lines[0], `TORTURE review: ${status} (exit ${row.exit})`, tag);
      for (const line of row.lines) assert.ok(lines.includes(line), `missing ${JSON.stringify(line)} in ${tag}`);
      if (row.absent !== undefined) assert.doesNotMatch(human, row.absent, tag);
      // The meaning sits under the code; a failure stays on its own line.
      const at = lines.findIndex((line) => line.startsWith("Route: "));
      assert.equal(lines[at + 1]?.startsWith("Meaning: "), row.route !== null, tag);
      if (status !== "review-completed") assert.ok(lines.some((line) => line.startsWith(`Problem: ${String(outcome.result.problem)}`)), tag);
      assert.equal(JSON.stringify(outcome.result), before, `${row.label}: rendering changes no result`);
      assert.doesNotMatch(before, /Meaning:|no admissible review decision|repairable findings/, `${row.label}: the JSON result carries the code alone`);
      // A saved receipt still verifies, with the same code.
      if (row.route !== null) {
        const receipt = json(artifacts(outcome).receipt) as ReviewReceipt;
        assert.equal(verifyReceipt({ packet: json(artifacts(outcome).packet) as ReviewPacket, receipt }).verified, true, tag);
        assert.equal(receipt.route, row.route, tag);
      }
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
  await test("a run stop's next step follows the invocation state and the packet that can be confirmed", async () => {
    // Indeterminate: the adapter threw inside the call and the receipt was refused.
    const unknown = await accepted({}, { cycle: (options) => {
      cycles += 1; const stub = runtime("APPROVED", "throw");
      return runCycle({ ...options, artifactStore: { ...createFsArtifactStore(), writeReceipt: () => ({ ok: false, problem: "fixture-storage-refusal" }) }, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }) });
    } });
    assert.equal((unknown.result.invocation as any).state, "indeterminate"); assert.equal(unknown.result.failedStage, "run");
    assert.match(String(unknown.result.nextAction), /^It is not known whether the critic ran, .* Do not call a critic again without new authority/);
    assert.doesNotMatch(String(unknown.result.nextAction), /invoke review again/); removed(unknown);

    // A completed run whose receipt no longer verifies failed in the handoff, not the run.
    const unverified = await accepted({}, { cycle: (options) => {
      const actual = cycle()(options); const value = json(actual.receiptPath!); value.routeReason = "tampered";
      writeFileSync(actual.receiptPath!, JSON.stringify(value)); return actual;
    } });
    assert.equal(unverified.result.problem, "review-unverified"); assert.equal(unverified.result.failedStage, "handoff");
    assert.match(String(unverified.result.nextAction), /^The reviewer adapter returned a result, but no verified review resulted\./);
    assert.doesNotMatch(String(unverified.result.nextAction), /invoke review again/); removed(unverified);

    // Invoked is an adapter fact, not a process fact: a launch that failed is
    // `invoked` too. The next step must not claim that a critic ran, and must
    // not offer a retry either. Reference: src/run.ts ReviewerInvocationState.
    const unstarted = await accepted({}, { cycle: (options) => {
      cycles += 1;
      const stub: ReviewerRuntimePort = { ...runtime("APPROVED", "failed"), invoke: () => ({ status: "failed", failureReason: "spawn-failed", exitStatus: null, signal: null, errorCode: "ENOENT", stdout: "", stderr: "" }) };
      return runCycle({ ...options, artifactStore: { ...createFsArtifactStore(), writeReceipt: () => ({ ok: false, problem: "fixture-storage-refusal" }) }, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }) });
    } });
    assert.equal(unstarted.exitCode, 24); assert.equal(unstarted.result.route, null); assert.equal(unstarted.result.failedStage, "run");
    assert.equal((unstarted.result.invocation as any).state, "invoked");
    assert.equal(stages(unstarted).run.receipt.reviewerBoundary.runtime.execution.failureReason, "spawn-failed", "stages.run holds the status the next step points to");
    assert.doesNotMatch(String(unstarted.result.nextAction), /critic (was invoked|ran|was called)/i);
    assert.match(String(unstarted.result.nextAction), /does not show that a critic process started; check any reviewer execution status recorded in stages\.run\. Do not call a critic again without new authority/);
    assert.doesNotMatch(String(unstarted.result.nextAction), /invoke review again/); removed(unstarted);

    // A kept packet is named only when it still validates and is this attempt's.
    const mutate = (damage: (packetPath: string) => void): NonNullable<ReviewDependencies["cycle"]> => (options) => {
      const real = createGitSnapshotReader();
      const stub = runtime();
      const actual = runCycle({ ...options, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }), snapshotReader: { ...real, readEvidence: (request) => {
        const evidence = real.readEvidence(request); writeFileSync(path.join(request.repo, "stray.txt"), "dirty\n"); return evidence;
      } } });
      damage(actual.packetPath!); return actual;
    };
    const kept = await accepted({}, { cycle: mutate(() => {}) });
    assert.ok(String(kept.result.nextAction).includes(`is kept at ${stages(kept).run.packetPath} `), String(kept.result.nextAction)); removed(kept);
    for (const damage of [(file: string) => rmSync(file), (file: string) => writeFileSync(file, JSON.stringify({ ...json(file), mission: "tampered" }))]) {
      const damaged = await accepted({}, { cycle: mutate(damage) });
      assert.equal(damaged.result.problem, "evidence-time-source-mutation");
      assert.match(String(damaged.result.nextAction), /No kept packet could be confirmed/);
      assert.doesNotMatch(String(damaged.result.nextAction), /is kept at/); removed(damaged);
    }

    // The packet was assembled but could not be stored: nothing claims otherwise.
    const unstored = await accepted({}, { cycle: (options) => {
      const stub = runtime();
      return runCycle({ ...options, artifactStore: { ...createFsArtifactStore(), readPacket: () => ({ ok: false, problem: "file-unreadable", detail: "fixture" }) }, resolveRuntime: () => ({ ok: true, runtime: stub, probes: [stub.probe()] }) });
    } });
    assert.equal(unstored.result.problem, "packet-write-verification-failed");
    assert.match(String(unstored.result.nextAction), /No kept packet could be confirmed/); removed(unstored);
  });
  await test("a cleanup refusal after a run stop is the terminal problem, and the run stop stays on record", async () => {
    const outcome = await accepted({ maxPacketBytes: 10 }, { cleanup: () => ({ exitCode: 21, result: { command: "cleanup-subject", cleanup: "refused", exitCode: 21, problem: "fixture-guard" } }) });
    assert.equal(outcome.exitCode, 24); assert.equal(outcome.result.problem, "cleanup-refused"); assert.equal(outcome.result.failedStage, "cleanup");
    assert.equal(stages(outcome).run.problem, "packet-over-budget"); assert.equal(stages(outcome).handoff.result.review.blocker.problem, "packet-over-budget");
    assert.equal((outcome.result.invocation as any).state, "not-invoked"); assert.equal(outcome.result.route, null);
    assert.match(String(outcome.result.nextAction), /grants no retry or continuation authority/);
    assert.equal(cleanupSubject({ preparation: { ok: true, value: stages(outcome).preparation.result } }).exitCode, 0);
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
  await test("Finder metadata does not change the reviewed tree, evidence or guarded cleanup", async () => {
    const original = fingerprint();
    const finderHeader = Buffer.from([0, 0, 0, 1, 0x42, 0x75, 0x64, 0x31]);
    const outcome = await accepted({ candidate }, { prepare: (prepareRequest) => {
      const preparation = prepareSubject(prepareRequest);
      assert.equal(preparation.exitCode, 0);
      writeFileSync(path.join(String(preparation.result.temp), ".DS_Store"), finderHeader);
      writeFileSync(path.join(String(preparation.result.repo), ".DS_Store"), finderHeader);
      return preparation;
    } });
    assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
    assert.equal(outcome.result.route, "APPROVED");
    const packet = json(artifacts(outcome).packet) as ReviewPacket;
    assert.equal(scope(outcome).candidateTree, git(source, "rev-parse", `${candidate}^{tree}`));
    assert.equal(packet.candidateTree, scope(outcome).candidateTree);
    assert.deepEqual(packet.changedFiles, ["a.txt"]);
    assert.deepEqual(fingerprint(), original);
    removed(outcome);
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
    assert.equal(outcome.result.problem, "cleanup-refused"); assert.match(String(outcome.result.detail), /removed nothing/);
    // An unexpected cleanup failure is not a refusal: it may have removed part
    // of the subject. The verified route is kept either way.
    const failed = await accepted({}, { cleanup: (cleanupInput) => {
      cleanupSubject(cleanupInput);
      return { exitCode: 1, result: { command: "cleanup-subject", cleanup: "failed", exitCode: 1, problem: "internal-error", detail: "fixture removal failure", markerRetained: false } };
    } });
    assert.equal(failed.exitCode, 24); assert.equal(failed.result.status, "operational-failure"); assert.equal(failed.result.route, "APPROVED");
    assert.equal(failed.result.problem, "cleanup-failed"); assert.equal(failed.result.failedStage, "cleanup");
    assert.equal((failed.result.cleanup as any).cleanup, "failed"); assert.doesNotMatch(String(failed.result.detail), /refused/);
    assert.match(renderHuman(failed.result), /Problem: cleanup-failed/);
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
    // Different checks are different input, so they need their own token.
    const checked = { ...input, checks: [{ command: "test -f a.txt" }] };
    const stale = await run({ ...overrides, acceptScope: scope(first).token, input: checked });
    assert.equal(stale.exitCode, 23); assert.equal(stale.result.problem, "scope-token-mismatch"); assert.equal(cycles, before);
    const outcome = await run({ ...overrides, acceptScope: scope(stale).token, input: checked });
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
