// The expected interpretations in docs/maintainer/evidence-sufficiency-review.md,
// as judgments. This establishes protocol compatibility, not better judgment:
// the judgment cases pass with the previous critic prompt too. The existing validator must admit each consistent one and
// refuse each contradictory one. A canned judgment shows what the kernel
// accepts; it says nothing about what a live critic decides.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deriveRoute } from "../src/core/derive-route.ts";
import type { JudgmentStatus, ReviewPacket } from "../src/core/types.ts";
import { validateJudgment } from "../src/core/validate-judgment.ts";

const packetSha256 = "ab".repeat(32);
type Fields = Record<string, unknown>;
type Result = "PASS" | "FAIL" | "UNSUPPORTED";

function changePacket(claim: string, extra: Fields = {}): ReviewPacket {
  return {
    version: "1.1", packetSha256, acceptanceCriteria: ["the accessor states its precondition"], workerClaims: [claim],
    checkEvidence: [{ command: "npm test", exitStatus: 0, timedOut: false }], omittedEvidence: [], ...extra
  } as unknown as ReviewPacket;
}

const verdict = (obligation: string, result: Result, evidence: string) => ({ obligation, index: 0, result, evidence });
function judgment(status: JudgmentStatus, claim: Result, evidence: string, extra: Fields = {}): Fields {
  return {
    packageType: "torture-judgment", version: "1.0", packetSha256, status, findings: [], unsupportedOrAmbiguousClaims: [],
    evidenceChecked: [{ label: "npm test", result: "PASS", notes: "exit 0" }],
    obligationVerdicts: [verdict("criterion", "PASS", "src/vec.rs:4 states it"), verdict("claim", claim, evidence)],
    criticRouting: { returnTo: status === "APPROVED" ? "Landing" : status === "ESCALATE" ? "Human" : "Worker", reason: "fixture" }, ...extra
  };
}
const finding = (faultDomain: string, issue: string, requiredAction: string) => ({
  severity: "major", faultDomain, confidence: "HIGH", issue, evidence: "see the claim verdict", requiredAction,
  requiredEvidence: "the named evidence in a packet", suggestedResolution: requiredAction
});
const unsupported = (claim: string, requiredResolution: string) => [{ claim, status: "UNSUPPORTED", requiredResolution }];

function decide(packet: ReviewPacket, value: Fields): { route: string; rules: string[] } {
  const validation = validateJudgment({ packet, judgment: value });
  const { route } = deriveRoute({
    validation, judgment: value as { status: JudgmentStatus }, reviewerAdmitted: true, mutationCheck: { checked: true, changed: false },
    execution: { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null }
  });
  return { route, rules: validation.violations.map((entry) => entry.rule) };
}

const EVERY = "every caller proves the bound";
const LINK = "the contract is part of the proof goal";
const GAP = finding("EVIDENCE_GAP", "The packet does not show the code that joins them.", "Admit src/goal.rs, which src/state.rs:9 imports.");
const rule = (name: string) => `judgment.contradiction.${name}`;

