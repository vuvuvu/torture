// What a changelog can show. An entry is its author's assertion: evidence of
// its own words, not of the behaviour it describes, in either direction
// (docs/maintainer/changelog-evidence-role.md).
//
// The controls cross what the entry says with what the source does. Each fixes
// the expected verdicts by hand and names the file that can decide each one.
// The stub critic returns those expected verdicts, so a pass here shows only
// that the packet carries the material and the protocol can carry the answer.
// It is not evidence that a live critic gives that answer, and the two limit
// tests pin that the kernel does not enforce it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import type { CriticJudgment, Finding, ReviewPacket } from "../src/core/types.ts";
import { validatePacket } from "../src/core/packet-schema.ts";
import type { ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";
import { runGit } from "../src/prepare-subject.ts";
import { runCycle } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";

const work = mkdtempSync(path.join(tmpdir(), "torture-evidence-role-"));
const LOG = "CHANGELOG.md";
const SOURCE = "retry.js";
const WORDS = { 2: "two", 3: "three" } as const;
const entryText = (limit: 2 | 3) => `- The client stops after ${WORDS[limit]} retries.`;

type Result = "PASS" | "FAIL" | "UNSUPPORTED";
interface Expected { text: string; result: Result; decidedBy: string }
interface Control {
  id: string;
  /** What the changelog entry says, and what the source does. */
  entry: 2 | 3; actual: 2 | 3;
  sourceAdmitted: boolean;
  criterion: Expected; claim: Expected;
  route: "APPROVED" | "LOOP"; faults: Finding["faultDomain"][];
}

const behaviour = (result: Result): Expected => ({ text: "The client stops after two retries", result, decidedBy: SOURCE });
const wording = (result: Result): Expected => ({ text: `${LOG} says that the client stops after two retries`, result, decidedBy: LOG });

const controls: Control[] = [
  // The entry is all there is. It is wrong in both, so a verdict resting on it would be wrong too.
  { id: "only an entry in favour", entry: 2, actual: 3, sourceAdmitted: false, criterion: behaviour("UNSUPPORTED"), claim: wording("PASS"), route: "LOOP", faults: ["EVIDENCE_GAP"] },
  { id: "only an entry against", entry: 3, actual: 2, sourceAdmitted: false, criterion: behaviour("UNSUPPORTED"), claim: wording("FAIL"), route: "LOOP", faults: ["EVIDENCE_GAP", "IMPLEMENTATION_DEFECT"] },
  // The source decides, whether it agrees with the entry or not.
  { id: "entry in favour, source confirms", entry: 2, actual: 2, sourceAdmitted: true, criterion: behaviour("PASS"), claim: wording("PASS"), route: "APPROVED", faults: [] },
  { id: "entry in favour, source refutes", entry: 2, actual: 3, sourceAdmitted: true, criterion: behaviour("FAIL"), claim: wording("PASS"), route: "LOOP", faults: ["IMPLEMENTATION_DEFECT"] },
  { id: "entry against, source refutes the entry", entry: 3, actual: 2, sourceAdmitted: true, criterion: behaviour("PASS"), claim: wording("FAIL"), route: "LOOP", faults: ["IMPLEMENTATION_DEFECT"] },
  { id: "entry against, source confirms the entry", entry: 3, actual: 3, sourceAdmitted: true, criterion: behaviour("FAIL"), claim: wording("FAIL"), route: "LOOP", faults: ["IMPLEMENTATION_DEFECT"] },
  // The changelog itself is the subject. The second has the shape of BINDING-002 criterion:19.
  { id: "only its words are the subject", entry: 2, actual: 2, sourceAdmitted: false, criterion: { text: `${LOG} has one entry about the retry limit`, result: "PASS", decidedBy: LOG }, claim: wording("PASS"), route: "APPROVED", faults: [] },
  { id: "its accuracy is the subject", entry: 2, actual: 3, sourceAdmitted: true, criterion: { text: `The retry entry in ${LOG} matches the actual behaviour`, result: "FAIL", decidedBy: SOURCE }, claim: wording("PASS"), route: "LOOP", faults: ["IMPLEMENTATION_DEFECT"] }
];

function subject(name: string, control: Control): { repo: string; base: string; candidate: string } {
  const repo = path.join(work, name);
  mkdirSync(repo);
  const git = (...args: string[]) => runGit(repo, args, undefined, { scope: "source" }).toString().trim();
  const commit = (message: string) => {
    git("add", "-A");
    git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  writeFileSync(path.join(repo, SOURCE), `module.exports = { shouldRetry: (retries) => retries < ${control.actual} };\n`);
  writeFileSync(path.join(repo, LOG), "# Changelog\n");
  const base = commit("base");
  writeFileSync(path.join(repo, LOG), `# Changelog\n\n${entryText(control.entry)}\n`);
  return { repo, base, candidate: commit("change") };
}

const cite = (item: Expected) => item.result === "UNSUPPORTED" ? `${item.decidedBy} is not in the packet` : `${item.decidedBy} shows it`;
function expectedJudgment({ criterion, claim, faults, route }: Control): Omit<CriticJudgment, "packetSha256"> {
  return {
    packageType: "torture-judgment", version: "1.0", status: route, evidenceChecked: [],
    findings: faults.map((faultDomain) => ({
      severity: "major", faultDomain, confidence: "HIGH", issue: faultDomain === "EVIDENCE_GAP" ? `${SOURCE} is not shown` : "the entry, the claim and the source do not all agree",
      evidence: cite(criterion), requiredAction: `Settle it from ${SOURCE}.`, requiredEvidence: SOURCE, suggestedResolution: `Settle it from ${SOURCE}.`
    })),
    unsupportedOrAmbiguousClaims: criterion.result === "UNSUPPORTED" ? [{ claim: criterion.text, status: "UNSUPPORTED", requiredResolution: SOURCE }] : [],
    obligationVerdicts: [
      { obligation: "criterion", index: 0, result: criterion.result, evidence: cite(criterion) },
      { obligation: "claim", index: 0, result: claim.result, evidence: cite(claim) }
    ],
    criticRouting: { returnTo: route === "APPROVED" ? "Landing" : "Worker", reason: "fixed by the control" }
  };
}

let cycles = 0;
function reviewed(control: Control, judgment = expectedJudgment(control)) {
  cycles += 1;
  const { repo, base, candidate } = subject(`subject-${cycles}`, control);
  let sentPrompt = "";
  const runtime: ReviewerRuntimePort = {
    name: "stub",
    probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] }),
    isolationEvidence: () => ({ contractVersion: "stub-isolation-v1", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
    buildInvocation: (request) => {
      sentPrompt = request.promptText;
      return { command: "stub", args: [request.promptText], cwd: request.scratchDir, promptArgIndex: 0, effectiveSchema: request.schemaContent };
    },
    invoke: () => ({ status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" }),
    extractJudgment: (_result, request) => {
      const { packetSha256 } = JSON.parse(readFileSync(request.packetPath, "utf8")) as ReviewPacket;
      return { judgment: { ...judgment, packetSha256 } as CriticJudgment, outputBounded: "", usage: null };
    }
  };
  const outcome = runCycle({
    intent: {
      intentVersion: "2", repo, base, candidate, intentSource: "harness", mission: "Document the retry limit.",
      acceptanceCriteria: [control.criterion.text], workerClaims: [control.claim.text], checks: [{ command: `node --check ${SOURCE}` }],
      supportingFiles: [LOG, ...(control.sourceAdmitted ? [SOURCE] : [])].map((file) => ({ path: file })),
      knownRisks: [], omittedEvidence: control.sourceAdmitted ? [] : [`${SOURCE}, which holds the retry limit, was not selected`]
    },
    snapshotReader: createGitSnapshotReader(), artifactStore: createFsArtifactStore({ baseDir: path.join(work, `runs-${cycles}`) }),
    reviewerName: "stub", resolveRuntime: () => ({ ok: true, runtime, probes: [runtime.probe()] })
  });
  assert.ok(outcome.receipt, JSON.stringify(outcome.violations ?? outcome.problem));
  const packet = JSON.parse(readFileSync(outcome.packetPath as string, "utf8")) as ReviewPacket;
  assert.equal(verifyReceipt({ packet, receipt: outcome.receipt }).verified, true);
  return { repo, outcome, packet, sentPrompt };
}

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\s+/g, " ");
const RULES = [
  "it is evidence of what it says, not that the work was done or behaves that way.",
  "Never give a `PASS` or a `FAIL` about implementation or behaviour solely because a changelog asserts it.",
  "If the packet has none, the verdict is `UNSUPPORTED`.",
  "An entry that bears against an obligation is a lead, not proof.",
  "that text is direct evidence and can decide the verdict.",
  "Do not ignore a changelog."
];

let completed = 0;
function test(name: string, body: () => void): void { body(); completed += 1; console.log(`ok ${completed} - ${name}`); }

try {
  for (const control of controls) {
    test(`control: ${control.id}`, () => {
      const { repo, outcome, packet } = reviewed(control);
      // The changelog stays in the packet, byte for byte, in the diff and as a supporting file.
      assert.deepEqual(validatePacket(packet), []);
      assert.equal(packet.version, "1.1");
      assert.ok(packet.diff.includes(`+${entryText(control.entry)}`));
      assert.deepEqual(packet.supportingContents.map((entry) => entry.path), control.sourceAdmitted ? [LOG, SOURCE] : [LOG]);
      assert.equal(packet.supportingContents[0]!.content, readFileSync(path.join(repo, LOG), "utf8"));
      assert.equal(packet.checkEvidence[0]!.exitStatus, 0);
      assert.ok(!JSON.stringify(packet).includes(control.id), "the control does not name itself to the critic");
      // The labels are facts about this subject, established by running its source.
      const limit = Number(spawnSync(process.execPath, ["-p", `[0,1,2,3,4].filter(require("./${SOURCE}").shouldRetry).length`], { cwd: repo, encoding: "utf8" }).stdout);
      assert.equal(limit, control.actual);
      assert.equal(control.claim.result, control.entry === 2 ? "PASS" : "FAIL");
      if (control.criterion.decidedBy === SOURCE) {
        assert.equal(control.criterion.result, !control.sourceAdmitted ? "UNSUPPORTED" : limit === 2 ? "PASS" : "FAIL");
      }
      assert.deepEqual([outcome.route, outcome.routeReason], [control.route, "valid-judgment"]);
    });
  }

  // Neither limit is a wanted result. Each pins what is left to the critic's judgment.
  test("limit: the kernel admits a behaviour PASS that cites only the changelog", () => {
    const control = controls[0]!;
    const { outcome } = reviewed(control, expectedJudgment({ ...control, criterion: { ...control.criterion, result: "PASS", decidedBy: LOG }, route: "APPROVED", faults: [] }));
    assert.deepEqual([outcome.route, outcome.routeReason], ["APPROVED", "valid-judgment"]);
  });
  test("limit: the kernel admits a behaviour FAIL that cites only the changelog", () => {
    const control = controls[1]!;
    const { outcome } = reviewed(control, expectedJudgment({ ...control, criterion: { ...control.criterion, result: "FAIL", decidedBy: LOG }, faults: ["IMPLEMENTATION_DEFECT"] }));
    assert.deepEqual([outcome.route, outcome.routeReason], ["LOOP", "valid-judgment"]);
  });

  test("the instruction reaches the critic, and the skill and protocol agree with it (presence only)", () => {
    const sent = reviewed(controls[2]!).sentPrompt.replace(/\s+/g, " ");
    for (const rule of RULES) assert.ok(sent.includes(rule), `the prompt sent to the critic must state "${rule}"`);
    const statements: [string, string][] = [
      ["skills/torture/references/intent-preparation.md", "A changelog you admit shows what it says, not that the work was done or behaves that way"],
      ["skills/torture/references/evidence-guide.md", "| Changelog as proof |"],
      ["docs/integration-protocol.md", "supports neither a `PASS` nor a `FAIL` about behaviour on its own"],
      ["docs/integration-protocol.md", "The kernel does not check this"]
    ];
    for (const [file, sentence] of statements) assert.ok(read(file).includes(sentence), `${file} must state "${sentence}"`);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`evidence role: PASS (${completed} tests)`);
