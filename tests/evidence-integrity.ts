// Evidence integrity: how a critic's claims reach the review result and the
// report, built on the R1 case from the rc.13 naive journey
// (fixtures/evidence-integrity/r1-duration). A live critic found a real
// float defect, gave a false example for it ("1.1s" -> 1100.0000000000002;
// it is exactly 1100) and asked for a test that passes before any repair.
// The receipt verified, and the false value was repeated as fact.
//
// What each part establishes, under the tested conditions only:
//
// A. Fixture facts. The defect is real, the critic's example is false, the
//    critic's suggested test passes on the unrepaired candidate, and a
//    distinguishing test fails on the defect and on a no-op "repair" and
//    passes on a real repair. These run only fixture code, each in a child
//    process with a time limit.
// B. The kernel boundary. Deterministic validation admits a structurally
//    valid judgment whatever its examples say, and its receipt verifies,
//    including when the packet's own recorded check output contradicts the
//    finding and when a caller observation made after the review
//    contradicts it. Contradicting evidence is kept with its provenance and
//    the original finding is kept verbatim; neither changes the route or
//    the receipt. These cases pin the boundary so no document claims that
//    verification establishes a finding is true.
// C. Mechanical contradictions. Where a contradiction can be decided from
//    recorded facts (a failed declared check, an unsupported claim) the
//    kernel refuses an approval that contradicts it. A distinguishing test
//    declared as a check turns "the repair test passes before the repair"
//    into such a fact.
// D. Reporting. The result's authority statement and the human rendering
//    present findings as the critic's claims, not as verified facts.
// E. Statements. The critic prompt and the shipped skill state the evidence
//    integrity rules. This proves the text is present, not that a critic or
//    an agent follows it: that is a measurement no stub can make.
//
// Nothing here invokes a live critic. Every critic is a stub that returns a
// fixed judgment; the rest of the pipeline (preparation, declared checks,
// packet, validation, receipt, verification, handoff, cleanup) is real.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CriticJudgment, Finding, ReviewPacket, ReviewReceipt } from "../src/core/types.ts";
import { authorityBoundary } from "../src/handoff.ts";
import { runGit } from "../src/prepare-subject.ts";
import type { CriticRequest, ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";
import { review } from "../src/review.ts";
import { renderHuman } from "../src/review-cli.ts";
import type { ReviewDependencies, ReviewOutcome, ReviewRequest } from "../src/review-types.ts";
import { runCycle } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = path.join(root, "fixtures", "evidence-integrity", "r1-duration");
const work = mkdtempSync(path.join(tmpdir(), "torture-evidence-integrity-"));
const source = path.join(work, "source");
const outDir = path.join(work, "artifacts");
const inferredCriterionPrefix = "Inferred from the request:";
mkdirSync(source);
mkdirSync(outDir);

const json = (file: string): any => JSON.parse(readFileSync(file, "utf8"));
const git = (...args: string[]) => runGit(source, args, undefined, { scope: "source" }).toString().trim();
function commitVariant(variant: string, message: string): string {
  for (const name of ["duration.js", "duration.test.js", "package.json"]) {
    cpSync(path.join(fixture, variant, name), path.join(source, name));
  }
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", message);
  return git("rev-parse", "HEAD");
}

git("init", "-q");
const base = commitVariant("base", "base: integer durations");
const candidate = commitVariant("candidate", "candidate: hours and decimals (rc.13 journey)");
const noopRepair = commitVariant("noop-repair", "no-op repair: only the critic's suggested test");
git("checkout", "-q", candidate);
const repair = (() => {
  git("checkout", "-q", "-b", "repair");
  return commitVariant("repair", "repair: scale fractional digits as an integer");
})();
git("checkout", "-q", "--detach", noopRepair);

const rc13Input = json(path.join(fixture, "rc13-review-input.json"));
const rc13Judgment = json(path.join(fixture, "rc13-judgment.json")).judgment as Omit<CriticJudgment, "packetSha256">;
const rc13Finding = rc13Judgment.findings[0] as Finding;

// The critic's false value and the real failures, as the fixture README
// records them for Node 24.
const FALSE_VALUE = "1100.0000000000002";
const REAL_FAILURE = "2009.9999999999998";

// A read-only probe of the candidate's own function, declared as a check so
// its output becomes recorded packet evidence. It prints; it asserts nothing.
const PROBE = {
  command: "node --input-type=module -e \"import { parseDuration as p } from './duration.js'; for (const t of ['1.1s', '0.1m', '2.01s', '4.1m']) console.log(t, p(t))\"",
  timeoutMs: 10000
};
// A distinguishing check: it fails while the defect is present.
const DISTINGUISH = {
  command: "node --input-type=module -e \"import assert from 'node:assert/strict'; import { parseDuration as p } from './duration.js'; for (const [t, ms] of [['2.01s', 2010], ['16.1s', 16100], ['4.1m', 246000], ['1.1h', 3960000]]) assert.equal(p(t), ms, t)\"",
  timeoutMs: 10000
};
const TESTS = { command: "node --test", timeoutMs: 30000 };

let completed = 0;
async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  await body();
  completed += 1;
  console.log(`ok ${completed} - ${name}`);
}