interface Case { name: string; packet: ReviewPacket; consistent: Fields; contradictory: [string, Fields, string][] }
const cases: Case[] = [
  {
    name: "all material claims have relevant supporting evidence",
    packet: changePacket("the accessor has no bounds check"),
    consistent: judgment("APPROVED", "PASS", "src/vec.rs:6 is the whole body"),
    contradictory: [["LOOP with nothing to repair", { status: "LOOP", criticRouting: { returnTo: "Worker", reason: "r" } }, rule("loopWithoutFindings")]]
  },
  {
    name: "one caller proves a bound and the claim says every caller does",
    packet: changePacket(EVERY),
    consistent: judgment("LOOP", "UNSUPPORTED", "src/a.rs:7 proves it for one caller; others are not shown", {
      findings: [finding("EVIDENCE_GAP", "Only one caller is shown.", "Declare a check that lists the callers, and admit them.")],
      unsupportedOrAmbiguousClaims: unsupported(EVERY, "Every caller and its proof.")
    }),
    contradictory: [["approval of the universal claim", judgment("APPROVED", "UNSUPPORTED", "one caller"), rule("approvedWithUnmetObligation")]]
  },
  {
    name: "contract and proof are shown but not what connects them",
    packet: changePacket(LINK),
    consistent: judgment("LOOP", "UNSUPPORTED", "src/state.rs:9 calls the missing code", { findings: [GAP], unsupportedOrAmbiguousClaims: unsupported(LINK, "src/goal.rs") }),
    contradictory: [["approval that still lists the link", judgment("APPROVED", "PASS", "src/state.rs:9", { unsupportedOrAmbiguousClaims: unsupported(LINK, "src/goal.rs") }), rule("approvedWithUnsupportedClaim")]]
  },
  {
    name: "a disclosed omission that no obligation depends on",
    packet: changePacket("the accessor has no bounds check", { omittedEvidence: ["The benchmark results were not selected"] }),
    consistent: judgment("APPROVED", "PASS", "src/vec.rs:6 is the whole body"),
    contradictory: [["BLOCKED with every obligation met", { status: "BLOCKED", criticRouting: { returnTo: "Worker", reason: "r" } }, rule("nonApprovalWithoutReason")]]
  },
  {
    name: "recorded evidence contradicts the claim",
    packet: changePacket("the accessor has no bounds check"),
    consistent: judgment("LOOP", "FAIL", "src/vec.rs:5 checks the bound", { findings: [finding("IMPLEMENTATION_DEFECT", "The body checks the bound.", "Remove the check or correct the claim.")] }),
    contradictory: [
      ["approval", { status: "APPROVED", findings: [], criticRouting: { returnTo: "Landing", reason: "r" } }, rule("approvedWithUnmetObligation")],
      ["LOOP without the finding", { findings: [] }, rule("loopWithoutFindings")]
    ]
  },
  {
    name: "missing evidence that the packet shows how to get",
    packet: changePacket(LINK),
    consistent: judgment("LOOP", "UNSUPPORTED", "src/state.rs:9 imports src/goal.rs, which is not admitted", { findings: [GAP], unsupportedOrAmbiguousClaims: unsupported(LINK, "src/goal.rs") }),
    contradictory: [["LOOP without naming the repair", { findings: [] }, rule("loopWithoutFindings")]]
  },
  {
    name: "missing evidence that nothing shows how to get",
    packet: changePacket("the outage was caused by this limit"),
    consistent: judgment("BLOCKED", "UNSUPPORTED", "no record of the outage is in the packet", { unsupportedOrAmbiguousClaims: unsupported("the outage was caused by this limit", "A record of the outage; the packet does not say whether one exists.") }),
    contradictory: [["BLOCKED that names nothing missing", judgment("BLOCKED", "PASS", "src/limit.rs:2"), rule("nonApprovalWithoutReason")]]
  },
  {
    name: "a universal claim supported by an invariant, not by listing every caller",
    packet: changePacket(EVERY),
    consistent: judgment("APPROVED", "PASS", "src/index.rs:3 makes an index only from a proof of its bound, and src/vec.rs:6 accepts no other type"),
    contradictory: [["approval that records the claim as unsupported", { unsupportedOrAmbiguousClaims: unsupported(EVERY, "every caller") }, rule("approvedWithUnsupportedClaim")]]
  },
  {
    name: "the evidence supports a narrower claim: propose it, keep the original verdict",
    packet: changePacket("the outage was caused by this limit"),
    consistent: judgment("BLOCKED", "UNSUPPORTED", "src/limit.rs:2 shows the limit, not the outage", {
      unsupportedOrAmbiguousClaims: unsupported("the outage was caused by this limit", "A record of the outage. The evidence supports only that the limit exists; the caller could choose to claim that.")
    }),
    contradictory: [["approval of the narrower claim in its place", { status: "APPROVED", unsupportedOrAmbiguousClaims: [], criticRouting: { returnTo: "Landing", reason: "the narrower claim holds" } }, rule("approvedWithUnmetObligation")]]
  },
  {
    name: "mixed: a human decision prevents resolution, beside a repairable gap",
    packet: changePacket(LINK),
    consistent: judgment("ESCALATE", "UNSUPPORTED", "src/goal.rs is not admitted", { findings: [finding("SPEC_AMBIGUITY", "Two criteria conflict.", "The owner chooses one."), GAP], unsupportedOrAmbiguousClaims: unsupported(LINK, "src/goal.rs") }),
    contradictory: [["approval beside findings", { status: "APPROVED", criticRouting: { returnTo: "Landing", reason: "r" } }, rule("approvedWithFinding")]]
  },
  {
    name: "mixed: a gap with no established repair, beside a repairable defect",
    packet: changePacket("the outage was caused by this limit"),
    consistent: judgment("BLOCKED", "UNSUPPORTED", "no record of the outage", { findings: [finding("IMPLEMENTATION_DEFECT", "The limit is off by one.", "Correct src/limit.rs:2.")], unsupportedOrAmbiguousClaims: unsupported("the outage was caused by this limit", "A record of the outage.") }),
    contradictory: [["approval beside findings", { status: "APPROVED", criticRouting: { returnTo: "Landing", reason: "r" } }, rule("approvedWithFinding")]]
  },
  {
    name: "mixed: a repairable gap beside a question that does not prevent resolution",
    packet: changePacket(LINK),
    consistent: judgment("LOOP", "UNSUPPORTED", "src/goal.rs is not admitted", { findings: [GAP, finding("SPEC_AMBIGUITY", "The mission is narrower than the request.", "The caller confirms the scope.")], unsupportedOrAmbiguousClaims: unsupported(LINK, "src/goal.rs") }),
    contradictory: [["LOOP without any finding", { findings: [] }, rule("loopWithoutFindings")]]
  },
  {
    name: "the requirement itself needs a human decision",
    packet: changePacket("the retry policy is implemented"),
    consistent: judgment("ESCALATE", "UNSUPPORTED", "the mission allows two retry policies", { findings: [finding("SPEC_AMBIGUITY", "The mission allows two policies.", "The owner chooses one.")] }),
    contradictory: [["ESCALATE to someone other than the human", { criticRouting: { returnTo: "Worker", reason: "r" } }, rule("escalateReturnTo")]]
  }
];

