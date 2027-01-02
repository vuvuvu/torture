// One critic call assesses every obligation and then gives its overall verdict.
// These checks hold the call to one process in one unsaved session, the result
// projection to the critic's own labels, and the removed two-process options and
// their 1.7 receipts to refusal and read-only verification. The critic is a fake
// `claude` that logs every call: nothing here shows what a real model judges.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Hex } from "../src/core/canonical.ts";
import { claimView } from "../src/core/claim-view.ts";
import { runGit } from "../src/prepare-subject.ts";
import { renderHuman } from "../src/review-cli.ts";
import { verifyReceipt } from "../src/verify.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(path.join(tmpdir(), "torture-inline-verdict-"));
const source = path.join(work, "source"), bin = path.join(work, "bin"), out = path.join(work, "out"), log = path.join(work, "calls.jsonl");
for (const directory of [source, bin, out]) mkdirSync(directory);
const json = (file: string): any => JSON.parse(readFileSync(file, "utf8"));
const git = (...args: string[]) => runGit(source, args, undefined, { scope: "source" }).toString().trim();
const commit = (content: string) => {
  writeFileSync(path.join(source, "a.txt"), content);
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  return git("rev-parse", "HEAD");
};
git("init", "-q");
const base = commit("base\n"), candidate = commit("candidate\n");
const claims = Array.from({ length: 22 }, (_, index) => `claim number ${index}`);
const input = { mission: "Update a.txt.", acceptanceCriteria: ["a.txt contains candidate", "the change is documented"], intentSource: "harness", workerClaims: claims, checks: [{ command: "true" }] };
const semantic = path.join(work, "input.json"), intent = path.join(work, "intent.json");
writeFileSync(semantic, JSON.stringify(input));
writeFileSync(intent, JSON.stringify({ ...input, intentVersion: "2", repo: source, base, candidate }));

// FAKE names the verdicts that are not PASS and any judgment fields to replace.
writeFileSync(path.join(bin, "claude"), `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), fake = JSON.parse(process.env.FAKE || "{}");
if (args[0] === "--version") { console.log("9.9.9 (fake)"); process.exit(0); }
if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }
const checklist = JSON.parse(fs.readFileSync("required-verdicts.json", "utf8"));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), checklist }) + "\\n");
if (fake.exit) process.exit(fake.exit);
const packet = JSON.parse(fs.readFileSync("packet.json", "utf8"));
if (fake.mutate) fs.appendFileSync(path.join(packet.repo, "a.txt"), "changed during review");
const verdicts = checklist.map(({ obligation, index }) => {
  const result = (fake.results || {})[obligation + ":" + index] || "PASS";
  return { obligation, index, result, evidence: result + " evidence for " + obligation + ":" + index };
});
if (fake.drop) verdicts.pop();
console.log(JSON.stringify({ type: "result", is_error: false, usage: { input_tokens: 5, output_tokens: 2 }, result: JSON.stringify({
  packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: "APPROVED", findings: [], evidenceChecked: [],
  unsupportedOrAmbiguousClaims: [], obligationVerdicts: verdicts, criticRouting: { returnTo: "Landing", reason: "Every obligation holds." }, ...fake.judgment }) }));
`);
chmodSync(path.join(bin, "claude"), 0o755);

const calls = (): { args: string[]; cwd: string; checklist: unknown[] }[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
function torture(args: string[], fake: object = {}, extra: Record<string, string> = {}): { status: number | null; result: any; stdout: string; stderr: string } {
  rmSync(log, { force: true });
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, FAKE: JSON.stringify(fake), ...extra };
  const run = spawnSync(process.execPath, [path.join(root, "src", "cli.ts"), ...args], { encoding: "utf8", env });
  let result: unknown;
  try { result = JSON.parse(run.stdout); } catch { result = undefined; }
  return { status: run.status, result, stdout: run.stdout, stderr: run.stderr };
}
const run = (fake?: object, extra?: Record<string, string>) => torture(["run", "--intent", intent, "--out", out, "--reviewer", "claude"], fake, extra);
const reviewArgs = ["review", "--source", source, "--base", base, "--reviewer", "claude", "--input", semantic, "--out", out, "--json"];
const token = torture(reviewArgs).result.scope.token as string;
const review = (fake?: object) => torture([...reviewArgs, "--accept-scope", token], fake);
const finding = { severity: "minor", faultDomain: "UNCLASSIFIED", confidence: "HIGH", issue: "claim:3 overstates the change", evidence: "diff", requiredAction: "Correct the claim.", requiredEvidence: "A corrected claim.", suggestedResolution: "Narrow the wording." };
const twoOverclaims = { "claim:3": "FAIL", "claim:9": "FAIL" };
const loop = (reason: string) => ({ status: "LOOP", findings: [finding, { ...finding, issue: "claim:9 overstates the change" }], criticRouting: { returnTo: "Worker", reason } });

