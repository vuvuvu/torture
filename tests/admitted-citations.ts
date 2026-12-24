// A change review's PASS may cite only admitted evidence (receipt 1.7,
// judgment.citation.unadmitted). Each planted fault carries a PLANT code so a
// failure names its cause. The rule checks wrong citations, not missing ones,
// and leaves receipts before 1.7 as they were written.
import assert from "node:assert/strict";
import { deriveRoute } from "../src/core/derive-route.ts";
import type { JudgmentStatus, ReviewPacket } from "../src/core/types.ts";
import { validateJudgment } from "../src/core/validate-judgment.ts";

const packetSha256 = "cd".repeat(32);
const RULE = "judgment.citation.unadmitted";
const packet = {
  version: "1.1", packetSha256, acceptanceCriteria: ["config/limits.js exports B"], workerClaims: ["RETRY_LIMIT stays 2"],
  diff: "diff --git a/config/limits.js b/config/limits.js\n--- a/config/limits.js\n+++ b/config/limits.js\n@@ -3 +3,2 @@\n export const RETRY_LIMIT = 2;\n+export const B = 3;\n",
  changedFiles: ["config/limits.js"],
  checkEvidence: [{ command: "npm test", commit: "c", cwd: ".", exitStatus: 0, timedOut: false, durationMs: 1, stdout: "ok", stderr: "" }],
  supportingContents: [{ path: "src/retry.js", selection: { kind: "line-range", startLine: 10, endLine: 20 }, content: "x\n".repeat(11), includedContentSha256: "ef".repeat(32) }],
  omittedEvidence: []
} as unknown as ReviewPacket;

function judgment(claimEvidence: string, claimResult = "PASS", status: JudgmentStatus = "APPROVED"): Record<string, unknown> {
  return {
    packageType: "torture-judgment", version: "1.0", packetSha256, status, findings: status === "LOOP" ? [{
      severity: "major", faultDomain: "IMPLEMENTATION_DEFECT", confidence: "HIGH", issue: "i", evidence: "e", requiredAction: "a", requiredEvidence: "r", suggestedResolution: "s"
    }] : [], unsupportedOrAmbiguousClaims: [],
    evidenceChecked: [{ label: "npm test", result: "PASS", notes: "exit 0" }],
    obligationVerdicts: [
      { obligation: "criterion", index: 0, result: "PASS", evidence: "config/limits.js:4 adds B" },
      { obligation: "claim", index: 0, result: claimResult, evidence: claimEvidence }
    ],
    criticRouting: { returnTo: status === "APPROVED" ? "Landing" : "Worker", reason: "fixture" }
  };
}
function decide(value: Record<string, unknown>, receiptVersion = "1.7"): { route: string; rules: string[] } {
  const validation = validateJudgment({ packet, judgment: value, receiptVersion });
  const { route } = deriveRoute({
    validation, judgment: value as { status: JudgmentStatus }, reviewerAdmitted: true, mutationCheck: { checked: true, changed: false },
    execution: { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null }
  });
  return { route, rules: validation.violations.map((entry) => entry.rule) };
}

let completed = 0;
function test(name: string, body: () => void): void {
  body(); completed += 1; console.log(`ok ${completed} - ${name}`);
}

test("PLANT-E701: a PASS citing a file the packet does not hold is refused, and the run blocks", () => {
  assert.deepEqual(decide(judgment("PLANT-E701 lib/planted_e701.js:12 sets it")), { route: "BLOCKED", rules: [RULE] });
});
test("PLANT-E702: a PASS citing a supporting file outside its selected lines is refused", () => {
  assert.deepEqual(decide(judgment("PLANT-E702 src/retry.js:40 keeps it")).rules, [RULE]);
  assert.deepEqual(decide(judgment("PLANT-E702 src/retry.js:18-25 keeps it")).rules, [RULE]);
});
test("PLANT-E703: one bad citation among good ones is still refused", () => {
  assert.deepEqual(decide(judgment("config/limits.js:3 and src/retry.js:12, and PLANT-E703 docs/limits.md:2")).rules, [RULE]);
});
test("admitted citations pass: a changed file, a supporting line in range, the packet itself", () => {
  for (const evidence of ["config/limits.js:3 keeps it", "src/retry.js:10-20 reads it", "src/retry.js:15", "packet.json:1", "packet/index.json:3"]) {
    assert.deepEqual(decide(judgment(evidence)), { route: "APPROVED", rules: [] }, evidence);
  }
});
test("text that only looks like a citation is not one", () => {
  for (const evidence of ["criterion:0 (retries) holds", "uncited", "ratio 1.5:2", "see https://example.com:443/x", "node:22 is used"]) {
    assert.deepEqual(decide(judgment(evidence)).rules, [], evidence);
  }
});
test("only PASS verdicts are checked; a FAIL or UNSUPPORTED keeps its route", () => {
  assert.deepEqual(decide(judgment("lib/elsewhere.js:3 contradicts it", "FAIL", "LOOP")), { route: "LOOP", rules: [] });
});
test("receipts before 1.7 re-validate without the rule", () => {
  assert.deepEqual(decide(judgment("lib/planted_e701.js:12"), "1.6"), { route: "APPROVED", rules: [] });
  assert.deepEqual(validateJudgment({ packet, judgment: judgment("lib/planted_e701.js:12") }).violations, []);
});