let completed = 0;
function test(name: string, body: () => void): void { body(); completed += 1; console.log(`ok ${completed} - ${name}`); }

for (const entry of cases) {
  test(entry.name, () => {
    assert.deepEqual(decide(entry.packet, entry.consistent), { route: String(entry.consistent.status), rules: [] });
    for (const [label, change, expected] of entry.contradictory) {
      const outcome = decide(entry.packet, { ...entry.consistent, ...change });
      assert.equal(outcome.route, "BLOCKED", label);
      assert.ok(outcome.rules.includes(expected), `${label}: ${outcome.rules.join(", ")}`);
    }
  });
}

// What only the instructions can carry, because the validator reads structure
// and not meaning. If one of these starts to fail, admission has changed.
test("limit: the validator admits judgments that only the instructions tell apart", () => {
  const gap = { unsupportedOrAmbiguousClaims: unsupported(LINK, "src/goal.rs") };
  assert.deepEqual(decide(changePacket(LINK), judgment("BLOCKED", "UNSUPPORTED", "src/goal.rs is not admitted", { ...gap, findings: [GAP] })).rules, [], "BLOCKED for a repairable gap");
  assert.deepEqual(decide(changePacket(LINK), judgment("APPROVED", "PASS", "src/state.rs:9; the joining code is not admitted")).rules, [], "PASS whose own text names the gap");
  assert.deepEqual(decide(changePacket(LINK), judgment("LOOP", "UNSUPPORTED", "nothing shows it", { ...gap, findings: [finding("EVIDENCE_GAP", "No evidence.", "Withdraw the claim.")] })).rules, [], "LOOP whose only repair is to withdraw the claim");
  assert.deepEqual(decide(changePacket(LINK), judgment("BLOCKED", "FAIL", "src/state.rs:9")).rules, [], "FAIL without a finding");
});

