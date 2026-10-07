// Focused tests for how declared-check evidence records the way a check
// ended.
//
// Invariant: a check's evidence reports `timedOut: true` only when its
// timeout fired, and its `exitStatus` reflects how it ended, whatever the
// size of its output.
//
// - A check that exits on its own records its own exit status, with
//   `timedOut: false`, even when it prints more than any in-memory buffer
//   TORTURE might use; its bounded output carries a truncation marker
//   giving the output's real byte size.
// - A check whose timeout fired records 124 and `timedOut: true`.
// - A check ended by a signal its timeout did not send records the shell
//   convention, 128 plus the signal number, with `timedOut: false`.
// - A command the shell cannot find records the shell's own 127.
//
// Every check runs through runDeclaredChecks against a two-commit
// temporary repository. No reviewer is involved.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { runDeclaredChecks, type BoundedCheckEvidence } from "../src/adapters/check-runner.ts";

const OUTPUT_LIMIT_BYTES = 8000;
// More than the 8 MiB (8388608 bytes) buffer that used to cap check output.
const LARGE_OUTPUT_BYTES = 9 * 1024 * 1024;

function buildRepo(): { dir: string; candidate: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "torture-check-evidence-"));
  const git = (args: string[]): string => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(["init", "-q"]);
  writeFileSync(path.join(dir, "a.txt"), "candidate\n");
  git(["add", "a.txt"]);
  git(["-c", "user.email=torture@scenario", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "candidate"]);
  return { dir, candidate: git(["rev-parse", "HEAD"]) };
}

function runCheck(dir: string, candidate: string, check: { command: string; timeoutMs?: number }): BoundedCheckEvidence {
  const outcome = runDeclaredChecks({ repo: dir, candidate, checks: [check], outputLimitBytes: OUTPUT_LIMIT_BYTES });
  assert.ok(outcome.ok, outcome.problem);
  const evidence = outcome.checkEvidence[0];
  assert.ok(evidence, `"${check.command}" must produce evidence`);
  return evidence;
}

const tests: Array<[string, (dir: string, candidate: string) => void]> = [
  ["a passing check printing about 9 MB on stdout records exit 0, no timeout and its real size", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: `head -c ${LARGE_OUTPUT_BYTES} /dev/zero | tr '\\000' x` });
    assert.equal(evidence.exitStatus, 0);
    assert.equal(evidence.timedOut, false);
    assert.ok(evidence.stdout.startsWith("x".repeat(OUTPUT_LIMIT_BYTES)), "the bounded stdout keeps the first bytes of the output");
    assert.ok(evidence.stdout.endsWith(`\n...[truncated ${OUTPUT_LIMIT_BYTES} of ${LARGE_OUTPUT_BYTES} bytes]`), `the marker must give the real size, got ${JSON.stringify(evidence.stdout.slice(-60))}`);
    assert.equal(evidence.stderr, "");
  }],
  ["a passing check printing about 9 MB on stderr records exit 0, no timeout and its real size", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: `head -c ${LARGE_OUTPUT_BYTES} /dev/zero | tr '\\000' y >&2` });
    assert.equal(evidence.exitStatus, 0);
    assert.equal(evidence.timedOut, false);
    assert.ok(evidence.stderr.endsWith(`\n...[truncated ${OUTPUT_LIMIT_BYTES} of ${LARGE_OUTPUT_BYTES} bytes]`), `the marker must give the real size, got ${JSON.stringify(evidence.stderr.slice(-60))}`);
    assert.equal(evidence.stdout, "");
  }],
  ["a failing check printing about 9 MB keeps its own exit status", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: `head -c ${LARGE_OUTPUT_BYTES} /dev/zero | tr '\\000' x; exit 3` });
    assert.equal(evidence.exitStatus, 3);
    assert.equal(evidence.timedOut, false);
  }],
  ["a check whose timeout fires records 124 and a timeout", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: "sleep 5", timeoutMs: 200 });
    assert.equal(evidence.exitStatus, 124);
    assert.equal(evidence.timedOut, true);
    assert.ok(evidence.durationMs < 5000, "the timeout must end the check early");
  }],
  ["a check that sends itself SIGTERM records 143 and no timeout", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: "kill -TERM $$" });
    assert.equal(evidence.exitStatus, 143);
    assert.equal(evidence.timedOut, false);
  }],
  ["a check ended by SIGKILL records 137 and no timeout", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: "kill -KILL $$" });
    assert.equal(evidence.exitStatus, 137);
    assert.equal(evidence.timedOut, false);
  }],
  ["a check ended by SIGSEGV records 139 and no timeout", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: "kill -SEGV $$" });
    assert.equal(evidence.exitStatus, 139);
    assert.equal(evidence.timedOut, false);
  }],
  ["a missing command records the shell's 127 and no timeout", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: "torture-no-such-command-for-check-evidence" });
    assert.equal(evidence.exitStatus, 127);
    assert.equal(evidence.timedOut, false);
  }],
  ["output within the limit is recorded whole, without a marker", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: "cat a.txt; echo warn >&2" });
    assert.equal(evidence.exitStatus, 0);
    assert.equal(evidence.stdout, "candidate\n");
    assert.equal(evidence.stderr, "warn\n");
  }]
];

const { dir, candidate } = buildRepo();
let failures = 0;
try {
  for (const [name, test] of tests) {
    try {
      test(dir, candidate);
      console.log(`ok   ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${name}\n     ${(error as Error).message.split("\n").join("\n     ")}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`check evidence: ${failures === 0 ? "PASS" : `FAIL (${failures} of ${tests.length})`}`);
process.exitCode = failures === 0 ? 0 : 1;
