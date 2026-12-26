// Focused tests for how declared-check evidence records the way a check
// ended.
//
// Invariant: a check's evidence reports `timedOut: true` only when its
// timeout fired, and its `exitStatus` reflects how it ended, whatever the
// size of its output.
//
// - A check that exits on its own records its own exit status, with
//   `timedOut: false`, even when it prints more than any in-memory buffer
//   TORTURE might use.
//
// Invariant: each stream's recorded output keeps at most the output limit
// of the check's own bytes: all of it when it fits, otherwise its first
// quarter and its last three quarters, joined by a marker giving the bytes
// omitted, the stream's real size and the bytes kept on each side. Cuts
// never split a UTF-8 character, so a failure summary printed at the end of
// a long log reaches the packet intact.
// - Recorded bytes that are not valid UTF-8 are refused as
//   `evidence-not-utf8`, never recorded as U+FFFD.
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
const HEAD_BYTES = 2000;
const TAIL_BYTES = 6000;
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

function omissionMarker(omitted: number, total: number, head: number, tail: number): string {
  return `\n...[omitted ${omitted} of ${total} bytes: kept the first ${head} and the last ${tail}]...\n`;
}

const MARKER_PATTERN = /\n\.\.\.\[omitted (\d+) of (\d+) bytes: kept the first (\d+) and the last (\d+)\]\.\.\.\n/;

// Compares recorded output without printing kilobytes of it on failure:
// reports the lengths and a short window around the first difference.
function assertOutput(actual: string, expected: string, label: string): void {
  if (actual === expected) {
    return;
  }
  let at = 0;
  while (at < actual.length && at < expected.length && actual[at] === expected[at]) {
    at += 1;
  }
  const window = (text: string): string => JSON.stringify(text.slice(Math.max(0, at - 20), at + 100));
  assert.fail(`${label}: lengths ${actual.length} and ${expected.length}, first difference at ${at}\n  actual   ${window(actual)}\n  expected ${window(expected)}`);
}