test("limit: a snapshot PASS needs an admitted location, which does not make the location relevant", () => {
  const packet = {
    version: "1.2", packetSha256, acceptanceCriteria: ["the joining code is shown"], workerClaims: [], checkEvidence: [{ command: "cat src/state.rs", exitStatus: 0, timedOut: false }],
    snapshot: { claims: [{ criterion: 0 }], requiredByCriterion: [["src/state.rs"]] },
    supportingContents: [{ path: "src/state.rs", content: "// header\ngoal(claim)\n", selection: { kind: "full-file" } }]
  } as unknown as ReviewPacket;
  const approve = (evidence: string) => judgment("APPROVED", "PASS", evidence, { obligationVerdicts: [verdict("criterion", "PASS", evidence), verdict("claim", "PASS", evidence)] });
  assert.ok(decide(packet, approve("the source shows it")).rules.includes("judgment.coverage.snapshotLocation"));
  assert.deepEqual(decide(packet, approve("src/state.rs:1 is a comment")).rules, []);
});

// The critic, the caller and the protocol are told the same thing. Presence only.
test("the prompt, the skill and the protocol state the same evidence rules", () => {
  const flat = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\s+/g, " ");
  const statements: [string, string[]][] = [
    ["prompts/critic.md", [
      "Finding no contradiction is not support.", "This does not mean the obligation is false.",
      "Individual examples do not by themselves support a claim about every case. Exhaustive evidence can, and so can an invariant",
      "the evidence must show the connection, not only each part", "not a gap in itself", "is no reason to withhold `PASS`",
      "do not invent one or record a finding for the gap", "not by whether you can suggest an action", "Take the first that applies, and report every finding and gap",
      "1. Use `ESCALATE` when a decision that belongs to a human prevents resolution", "2. Use `BLOCKED` when something indispensable",
      "3. Use `LOOP` when every remaining material issue has a concrete, feasible repair", "does not repair missing evidence or turn `BLOCKED` into `LOOP`",
      "In every text you write, name an obligation by its address", "Never write \"criterion 1\"", "propose it to the caller", "never approve the narrower one in its place"
    ]],
    ["docs/integration-protocol.md", ["it does not mean false", "exhaustive evidence or an invariant shown to hold for every case can", "otherwise `BLOCKED` when something indispensable", "The critic may propose a narrower claim"]],
    ["docs/routes.md", ["every remaining material issue has a concrete, feasible repair", "an evidence repair keeps the same candidate", "otherwise `BLOCKED` if something indispensable", "is not a repair for missing evidence"]],
    ["skills/torture/references/intent-preparation.md", ["is a useful warning", "or an invariant that holds for every case, can", "name that specific gap in `omittedEvidence` and leave the item as stated", "use it only if they agree"]],
    ["skills/torture/references/evidence-guide.md", ["**Never fit to send.**", "Noting the fault does not make that packet acceptable", "the packet can go to a bounded review", "Do not keep declining"]],
    ["skills/torture/references/results-and-follow-up.md", ["it does not say the work is wrong", "report what it could not establish from `unsupportedClaims` and `unmetObligations`"]]
  ];
  for (const [file, sentences] of statements) {
    const text = flat(file);
    for (const sentence of sentences) assert.ok(text.includes(sentence), `${file} must state "${sentence}"`);
  }
  assert.ok(!flat("prompts/critic.md").includes("an unmet obligation is a finding"), "a gap is not a finding merely because a verdict is not PASS");
});

console.log(`evidence sufficiency: PASS (${completed} tests)`);