let completed = 0;
function test(name: string, body: () => void): void { body(); completed += 1; console.log(`ok ${completed} - ${name}`); }

try {
  test("the critic prompt ends with the final-verdict instruction exactly as it was tested", () => {
    const prompt = readFileSync(path.join(root, "prompts", "critic.md"), "utf8");
    const heading = "## Final overall verdict (separate responsibility)\n";
    assert.equal(prompt.split(heading).length, 2);
    // SHA-256 of the text the four Cloud policy calls used. Changing a word makes
    // it another, untested instruction.
    assert.equal(sha256Hex(prompt.slice(prompt.indexOf(heading)).trimEnd()), "10febf270fd0611366a1b07ade439218842b9a1b9bb9181aaeb448eb2be77337");
  });

  test("the CLI hands the critic exact ID-and-text pairs without interpreting R numbers or merging duplicates", () => {
    const criteria = ["R9: Update a.txt.", "R2: Preserve the requirement order.", "R9: Update a.txt."];
    const workerClaims = ["R2: Updated a.txt.", "R2: Updated a.txt."];
    try {
      writeFileSync(intent, JSON.stringify({ ...input, acceptanceCriteria: criteria, workerClaims, intentVersion: "2", repo: source, base, candidate }));
      const { status, result } = run();
      assert.equal(status, 0, JSON.stringify(result));
      const made = calls();
      assert.equal(made.length, 1);
      assert.deepEqual(made[0]!.checklist, [
        { id: "criterion:0", obligation: "criterion", index: 0, statement: criteria[0], statedIn: "acceptanceCriteria[0]" },
        { id: "criterion:1", obligation: "criterion", index: 1, statement: criteria[1], statedIn: "acceptanceCriteria[1]" },
        { id: "criterion:2", obligation: "criterion", index: 2, statement: criteria[2], statedIn: "acceptanceCriteria[2]" },
        { id: "claim:0", obligation: "claim", index: 0, statement: workerClaims[0], statedIn: "workerClaims[0]" },
        { id: "claim:1", obligation: "claim", index: 1, statement: workerClaims[1], statedIn: "workerClaims[1]" }
      ]);
      const packet = json(result.packetPath);
      assert.deepEqual(packet.acceptanceCriteria, criteria);
      assert.deepEqual(packet.workerClaims, workerClaims);
      assert.deepEqual(verifyReceipt({ receipt: json(result.receiptPath), packet }), { verified: true, violations: [] });
    } finally {
      writeFileSync(intent, JSON.stringify({ ...input, intentVersion: "2", repo: source, base, candidate }));
    }
  });

  test("one review is one critic process, with no saved, resumed or named session, inside a Claude session too", () => {
    const nested = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "outer", CLAUDE_CODE_CHILD_SESSION: "1", CLAUDE_CODE_REMOTE_SESSION_ID: "remote" };
    const seen = [{}, nested].map((extra) => {
      const { status, result } = run({}, extra);
      assert.equal(status, 0, JSON.stringify(result));
      const made = calls();
      assert.equal(made.length, 1);
      const { args, cwd } = made[0]!;
      assert.equal(args.filter((arg) => arg === "--no-session-persistence").length, 1);
      for (const flag of ["--resume", "--continue", "--session-id", "--fork-session", "--max-budget-usd"]) assert.ok(!args.includes(flag), flag);
      assert.match(args.at(-1)!, /## Final overall verdict \(separate responsibility\)/);
      assert.equal(existsSync(cwd), false, "the critic's directory is removed");
      assert.equal(result.receipt.version, "1.6");
      assert.equal("phases" in result.receipt.reviewerBoundary, false);
      assert.equal(existsSync(path.join(path.dirname(result.receiptPath), "assessment.json")), false);
      assert.deepEqual(verifyReceipt({ receipt: json(result.receiptPath), packet: json(result.packetPath) }), { verified: true, violations: [] });
      return cwd;
    });
    assert.notEqual(seen[0], seen[1], "each review has its own directory");
  });

  test("20 of 22 claims pass: every verdict is listed with its statement and evidence, and the critic's LOOP stands", () => {
    const reason = "claim:3 and claim:9 overstate the change; correct both.";
    const { status, result } = review({ results: twoOverclaims, judgment: loop(reason) });
    assert.equal(status, 20, JSON.stringify(result));
    assert.equal(calls().length, 1);
    assert.deepEqual([result.route, result.routeReason], ["LOOP", "valid-judgment"]);
    const { criteria, claims: counted, verdicts } = result.obligationResults;
    assert.deepEqual(criteria, { total: 2, PASS: 2, FAIL: 0, UNSUPPORTED: 0 });
    assert.deepEqual(counted, { total: 22, PASS: 20, FAIL: 2, UNSUPPORTED: 0 });
    assert.equal(verdicts.length, 24);
    assert.deepEqual(verdicts[2], { id: "claim:0", obligation: "claim", index: 0, statement: "claim number 0", result: "PASS", evidence: "PASS evidence for claim:0" });
    assert.deepEqual(result.unmetObligations, verdicts.filter((entry: any) => entry.result !== "PASS"));
    assert.deepEqual(result.unmetObligations.map((entry: any) => entry.id), ["claim:3", "claim:9"]);
    assert.deepEqual(result.criticVerdict, { status: "LOOP", returnTo: "Worker", reason });
    const handed = result.stages.handoff.result.review;
    assert.deepEqual([handed.obligationResults, handed.criticVerdict], [result.obligationResults, result.criticVerdict]);
    const text = renderHuman(result);
    assert.ok(text.includes(`Critic's verdict: LOOP. ${reason}\n`));
    assert.ok(text.includes("  criteria: 2 PASS\n  claims: 20 PASS, 2 FAIL\n"));
    assert.ok(text.includes("  - claim:0 [PASS] claim number 0\n    Evidence: PASS evidence for claim:0\n"));
    assert.ok(text.includes("  - claim:3 [FAIL] claim number 3\n    Reason: FAIL evidence for claim:3"));
    assert.equal(text.split("claim number 3\n").length, 2, "a verdict that is not PASS is listed once");
  });

  test("the same verdicts keep whichever valid status the critic gave: counts never choose the route", () => {
    const results = { "criterion:1": "UNSUPPORTED", "claim:3": "FAIL" };
    const routes = ["LOOP", "BLOCKED", "ESCALATE"].map((status) => {
      const { result } = review({ results, judgment: { ...loop("fixture"), status, criticRouting: { returnTo: "Human", reason: "fixture" } } });
      assert.deepEqual(result.obligationResults.criteria, { total: 2, PASS: 1, FAIL: 0, UNSUPPORTED: 1 });
      assert.deepEqual(result.obligationResults.claims, { total: 22, PASS: 21, FAIL: 1, UNSUPPORTED: 0 });
      return result.route;
    });
    assert.deepEqual(routes, ["LOOP", "BLOCKED", "ESCALATE"]);
    assert.equal(review({ results }).result.routeReason, "invalid-judgment", "APPROVED beside them is still refused");
  });

  test("without an admitted judgment the results are null, never zero", () => {
    for (const [fake, reason] of [[{ drop: true }, "invalid-judgment"], [{ results: twoOverclaims }, "invalid-judgment"], [{ exit: 3 }, "reviewer-nonzero-exit"]] as const) {
      const { result } = review(fake);
      assert.deepEqual([result.route, result.routeReason], ["BLOCKED", reason]);
      assert.deepEqual([result.obligationResults, result.criticVerdict], [null, null]);
      const handed = result.stages.handoff.result.review;
      assert.deepEqual([handed.obligationResults, handed.criticVerdict], [null, null]);
      assert.doesNotMatch(renderHuman(result), /Critic's verdict|Verdicts by the critic/);
      assert.equal(calls().length, 1);
    }
    const stopped = torture(reviewArgs).result;
    assert.deepEqual([stopped.obligationResults, stopped.criticVerdict], [null, null]);
    assert.equal(calls().length, 0);
  });

  test("a source change during the review overrides the critic's verdict, and the output says so", () => {
    const { status, result } = review({ mutate: true });
    assert.equal(status, 21, JSON.stringify(result));
    assert.deepEqual([result.route, result.routeReason], ["BLOCKED", "critic-time-source-mutation"]);
    assert.equal(result.criticVerdict.status, "APPROVED");
    assert.match(renderHuman(result), /Critic's verdict \(did not decide this route\): APPROVED\./);
  });

  test("a packet from before obligations has no results, even when its judgment lists verdicts", () => {
    const directory = path.join(root, "fixtures", "receipt-compat", "v1.3", "approved");
    const packet = json(path.join(directory, "packet.json")), receipt = json(path.join(directory, "receipt.json"));
    assert.equal(claimView(receipt, packet).obligationResults, null);
    assert.equal(claimView(receipt, packet).criticVerdict?.status, "APPROVED");
    receipt.judgment.obligationVerdicts = [{ obligation: "criterion", index: 0, result: "PASS", evidence: "e" }];
    assert.equal(claimView(receipt, packet).obligationResults, null);
  });

  test("the removed two-process options are refused before any check or critic", () => {
    for (const option of [["--staged-judgment"], ["--reviewer-max-budget-usd", "1"]]) {
      const low = torture(["run", "--intent", intent, "--out", out, "--reviewer", "claude", ...option]);
      assert.equal(low.status, 64);
      assert.ok(low.stderr.startsWith(`torture run: ${option[0]} was removed.`), low.stderr.slice(0, 200));
      const high = torture([...reviewArgs, ...option, "--accept-scope", token]);
      assert.equal(high.status, 64);
      assert.equal(high.result.status, "usage-error");
      assert.ok(high.result.detail.startsWith(`torture review: ${option[0]} was removed.`));
      assert.deepEqual(calls(), []);
    }
    for (const command of ["run", "review"]) {
      const help = torture([command, "--help"]);
      assert.match(help.stdout, /--reviewer-model/);
      assert.doesNotMatch(help.stdout, /staged|max-budget/);
    }
  });

  test("receipts the two-process experiment wrote still verify, and a changed one does not", () => {
    const corpus = path.join(root, "fixtures", "receipt-compat", "v1.7");
    assert.deepEqual(readdirSync(corpus).sort(), ["staged-approved", "staged-assessment-refused", "staged-loop"]);
    for (const name of readdirSync(corpus)) {
      const file = (kind: string) => path.join(corpus, name, `${kind}.json`);
      const verified = torture(["verify", "--receipt", file("receipt"), "--packet", file("packet")]);
      assert.equal(verified.status, 0, JSON.stringify(verified.result));
      assert.equal(json(file("receipt")).version, "1.7");
    }
    const directory = path.join(corpus, "staged-approved"), packet = json(path.join(directory, "packet.json"));
    const edits: ((phases: any, receipt: any) => void)[] = [
      (phases) => { phases.sessionId = "other"; },
      (phases) => { phases.assessment.obligations.pop(); },
      (phases) => { phases.assessmentSha256 = "0".repeat(64); },
      (phases) => { const flags = phases.records[1].invocationFlags; flags[flags.indexOf("--resume") + 1] = "other"; },
      (phases) => { phases.records.pop(); },
      (phases) => { phases.continuation.assessmentSha256 = "0".repeat(64); },
      (phases) => { phases.records[0].maxBudgetUsd = 2; },
      (_phases, receipt) => { delete receipt.reviewerBoundary.phases; },
      (_phases, receipt) => { receipt.version = "1.6"; }
    ];
    for (const edit of edits) {
      const receipt = json(path.join(directory, "receipt.json"));
      edit(receipt.reviewerBoundary.phases, receipt);
      assert.equal(verifyReceipt({ receipt, packet }).verified, false, edit.toString());
    }
  });

  test("a receipt written now cannot be relabelled as a two-process one", () => {
    const { result } = run();
    const receipt = json(result.receiptPath), packet = json(result.packetPath);
    assert.equal(verifyReceipt({ receipt: { ...receipt, version: "1.7" }, packet }).verified, false);
  });
  console.log(`\n${completed} inline verdict checks passed`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
