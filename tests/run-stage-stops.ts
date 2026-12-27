// What `torture review` says after its run stage stops, through the real CLI.
//
// Invariant: a stop inside the run names the stage that failed and a next
// step that fits what happened. The next step follows the invocation state:
// only `not-invoked` says how to review again. A packet kept by the stop is
// pointed to as a record, and is never presented as a review.
//
// Each case spawns src/cli.ts twice, for the scope and for the accepted run,
// against a temporary repository. "claude" is a local stand-in on a private
// PATH that records each critic launch; no live critic is called.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const work = realpathSync(mkdtempSync(path.join(tmpdir(), "torture-run-stops-")));
const source = path.join(work, "source");
const bin = path.join(work, "bin");
const subjects = path.join(work, "subjects");
const criticLog = path.join(work, "critic.log");
for (const dir of [source, bin, subjects]) mkdirSync(dir);

const gitPath = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
symlinkSync(gitPath, path.join(bin, "git"));
// Admitted by doctor. As a critic it approves the packet it was given, or
// fails, after an optional shell step of the test's choosing.
writeFileSync(path.join(bin, "claude"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") { console.log("2.1.317 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
fs.appendFileSync(${JSON.stringify(criticLog)}, "launched\\n");
if (process.env.STUB_STEP) require("node:child_process").execFileSync("/bin/sh", ["-c", process.env.STUB_STEP]);
if (process.env.STUB_EXIT) process.exit(Number(process.env.STUB_EXIT));
const packet = JSON.parse(fs.readFileSync("packet.json", "utf8"));
const verdicts = (obligation, list) => list.map((_entry, index) => ({ obligation, index, result: "PASS", evidence: "Fixture." }));
process.stdout.write(JSON.stringify({ type: "result", result: JSON.stringify({
  packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: "APPROVED", findings: [],
  evidenceChecked: packet.checkEvidence.map((entry) => ({ label: entry.command, result: "PASS", notes: "exit " + entry.exitStatus })),
  unsupportedOrAmbiguousClaims: [],
  obligationVerdicts: [...verdicts("criterion", packet.acceptanceCriteria), ...verdicts("claim", packet.workerClaims)],
  criticRouting: { returnTo: "Landing", reason: "Fixture route." }
}) }));
`, { mode: 0o755 });

// TMPDIR is private, so a check can find the review repository the way a
// careless script could: by looking for it.
const env: NodeJS.ProcessEnv = { HOME: process.env.HOME, TMPDIR: subjects, LANG: "C", PATH: [bin, "/usr/bin", "/bin"].join(path.delimiter), TORTURE_HOME: path.join(work, "home") };

const git = (...args: string[]): string => {
  const result = spawnSync("git", args, { cwd: source, encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const commit = (contents: string): string => {
  writeFileSync(path.join(source, "a.txt"), contents);
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  return git("rev-parse", "HEAD");
};
git("init", "-q");
const base = commit("base\n");
commit("candidate\n");

const criticLaunches = (): number => existsSync(criticLog) ? readFileSync(criticLog, "utf8").trim().split("\n").length : 0;
const named = (directory: string, name: RegExp): string[] => readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((entry) => name.test(path.basename(entry)));

interface Outcome { status: number | null; result: any; next: string; launches: number; ran: boolean; human: () => string }

let counter = 0;
/** The scope call, then the accepted call with the same arguments. */
function review(command: string, extra: string[] = [], stub: NodeJS.ProcessEnv = {}): Outcome {
  counter += 1;
  const marker = path.join(work, `check-ran-${counter}`);
  const input = path.join(work, `input-${counter}.json`);
  writeFileSync(input, JSON.stringify({
    mission: "Update a.txt to the candidate content.", acceptanceCriteria: ["a.txt contains candidate"], intentSource: "harness",
    workerClaims: ["I changed a.txt to candidate"], checks: [{ command: `printf ran >> '${marker}'; ${command}` }]
  }));
  const out = path.join(work, `out-${counter}`);
  const args = ["review", "--source", source, "--base", base, "--reviewer", "claude", "--input", input, "--out", out, ...extra];
  const call = (...more: string[]) => spawnSync(process.execPath, [cli, ...args, ...more], { cwd: work, env: { ...env, ...stub, STUB_OUT: out }, encoding: "utf8", timeout: 120_000 });
  const scoped = JSON.parse(call("--json").stdout);
  assert.equal(scoped.problem, "scope-acceptance-required", JSON.stringify(scoped));
  assert.equal(existsSync(marker), false, "the scope call runs no check");
  const before = criticLaunches();
  const accepted = call("--accept-scope", scoped.scope.token, "--json");
  const result = JSON.parse(accepted.stdout);
  return {
    status: accepted.status, result, next: String(result.nextAction), launches: criticLaunches() - before, ran: existsSync(marker),
    human: () => call("--accept-scope", scoped.scope.token).stdout
  };
}

const INITIAL = /Supply the caller-owned review semantics/;

/** The facts every not-invoked run stop shares. */
function stoppedBeforeCritic(outcome: Outcome, problem: string): void {
  const { result, next } = outcome;
  const tag = JSON.stringify({ ...result, stages: undefined });
  assert.equal(outcome.status, 24, tag);
  assert.equal(result.status, "operational-failure", tag);
  assert.equal(result.problem, problem, tag);
  assert.equal(result.failedStage, "run", tag);
  assert.equal(result.invocation.state, "not-invoked", tag);
  assert.equal(outcome.launches, 0, "no critic process was launched");
  assert.equal(result.route, null, tag);
  assert.deepEqual(named(result.artifacts.directory, /^receipt/), [], "no receipt was written");
  assert.doesNotMatch(next, INITIAL);
  assert.match(next, /^No critic was invoked\./);
  assert.match(next, /invoke review again/);
  assert.match(next, /scope token still holds if everything it covers is unchanged/);
  assert.equal(result.cleanup.cleanup, "removed", tag);
  assert.deepEqual(JSON.parse(readFileSync(result.artifacts.final, "utf8")).nextAction, result.nextAction, "the saved result says the same");
}

/** `captured`: the check ran, so what it returned is kept although no packet is. */
function noPacket(outcome: Outcome, captured: boolean): void {
  assert.equal(outcome.result.stages.run.packetPath, undefined);
  assert.equal(outcome.result.verification.state, "none");
  assert.deepEqual(named(outcome.result.artifacts.directory, /^packet\.json$/), []);
  if (captured) assert.ok(outcome.next.includes(`No packet was kept. What the checks returned is kept in ${outcome.result.artifacts.capture} (evidenceCapture).`), outcome.next);
  else assert.match(outcome.next, /No packet was kept, so no check result from this attempt is available\./);
}

const cases: Record<string, () => void> = {
  "check output that is not UTF-8: failed in the run, no packet, how to go again": () => {
    const outcome = review("printf 'ok \\377\\n'");
    stoppedBeforeCritic(outcome, "evidence-not-utf8");
    assert.match(outcome.result.detail, /^check stdout: not valid UTF-8/);
    assert.equal(outcome.ran, true);
    noPacket(outcome, true);
  },

  "a packet over budget because of check output: failed in the run, no packet": () => {
    const outcome = review("awk 'BEGIN { for (i = 0; i < 400; i++) print \"0123456789\" }'", ["--max-packet-bytes", "5000"]);
    stoppedBeforeCritic(outcome, "packet-over-budget");
    assert.match(outcome.result.detail, /^packet is \d+ canonical bytes; the limit is 5000\./);
    assert.equal(outcome.ran, true);
    noPacket(outcome, true);
  },

  "a packet over budget without any check results: refused before the check runs": () => {
    const outcome = review("true", ["--max-packet-bytes", "500"]);
    stoppedBeforeCritic(outcome, "packet-over-budget");
    assert.match(outcome.result.detail, /^packet would be at least \d+ canonical bytes without any check results; the limit is 500\. No check was run\./);
    assert.equal(outcome.ran, false, "the declared check did not run");
    noPacket(outcome, false);
  },

  "a check that wrote into the review repository: the kept packet is named, and is only a record": () => {
    const outcome = review("for repo in \"$TMPDIR\"/torture-review-*/repo; do printf dirty > \"$repo/stray.txt\"; done");
    stoppedBeforeCritic(outcome, "evidence-time-source-mutation");
    assert.match(outcome.result.detail, /stray\.txt/);
    const packetPath = outcome.result.stages.run.packetPath;
    assert.equal(JSON.parse(readFileSync(packetPath, "utf8")).checkEvidence.length, 1, "the kept packet holds the check result");
    assert.ok(outcome.next.includes(`is kept at ${packetPath} (stages.run.packetPath)`), outcome.next);
    assert.match(outcome.next, /not a review, and nothing resumes it/);
    assert.equal(outcome.result.verification.state, "packet-only");
    // The fields that belong to a verified review stay empty.
    assert.equal(outcome.result.artifacts.packet, undefined);
    assert.deepEqual(outcome.result.checks, []);
    assert.equal(outcome.result.lifecycle.state, "incomplete");
    assert.ok(outcome.human().includes("Next: No critic was invoked. The packet this attempt captured is kept at "));
  },

  "a critic that ran but whose receipt was not stored: no retry authority": () => {
    // The stand-in moves the run directory aside and leaves a regular file in
    // its place. Creating a file below a regular file fails for every user; a
    // read-only directory would not stop root, and the case would then review
    // normally.
    const outcome = review("true", [], { STUB_STEP: "for packet in \"$STUB_OUT\"/review-*/*/packet.json; do run=$(dirname \"$packet\"); mv \"$run\" \"$run.aside\"; echo blocked > \"$run\"; done" });
    const { result, next } = outcome;
    const runDir = path.dirname(result.stages.run.packetPath);
    assert.equal(readFileSync(runDir, "utf8"), "blocked\n", "the fault was in place");
    assert.deepEqual(readdirSync(`${runDir}.aside`), ["packet.json"], "the packet had been written before it, and no receipt was");
    assert.equal(result.stages.run.receiptPersistence.problem, "receipt-write-failed", "the receipt write is what failed");
    assert.match(result.stages.run.receiptPersistence.detail, /^(EEXIST|ENOTDIR)/);
    assert.equal(outcome.status, 24, JSON.stringify(result));
    assert.equal(outcome.launches, 1);
    assert.equal(result.invocation.state, "invoked");
    assert.equal(result.failedStage, "run");
    assert.equal(result.route, null);
    assert.equal(result.stages.run.receiptPersistence.state, "unpersisted");
    assert.match(next, /^The reviewer adapter returned a result, but no verified review resulted\. .* Do not call a critic again without new authority/);
    assert.match(next, /stages\.run\.receipt holds its value, unverified/);
    assert.doesNotMatch(next, /invoke review again|scope token/);
  },

  "control: a verified approval is a completed review with no failed stage": () => {
    const outcome = review("true");
    assert.equal(outcome.status, 0, JSON.stringify(outcome.result));
    assert.equal(outcome.launches, 1);
    assert.equal(outcome.result.status, "review-completed");
    assert.equal(outcome.result.route, "APPROVED");
    assert.equal(outcome.result.failedStage, undefined);
    assert.equal(outcome.result.problem, undefined);
    assert.match(outcome.next, /^Inspect the verified review/);
    assert.equal(existsSync(outcome.result.artifacts.packet) && existsSync(outcome.result.artifacts.receipt), true);
  },

  "control: a critic that failed is a verified BLOCKED, not a run stop": () => {
    const outcome = review("true", [], { STUB_EXIT: "7" });
    assert.equal(outcome.status, 21, JSON.stringify(outcome.result));
    assert.equal(outcome.result.status, "review-completed");
    assert.equal(outcome.result.routeReason, "reviewer-nonzero-exit");
    assert.equal(outcome.result.failedStage, undefined);
    assert.match(outcome.next, /^Inspect the verified review/);
  }
};

let failures = 0;
try {
  for (const [name, body] of Object.entries(cases)) {
    try {
      body();
      console.log(`ok - ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`not ok - ${name}\n  ${error instanceof Error ? error.message.split("\n").slice(0, 12).join("\n  ") : String(error)}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${Object.keys(cases).length - failures}/${Object.keys(cases).length} run-stage stop cases passed`);
if (failures > 0) process.exitCode = 1;