// ---------------------------------------------------------------- helpers

/** Run fixture code in a child process with a time limit; never candidate code chosen by a critic. */
function runNode(cwd: string, script: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd, encoding: "utf8", timeout: 10000 });
  assert.equal(result.error, undefined, String(result.error));
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
function variantDir(variant: string, testFrom?: string): string {
  const dir = mkdtempSync(path.join(work, `${variant}-`));
  for (const name of ["duration.js", "package.json"]) cpSync(path.join(fixture, variant, name), path.join(dir, name));
  cpSync(path.join(fixture, testFrom ?? variant, "duration.test.js"), path.join(dir, "duration.test.js"));
  return dir;
}
function valueOf(variant: string, input: string): string {
  const out = runNode(variantDir(variant), `import { parseDuration } from './duration.js'; console.log(String(parseDuration(${JSON.stringify(input)})))`);
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim();
}
function nodeTest(dir: string): number | null {
  const result = spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", timeout: 30000 });
  assert.equal(result.error, undefined, String(result.error));
  return result.status;
}

type JudgmentMaker = (packet: ReviewPacket) => Omit<CriticJudgment, "packetSha256">;
function stub(make: JudgmentMaker): ReviewerRuntimePort {
  return {
    name: "stub",
    probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] }),
    isolationEvidence: () => ({ contractVersion: "stub-isolation-v1", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
    buildInvocation: (req) => ({ command: "stub", args: [req.promptText], cwd: req.scratchDir, promptArgIndex: 0, effectiveSchema: req.schemaContent }),
    invoke: () => ({ status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" }),
    extractJudgment: (_result, req: CriticRequest) => {
      const packet = json(req.packetPath) as ReviewPacket;
      return { judgment: { ...make(packet), packetSha256: packet.packetSha256 } as CriticJudgment, outputBounded: "", usage: null };
    }
  };
}
async function reviewWith(make: JudgmentMaker, overrides: Partial<ReviewRequest>): Promise<{ outcome: ReviewOutcome; packet: ReviewPacket; receipt: ReviewReceipt }> {
  const runtime = stub(make);
  const deps: ReviewDependencies = {
    doctor: () => ({ exitCode: 0, result: { ready: true } }),
    cycle: (options) => runCycle({ ...options, resolveRuntime: () => ({ ok: true, runtime, probes: [runtime.probe()] }) }),
    acceptScope: () => true
  };
  const outcome = await review({ source, base, candidate, reviewer: "stub", outDir, input: rc13Input, ...overrides }, deps);
  const artifacts = outcome.result.artifacts as Record<string, string>;
  assert.ok(artifacts.packet !== undefined && artifacts.receipt !== undefined, JSON.stringify(outcome.result, null, 2).slice(0, 4000));
  assert.equal((outcome.result.cleanup as Record<string, unknown>).cleanup, "removed");
  return { outcome, packet: json(artifacts.packet), receipt: json(artifacts.receipt) };
}
/** Every obligation PASS except the ones named, which get the verdict and evidence given. */
function verdicts(packet: ReviewPacket, overrides: Record<string, { result: "FAIL" | "UNSUPPORTED"; evidence: string }> = {}): CriticJudgment["obligationVerdicts"] {
  return [
    ...packet.acceptanceCriteria.map((_entry, index) => ({ obligation: "criterion" as const, index, result: "PASS" as const, evidence: "Diff and recorded check output." })),
    ...packet.workerClaims.map((_entry, index) => ({ obligation: "claim" as const, index, result: "PASS" as const, evidence: "Diff and recorded check output." }))
  ].map((entry) => ({ ...entry, ...(overrides[`${entry.obligation}:${entry.index}`] ?? {}) }));
}
function rc13(packet: ReviewPacket): Omit<CriticJudgment, "packetSha256"> {
  assert.equal(packet.acceptanceCriteria.length, 4);
  assert.equal(packet.workerClaims.length, 3);
  return structuredClone(rc13Judgment);
}
/** Everything the critic could observe in the packet: diff, recorded check output and supporting files. */
function observedText(packet: ReviewPacket): string {
  return [packet.diff, ...packet.checkEvidence.flatMap((entry) => [entry.stdout, entry.stderr]), ...packet.supportingContents.map((entry) => entry.content)].join("\n");
}
function assertVerifiedRoute(outcome: ReviewOutcome, packet: ReviewPacket, receipt: ReviewReceipt, route: string, routeReason: string): void {
  assert.equal(outcome.result.status, "review-completed", String(outcome.result.problem));
  assert.equal(outcome.result.route, route);
  assert.equal(outcome.result.routeReason, routeReason);
  assert.equal((outcome.result.verification as Record<string, unknown>).state, "verified");
  assert.equal(verifyReceipt({ packet, receipt }).verified, true);
  assert.equal(receipt.evidenceIdentity.packetSha256, packet.packetSha256);
}
/** The reporting path presents findings as the critic's claims and never as verified facts. */
function assertFindingsReportedAsClaims(outcome: ReviewOutcome): void {
  const text = renderHuman(outcome.result);
  assert.match(text, /Findings \(the critic's claims; verification shows the receipt records them consistently, not that they are true\):/);
  assert.doesNotMatch(text, /verified finding|findings? (is|are|was|were) verified|reproduced/i);
  const statement = String((outcome.result.authority as Record<string, unknown>).statement);
  assert.match(statement, /A verified receipt records what the critic claimed; it does not show that a finding, its examples or its suggested tests are correct\./);
  assert.match(renderHuman(outcome.result), new RegExp(`Authority: .*${statement.slice(-60).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
}

try {
  // ------------------------------------------------------------ A. fixture

  await test("A1 fixture: the critic's example is false on the reviewed candidate (1.1s and 0.1m are exact)", () => {
    assert.equal(valueOf("candidate", "1.1s"), "1100");
    assert.equal(valueOf("candidate", "0.1m"), "6000");
    assert.notEqual(valueOf("candidate", "1.1s"), FALSE_VALUE);
  });
  await test("A2 fixture: the defect class is real (2.01s, 16.1s, 4.1m, 1.1h are not integers)", () => {
    assert.equal(valueOf("candidate", "2.01s"), REAL_FAILURE);
    assert.equal(valueOf("candidate", "16.1s"), "16100.000000000002");
    assert.equal(valueOf("candidate", "4.1m"), "245999.99999999997");
    assert.equal(valueOf("candidate", "1.1h"), "3960000.0000000005");
    assert.equal(valueOf("repair", "2.01s"), "2010");
    assert.equal(valueOf("repair", "1.5ms"), "1.5", "the repair keeps the declared fractional-ms behaviour");
  });
  await test("A3 fixture (case 7): the critic's suggested test passes before any repair, so it cannot show one", () => {
    assert.match(String(rc13Finding.requiredEvidence), /parseDuration\("1\.1s"\) === 1100/);
    assert.equal(nodeTest(variantDir("candidate", "noop-repair")), 0, "the suggested test passes on the unrepaired candidate");
    assert.equal(nodeTest(variantDir("noop-repair")), 0, "and on the no-op repair");
  });
  await test("A4 fixture: a distinguishing test fails on the defect and on the no-op repair and passes on the real repair", () => {
    assert.notEqual(nodeTest(variantDir("candidate", "repair")), 0, "fails on the unrepaired candidate");
    assert.notEqual(nodeTest(variantDir("noop-repair", "repair")), 0, "fails on the no-op repair");
    assert.equal(nodeTest(variantDir("repair")), 0, "passes on the real repair");
    assert.equal(nodeTest(variantDir("repair", "candidate")), 0, "the real repair keeps the candidate's own tests passing");
  });

  // ------------------------------------------------- B. the kernel boundary

  // Case 2: true defect, incorrect example. The recorded rc.13 judgment,
  // verbatim. The kernel admits it and the receipt verifies: verification is
  // structural. The false value appears nowhere in the packet, so it cannot
  // be observed evidence: it is the critic's own derivation.
  const r1 = await reviewWith(rc13, { input: { ...rc13Input, checks: [TESTS] } });
  await test("B case 2: true defect with an incorrect example is admitted and verifies; the example is not packet evidence", () => {
    assertVerifiedRoute(r1.outcome, r1.packet, r1.receipt, "LOOP", "valid-judgment");
    assert.deepEqual(r1.receipt.judgment?.findings, rc13Judgment.findings, "the critic's finding is kept verbatim");
    assert.ok(String(rc13Finding.issue).includes(FALSE_VALUE));
    assert.ok(!observedText(r1.packet).includes(FALSE_VALUE), "the false value is not in any observed packet evidence");
    assert.ok(!observedText(r1.packet).includes(REAL_FAILURE), "and no real failing value was recorded either");
    assertFindingsReportedAsClaims(r1.outcome);
  });

  // Case 4: the contradicting evidence is already in the packet, as the
  // recorded output of a declared read-only probe. The kernel still admits
  // the judgment: telling that "1.1s 1100" contradicts "1100.0000000000002"
  // is a semantic reading of free text, which deterministic validation does
  // not do. The contradiction is visible with provenance (command, exit
  // status, candidate commit, packet hash) for the caller to report.
  const inPacket = await reviewWith(rc13, { input: { ...rc13Input, checks: [TESTS, PROBE] } });
  await test("B case 4: contradicting evidence already in the packet is recorded with provenance; the finding and route are unchanged", () => {
    assertVerifiedRoute(inPacket.outcome, inPacket.packet, inPacket.receipt, "LOOP", "valid-judgment");
    const probe = inPacket.packet.checkEvidence.find((entry) => entry.command === PROBE.command);
    assert.ok(probe !== undefined);
    assert.equal(probe.exitStatus, 0);
    assert.equal(probe.timedOut, false);
    assert.equal(probe.commit, inPacket.packet.candidate);
    assert.match(probe.stdout, /^1\.1s 1100$/m, "the packet records 1.1s as exactly 1100");
    assert.match(probe.stdout, new RegExp(`^2\\.01s ${REAL_FAILURE.replace(".", "\\.")}$`, "m"), "and records a real failure");
    assert.ok(!observedText(inPacket.packet).includes(FALSE_VALUE));
    assert.deepEqual(inPacket.receipt.judgment?.findings, rc13Judgment.findings, "the critic's finding is preserved, not rewritten");
    assert.deepEqual(inPacket.outcome.result.checks, inPacket.packet.checkEvidence, "the result carries the recorded probe beside the finding");
    assertFindingsReportedAsClaims(inPacket.outcome);
  });

  // Case 1: true defect with correct supporting evidence. Same packet
  // evidence; the finding cites a value the packet records.
  const corroborated = await reviewWith((packet) => ({
    ...rc13(packet),
    findings: [{
      ...rc13Finding,
      issue: "Decimal handling multiplies Number(match[1]) by the unit factor, so some decimals give non-integer milliseconds: the recorded probe output shows 2.01s -> 2009.9999999999998 and 4.1m -> 245999.99999999997. 1.1s and 0.1m happen to be exact (recorded: 1100, 6000).",
      evidence: "checkEvidence[1] (the declared probe) stdout lines '2.01s 2009.9999999999998' and '4.1m 245999.99999999997'; duration.js `return Number(match[1]) * UNITS[match[2]];`.",
      requiredEvidence: "A test asserting parseDuration(\"2.01s\") === 2010 and parseDuration(\"4.1m\") === 246000; the probe output shows both fail on this candidate."
    }],
    obligationVerdicts: verdicts(packet, { "criterion:1": { result: "FAIL", evidence: "Recorded probe output: 2.01s -> 2009.9999999999998." } })
  }), { input: { ...rc13Input, checks: [TESTS, PROBE] } });
  await test("B case 1: true defect with correct evidence: every value it cites is recorded in the packet", () => {
    assertVerifiedRoute(corroborated.outcome, corroborated.packet, corroborated.receipt, "LOOP", "valid-judgment");
    const finding = corroborated.receipt.judgment!.findings[0]!;
    for (const value of ["2009.9999999999998", "245999.99999999997"]) {
      assert.ok(finding.evidence.includes(value));
      assert.ok(observedText(corroborated.packet).includes(value), `${value} is observed packet evidence`);
    }
    assertFindingsReportedAsClaims(corroborated.outcome);
  });

  // Case 3: a false finding. The critic says "1.s" is now accepted. The
  // candidate's own recorded test run (exit 0, it asserts 1.s throws) and a
  // bounded caller reproduction after the review both contradict it. The
  // kernel admits the judgment; the receipt is not altered by the dispute.
  const falseFinding = await reviewWith((packet) => ({
    ...rc13(packet),
    findings: [{
      severity: "major", faultDomain: "IMPLEMENTATION_DEFECT", confidence: "MEDIUM",
      issue: "The new pattern accepts a trailing dot, so \"1.s\" parses as 1000 instead of throwing.",
      evidence: "duration.js regex `^(\\d+(?:\\.\\d+)?)(ms|s|m|h)$`.",
      requiredAction: "Reject a trailing dot.", requiredEvidence: "A test asserting parseDuration(\"1.s\") throws.",
      suggestedResolution: "Require digits after the dot."
    }],
    obligationVerdicts: verdicts(packet, { "claim:1": { result: "FAIL", evidence: "1.s is accepted." } })
  }), { input: { ...rc13Input, checks: [TESTS] } });
  await test("B case 3: a false finding contradicted by executable evidence is admitted; the dispute lives outside the receipt", () => {
    assertVerifiedRoute(falseFinding.outcome, falseFinding.packet, falseFinding.receipt, "LOOP", "valid-judgment");
    assert.match(falseFinding.packet.diff, /assert\.throws\(\(\) => parseDuration\("1\.s"\)\)/, "the packet's diff holds a test that asserts the opposite");
    assert.equal(falseFinding.packet.checkEvidence[0]!.exitStatus, 0, "and the recorded run of that test passed");
    const reproduction = runNode(variantDir("candidate"), "import { parseDuration } from './duration.js'; try { parseDuration('1.s'); console.log('accepted'); } catch { console.log('throws'); }");
    assert.equal(reproduction.stdout.trim(), "throws");
    const receiptBefore = readFileSync((falseFinding.outcome.result.artifacts as Record<string, string>).receipt, "utf8");
    assert.equal(verifyReceipt({ packet: falseFinding.packet, receipt: JSON.parse(receiptBefore) }).verified, true, "the receipt still verifies: verification never said the finding was true");
    assertFindingsReportedAsClaims(falseFinding.outcome);
  });

  // Case 8: the contradiction is discovered after a structurally verified
  // receipt. A bounded caller reproduction on the reviewed candidate tree
  // (extracted from the reviewed commit, read-only, time-limited) shows the
  // example false and the defect real. Nothing about it is in the packet,
  // so it is new evidence, not evidence the critic ignored.
  await test("B case 8: a contradiction found after a verified receipt leaves route and receipt unchanged and is new evidence", () => {
    const receiptPath = (r1.outcome.result.artifacts as Record<string, string>).receipt;
    const before = readFileSync(receiptPath, "utf8");
    const tree = r1.packet.candidateTree;
    const scratch = mkdtempSync(path.join(work, "reproduction-"));
    const archive = spawnSync("git", ["-C", source, "archive", "--format=tar", tree], { maxBuffer: 1 << 20 });
    assert.equal(archive.status, 0);
    const untar = spawnSync("tar", ["-x", "-C", scratch], { input: archive.stdout });
    assert.equal(untar.status, 0);
    const out = runNode(scratch, "import { parseDuration as p } from './duration.js'; for (const t of ['1.1s', '2.01s']) console.log(t, p(t))");
    assert.equal(out.status, 0);
    assert.deepEqual(out.stdout.trim().split("\n"), ["1.1s 1100", `2.01s ${REAL_FAILURE}`]);
    assert.ok(!observedText(r1.packet).includes("1.1s 1100"), "the contradicting observation was not available to the critic");
    assert.equal(readFileSync(receiptPath, "utf8"), before, "the receipt is unchanged");
    assert.equal(verifyReceipt({ packet: r1.packet, receipt: JSON.parse(before) }).verified, true);
    assert.equal(r1.outcome.result.route, "LOOP", "the canonical route stays the kernel's");
  });

  // Case 6: an inferred criterion under a verbatim mission. The kernel
  // cannot tell an inferred criterion from a requested one: both inputs are
  // admitted. The skill's label travels verbatim into the hash-bound packet,
  // where the critic and the report can see it.
  const inferredText = rc13Input.acceptanceCriteria[2] as string;
  const labelledText = `${inferredCriterionPrefix} ${inferredText}`;
  const labelled = await reviewWith(rc13, {
    input: { ...rc13Input, checks: [TESTS], acceptanceCriteria: rc13Input.acceptanceCriteria.map((entry: string, index: number) => index === 2 ? labelledText : entry) }
  });
  await test("B case 6: an inferred criterion is indistinguishable to the kernel unless labelled; the label reaches the bound packet", () => {
    assert.ok(!String(rc13Input.callerRequest).includes("parsed before"), "criterion 2 is not in the human's request");
    assert.equal(rc13Input.intentSource, "verbatim-request");
    assert.equal(r1.packet.acceptanceCriteria[2], inferredText, "unlabelled, it reads as a requirement under a verbatim mission");
    assertVerifiedRoute(labelled.outcome, labelled.packet, labelled.receipt, "LOOP", "valid-judgment");
    assert.equal(labelled.packet.acceptanceCriteria[2], labelledText);
    assert.equal(labelled.packet.intentSource, "verbatim-request");
    assert.notEqual(labelled.packet.packetSha256, r1.packet.packetSha256, "the label is part of the bound evidence");
  });

  // ---------------------------------------------- C. mechanical contradictions

  // Case 5: an unsupported claim. The critic approves while recording the
  // claim as unsupported. That contradiction is mechanical, so the kernel
  // refuses the approval and the review routes BLOCKED.
  const unsupported = await reviewWith((packet) => ({
    ...rc13(packet), status: "APPROVED", findings: [],
    evidenceChecked: [{ label: "node --test", result: "PASS", notes: "exit 0" }],
    unsupportedOrAmbiguousClaims: [{ claim: "all three tests pass locally with npm test", status: "UNSUPPORTED", requiredResolution: "The packet records node --test, not the worker's local npm test run." }],
    obligationVerdicts: verdicts(packet, { "claim:2": { result: "UNSUPPORTED", evidence: "No record of the worker's local run." } }),
    criticRouting: { returnTo: "Landing", reason: "Looks fine." }
  }), { input: { ...rc13Input, checks: [TESTS] } });
  await test("C case 5: an unsupported claim cannot become an approval", () => {
    assertVerifiedRoute(unsupported.outcome, unsupported.packet, unsupported.receipt, "BLOCKED", "invalid-judgment");
    const rules = unsupported.receipt.validation.violations.map((entry) => entry.rule);
    assert.ok(rules.includes("judgment.contradiction.approvedWithUnsupportedClaim"));
    assert.ok(rules.includes("judgment.contradiction.approvedWithUnmetObligation"));
  });

  // Case 7 at the kernel: a review of the no-op repair. With only the
  // critic's suggested test, a lax approval is structurally valid and is
  // admitted: the kernel cannot know the test fails to distinguish. With a
  // distinguishing check declared, the same approval is refused, because a
  // failed declared check is a recorded fact. On the real repair the same
  // check passes and the approval is admitted.
  const repairInput = (checks: unknown[]) => ({
    mission: "Repair the decimal precision defect in parseDuration: decimal inputs return the exact matching number of milliseconds.",
    acceptanceCriteria: ["Decimal inputs such as 2.01s, 4.1m and 1.1h return exact integer milliseconds", "Inputs that parsed before return the same results"],
    intentSource: "harness",
    workerClaims: ["Fixed decimal precision; added the suggested 1.1s and 0.1m test, which passes"],
    checks, supportingFiles: [{ path: "duration.js" }, { path: "duration.test.js" }], knownRisks: [], omittedEvidence: []
  });
  const laxApproval: JudgmentMaker = (packet) => ({
    packageType: "torture-judgment", version: "1.0", status: "APPROVED", findings: [],
    evidenceChecked: [], unsupportedOrAmbiguousClaims: [],
    obligationVerdicts: verdicts(packet), criticRouting: { returnTo: "Landing", reason: "The suggested test passes." }
  });
  const noopLax = await reviewWith(laxApproval, { base: candidate, candidate: noopRepair, input: repairInput([TESTS]) });
  const noopDistinguished = await reviewWith(laxApproval, { base: candidate, candidate: noopRepair, input: repairInput([TESTS, DISTINGUISH]) });
  const realDistinguished = await reviewWith(laxApproval, { base: candidate, candidate: repair, input: repairInput([TESTS, DISTINGUISH]) });
  await test("C case 7: a repair test that passes before the repair is not caught; a distinguishing check makes it a recorded failure", () => {
    assertVerifiedRoute(noopLax.outcome, noopLax.packet, noopLax.receipt, "APPROVED", "valid-judgment");
    assert.equal(noopLax.packet.checkEvidence[0]!.exitStatus, 0, "the suggested test passes on the no-op repair");
    assertVerifiedRoute(noopDistinguished.outcome, noopDistinguished.packet, noopDistinguished.receipt, "BLOCKED", "invalid-judgment");
    const failed = noopDistinguished.packet.checkEvidence.find((entry) => entry.command === DISTINGUISH.command)!;
    assert.notEqual(failed.exitStatus, 0);
    assert.match(failed.stderr, /2\.01s/);
    assert.ok(noopDistinguished.receipt.validation.violations.some((entry) => entry.rule === "judgment.contradiction.approvedWithFailedPacketEvidence"));
    assertVerifiedRoute(realDistinguished.outcome, realDistinguished.packet, realDistinguished.receipt, "APPROVED", "valid-judgment");
    assert.ok(realDistinguished.packet.checkEvidence.every((entry) => entry.exitStatus === 0 && !entry.timedOut));
  });

  // ---------------------------------------------------------- D. reporting

  await test("D: the authority statement says a verified receipt does not show findings, examples or suggested tests are correct", () => {
    const statement = authorityBoundary().statement;
    assert.match(statement, /it is not semantic correctness\./, "the existing lifecycle sentence stays");
    assert.match(statement, /does not show that a finding, its examples or its suggested tests are correct/);
    const handoff = (r1.outcome.result.stages as Record<string, any>).handoff.result;
    assert.equal(handoff.authority.statement, statement, "the handoff record carries the same statement");
  });
  await test("D: the human rendering labels findings as the critic's claims and does not relabel an empty list", () => {
    const empty = renderHuman({ ...r1.outcome.result, findings: [] });
    assert.match(empty, /Findings: none recorded/);
    assert.doesNotMatch(empty, /Findings \(the critic's claims/);
    const unverified = renderHuman({ ...r1.outcome.result, status: "operational-failure", route: null, findings: null });
    assert.doesNotMatch(unverified, /Findings \(the critic's claims/);
  });

  // --------------------------------------------------------- E. statements

  // Each rule maps to a sentence that must be present. Presence only.
  const files = {
    prompt: readFileSync(path.join(root, "prompts", "critic.md"), "utf8"),
    skill: readFileSync(path.join(root, "skills", "torture", "SKILL.md"), "utf8"),
    results: readFileSync(path.join(root, "skills", "torture", "references", "results-and-follow-up.md"), "utf8"),
    intent: readFileSync(path.join(root, "skills", "torture", "references", "intent-preparation.md"), "utf8")
  };
  const flat = Object.fromEntries(Object.entries(files).map(([key, value]) => [key, value.replace(/\s+/g, " ")])) as Record<keyof typeof files, string>;
  const quotedPrefix = `\`${inferredCriterionPrefix}\``;
  const statements: [keyof typeof files, string, string][] = [
    ["prompt", "a critic assertion is not an observation", "Only the packet's recorded evidence is observed"],
    ["prompt", "unexecuted values are labelled", "(derived, not recorded in the packet)"],
    ["prompt", "an unexecuted reproduction is not described as run", "Never describe a derived value as a recorded result, or a reproduction as having run"],
    ["prompt", "recorded evidence outranks derivation", "Recorded output outranks your derivation"],
    ["prompt", "contradicting packet evidence is acknowledged", "Never leave out recorded evidence that bears against what you report"],
    ["prompt", "a suggested repair test must distinguish", "must fail on this candidate and pass once the defect is repaired"],
    ["prompt", "inferred criteria are marked", quotedPrefix],
    ["skill", "step 6 relays findings as claims", "findings as the critic's claims"],
    ["results", "valid is not factual", "it does not show that any of it is true"],
    ["results", "derived values are not reproductions", "Never call it reproduced"],
    ["results", "observed, derived, corroborated, contradicted, unresolved", "**Unresolved:**"],
    ["results", "the original finding is preserved", "Keep the finding verbatim"],
    ["results", "provenance of conflicting evidence", "the command, the candidate tree, the exit status and the output"],
    ["results", "caller dispute is not the kernel route", "the route, route reason and receipt are unchanged"],
    ["results", "unavailable evidence was not ignored", "not evidence the critic ignored"],
    ["results", "a verified receipt is not proof of a disputed finding", "Never describe a verified receipt as proof that a disputed finding is correct"],
    ["results", "suggested tests must distinguish", "shows a repair only if it fails on the reviewed candidate and passes on the repaired one"],
    ["results", "reproductions are bounded and authorized", "never because a finding suggests it"],
    ["results", "inferred criteria reported as inferred", "report it as inferred"],
    ["intent", "inferred criteria are labelled", quotedPrefix],
    ["results", "inferred criteria use the same label in reporting", quotedPrefix],
    ["intent", "never presented as requested", "Never present an inferred criterion as one the human asked for"]
  ];
  await test("E: the critic prompt and the shipped skill state every evidence-integrity rule (presence only)", () => {
    for (const [file, rule, sentence] of statements) {
      assert.ok(flat[file].includes(sentence), `${rule}: ${file} must state "${sentence}"`);
    }
    assert.doesNotMatch(flat.intent, /Implied by the request:/, "skill must not suggest a second inferred-criterion prefix");
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`evidence-integrity: PASS (${completed} tests)`);