const tests: Array<[string, (dir: string, candidate: string) => void]> = [
  ["a passing check printing about 9 MB on stdout records exit 0, no timeout and its real size", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: `head -c ${LARGE_OUTPUT_BYTES} /dev/zero | tr '\\000' x` });
    assert.equal(evidence.exitStatus, 0);
    assert.equal(evidence.timedOut, false);
    assertOutput(
      evidence.stdout,
      `${"x".repeat(HEAD_BYTES)}${omissionMarker(LARGE_OUTPUT_BYTES - OUTPUT_LIMIT_BYTES, LARGE_OUTPUT_BYTES, HEAD_BYTES, TAIL_BYTES)}${"x".repeat(TAIL_BYTES)}`,
      "the bounded stdout keeps the first and last bytes around a marker giving the real size"
    );
    assert.equal(evidence.stderr, "");
  }],
  ["a passing check printing about 9 MB on stderr records exit 0, no timeout and its real size", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: `head -c ${LARGE_OUTPUT_BYTES} /dev/zero | tr '\\000' y >&2` });
    assert.equal(evidence.exitStatus, 0);
    assert.equal(evidence.timedOut, false);
    assertOutput(
      evidence.stderr,
      `${"y".repeat(HEAD_BYTES)}${omissionMarker(LARGE_OUTPUT_BYTES - OUTPUT_LIMIT_BYTES, LARGE_OUTPUT_BYTES, HEAD_BYTES, TAIL_BYTES)}${"y".repeat(TAIL_BYTES)}`,
      "the bounded stderr keeps the first and last bytes around a marker giving the real size"
    );
    assert.equal(evidence.stdout, "");
  }],
  ["a failing check printing about 9 MB keeps its own exit status", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: `head -c ${LARGE_OUTPUT_BYTES} /dev/zero | tr '\\000' x; exit 3` });
    assert.equal(evidence.exitStatus, 3);
    assert.equal(evidence.timedOut, false);
  }],
  ["a failing check keeps the summary it prints after a long passing log", (dir, candidate) => {
    // The 0.2.0 triage reproduction: 2000 passing lines, then the runner's
    // failure summary, then exit 1. Head-only output lost the summary.
    const evidence = runCheck(dir, candidate, {
      command: "i=1; while [ $i -le 2000 ]; do echo \"test $i ok\"; i=$((i+1)); done; echo 'SUMMARY 1 FAILED test 1717'; exit 1"
    });
    assert.equal(evidence.exitStatus, 1);
    assert.equal(evidence.timedOut, false);
    assert.ok(evidence.stdout.startsWith("test 1 ok\n"), "the bounded stdout keeps the start of the log");
    assert.ok(evidence.stdout.endsWith("test 2000 ok\nSUMMARY 1 FAILED test 1717\n"), `the bounded stdout must end with the summary, got ${JSON.stringify(evidence.stdout.slice(-60))}`);
    assert.match(evidence.stdout, MARKER_PATTERN);
  }],
  ["a check whose timeout fires after a long log keeps its last output and records the timeout", (dir, candidate) => {
    const evidence = runCheck(dir, candidate, { command: "head -c 20000 /dev/zero | tr '\\000' x; echo; echo still-running; sleep 5", timeoutMs: 1500 });
    assert.equal(evidence.exitStatus, 124);
    assert.equal(evidence.timedOut, true);
    assert.ok(evidence.stdout.endsWith("x\nstill-running\n"), `the bounded stdout must end with the last line before the timeout, got ${JSON.stringify(evidence.stdout.slice(-40))}`);
  }],
  ["output of exactly the limit is recorded whole, and one byte more omits one byte", (dir, candidate) => {
    const exact = runCheck(dir, candidate, { command: `head -c ${OUTPUT_LIMIT_BYTES} /dev/zero | tr '\\000' x` });
    assertOutput(exact.stdout, "x".repeat(OUTPUT_LIMIT_BYTES), "output of exactly the limit");
    const over = runCheck(dir, candidate, { command: `head -c ${OUTPUT_LIMIT_BYTES} /dev/zero | tr '\\000' x; printf z` });
    assertOutput(over.stdout, `${"x".repeat(HEAD_BYTES)}${omissionMarker(1, OUTPUT_LIMIT_BYTES + 1, HEAD_BYTES, TAIL_BYTES)}${"x".repeat(TAIL_BYTES - 1)}z`, "output one byte over the limit");
  }],
  ["cuts in multi-byte UTF-8 output fall between characters", (dir, candidate) => {
    // 4000 three-byte euro signs then "z": 12001 bytes. A cut at byte 2000
    // or at byte 6001 would land inside a character, so the head keeps 666
    // characters (1998 bytes) and the tail starts at the next character.
    const evidence = runCheck(dir, candidate, { command: "yes '\u20ac' | head -n 4000 | tr -d '\\n'; printf z" });
    assert.equal(evidence.exitStatus, 0);
    assert.ok(!evidence.stdout.includes("\ufffd"), "no character may be split into a replacement character");
    assertOutput(evidence.stdout, `${"\u20ac".repeat(666)}${omissionMarker(4005, 12001, 1998, 5998)}${"\u20ac".repeat(1999)}z`, "multi-byte output");
  }],
  ["output that is not UTF-8 is refused where it would be recorded, and only there", (dir, candidate) => {
    // Node writes the bytes itself, because `tr '\000' '\200'` depends on the
    // locale: under the check's LANG=C.UTF-8, macOS tr emitted 40000 bytes.
    const run = (script: string) => runDeclaredChecks({ repo: dir, candidate, checks: [{ command: `'${process.execPath}' -e "${script}"` }], outputLimitBytes: OUTPUT_LIMIT_BYTES });
    const invalidAt = (at: number) => `const b = Buffer.alloc(20000, 0x78); b[${at}] = 0xff; process.stdout.write(b)`;
    for (const [where, script] of [
      // Continuation bytes only: no cut can find a character boundary.
      ["everywhere", "process.stdout.write(Buffer.alloc(20000, 0x80))"],
      ["in the kept head", invalidAt(100)],
      ["in the kept tail", invalidAt(19999)]
    ] as const) {
      const refused = run(script);
      assert.equal(refused.ok, false, `invalid bytes ${where} must be refused`);
      assert.equal(refused.problem, "evidence-not-utf8");
      assert.deepEqual(refused.checkEvidence, []);
    }
    // Bytes in the omitted middle are not recorded, and the marker says so.
    const middle = run(invalidAt(10000));
    assert.ok(middle.ok, JSON.stringify(middle));
    assertOutput(middle.checkEvidence[0]?.stdout ?? "", `${"x".repeat(HEAD_BYTES)}${omissionMarker(20000 - OUTPUT_LIMIT_BYTES, 20000, HEAD_BYTES, TAIL_BYTES)}${"x".repeat(TAIL_BYTES)}`, "invalid bytes in the omitted middle");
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
  ["only a Claude cloud session forwards proxy and CA settings, and never a proxy login or a token", (dir, candidate) => {
    const saved = { ...process.env };
    const read = () => runCheck(dir, candidate, { command: "env" }).stdout;
    try {
      Object.assign(process.env, { HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://user:hunter2@127.0.0.1:9", NODE_EXTRA_CA_CERTS: "/ca.crt", GH_TOKEN: "canary-token" });
      delete process.env.CLAUDE_CODE_REMOTE;
      assert.doesNotMatch(read(), /_proxy=|NODE_EXTRA_CA_CERTS=|canary-token/i, "outside the cloud the environment is unchanged");
      process.env.CLAUDE_CODE_REMOTE = "true";
      const cloud = read();
      assert.match(cloud, /^HTTPS_PROXY=http:\/\/127\.0\.0\.1:9$/m);
      assert.match(cloud, /^NODE_EXTRA_CA_CERTS=\/ca\.crt$/m);
      assert.doesNotMatch(cloud, /hunter2|canary-token|CLAUDE_CODE_REMOTE/, "no proxy login, token or session variable reaches a check");
      for (const value of ["user:hunter2@127.0.0.1:9", "//user:hunter2@127.0.0.1:9", "http://hunter2@127.0.0.1:9"]) {
        process.env.HTTPS_PROXY = value;
        assert.doesNotMatch(read(), /hunter2/, `a login in ${value} must be withheld`);
      }
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
    }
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
