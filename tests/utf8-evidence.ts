// Focused tests for how evidence bytes reach the packet as text.
//
// Invariant: every packet text field read from the subject (diff, diffStat,
// changedFiles, supporting content) or from a declared check (stdout,
// stderr) is exactly the bytes Git or the check produced, decoded as UTF-8
// without loss; long check output is cut and marked, never altered. When those bytes are not valid UTF-8, the
// cycle stops as an operational failure that names the field. It does not
// write a packet in which U+FFFD replacement characters stand in for bytes
// the subject never contained.
//
// - A diff that carries malformed UTF-8 (a text file, by Git's NUL rule)
//   stops with `evidence-not-utf8`, before declared checks run, with no
//   packet and no receipt.
// - A supporting file whose bytes are malformed UTF-8 stops with
//   `supporting-content`, its detail naming the path and `content-not-utf8`.
// - A check whose recorded stdout or stderr is malformed UTF-8 stops with
//   `evidence-not-utf8`, its detail naming the stream, the command and how
//   the check ended. No later check runs, and there is no packet or receipt.
//   tests/check-evidence.ts covers output over the limit.
// - A snapshot file is refused for malformed bytes, not for a real U+FFFD.
// - Valid text is unchanged byte for byte: a leading BOM, CRLF line breaks,
//   characters outside the BMP and a U+FFFD the file really contains all
//   survive, and includedContentSha256 equals the SHA-256 of the file's raw
//   bytes.
// - A file Git classifies as binary (it contains NUL) is still represented
//   the Git-native way, as a "Binary files ... differ" line.
//
// The fixture bytes are inert data in a temporary repository. Only `printf`
// checks run; no fixture content is executed. No reviewer is
// involved: the live-path cases use prepare-only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader, readSnapshotEvidence } from "../src/adapters/git-snapshot-reader.ts";
import type { EvidenceOutcome } from "../src/ports/snapshot-reader.ts";
import { runCycle } from "../src/run.ts";

const work = mkdtempSync(path.join(tmpdir(), "torture-utf8-evidence-"));
const dir = path.join(work, "repo");
mkdirSync(dir);

function git(args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function gitBytes(args: string[]): Buffer {
  const result = spawnSync("git", args, { cwd: dir, encoding: null });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr?.toString()}`);
  return result.stdout;
}

function commit(parent: string | null, files: Record<string, Buffer | string>, message: string): string {
  if (parent !== null) git(["checkout", "-q", "--detach", parent]);
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), bytes);
  }
  git(["add", "-A"]);
  git(["-c", "user.email=torture@scenario", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message]);
  return git(["rev-parse", "HEAD"]);
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

// Malformed UTF-8 with no NUL byte, so Git treats it as text and puts the
// bytes in the patch: a lone 0xFF, a truncated two-byte sequence and an
// overlong encoding of "/".
const MALFORMED = Buffer.from([0x6f, 0x6b, 0x20, 0xff, 0x20, 0xc3, 0x28, 0x20, 0xc0, 0xaf, 0x0a]);
// Valid text that a lossy or BOM-stripping decode would change: a BOM,
// CRLF breaks, a real U+FFFD and a character outside the BMP.
const VALID_TEXT = Buffer.from("﻿first line\r\nreal replacement � here\r\nface \u{1F600}\n", "utf8");
const BINARY = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x00, 0x80]);

git(["init", "-q"]);
const base = commit(null, { "a.txt": "one\n", "bin.dat": BINARY }, "base");
// A malformed file that exists in the base, so a candidate that leaves it
// unchanged can still select it as supporting content.
const baseWithMalformed = commit(base, { "stored.txt": MALFORMED }, "base with malformed stored file");
const validCandidate = commit(base, { "a.txt": "two\n", "text.txt": VALID_TEXT, "bin.dat": Buffer.concat([BINARY, BINARY]) }, "valid text and binary");
const malformedDiffCandidate = commit(base, { "a.txt": "two\n", "bad.txt": MALFORMED }, "malformed text in diff");
const malformedSupportCandidate = commit(baseWithMalformed, { "a.txt": "two\n" }, "valid diff, malformed supporting file");

// Git repeats the enclosing line in a hunk header, cut to 80 bytes. This one
// is longer and made of three-byte characters, so the cut lands inside one.
const longLineFile = (last: string): string => `f${"\u20ac".repeat(60)}\n${"  l\n".repeat(10)}  ${last}\n`;
const longLineBase = commit(base, { "long.txt": longLineFile("one") }, "long line base");
const longLineCandidate = commit(longLineBase, { "long.txt": longLineFile("two") }, "long line candidate");

const reader = createGitSnapshotReader();
let markerCount = 0;
function marker(): { path: string; command: string } {
  markerCount += 1;
  const file = path.join(work, `marker-${markerCount}`);
  return { path: file, command: `printf ran > '${file}'` };
}

function readEvidence(b: string, candidate: string, supportingFiles: { path: string; startLine?: number; endLine?: number }[] = []): { outcome: EvidenceOutcome; ran: boolean } {
  const check = marker();
  const outcome = reader.readEvidence({ repo: dir, base: b, candidate, checks: [{ command: check.command }], supportingFiles });
  return { outcome, ran: existsSync(check.path) };
}

const intent = {
  intentVersion: "2",
  repo: dir,
  mission: "Change a.txt to two.",
  acceptanceCriteria: ["a.txt reads two"],
  intentSource: "verbatim-request",
  callerRequest: "Change a.txt to two.",
  workerClaims: ["Changed a.txt"],
  supportingFiles: [],
  knownRisks: [],
  omittedEvidence: []
};

let runCounter = 0;
function prepareOnly(b: string, candidate: string, supportingFiles: { path: string }[] = [], firstChecks: { command: string }[] = []) {
  runCounter += 1;
  git(["checkout", "-q", "--detach", candidate]);
  const check = marker();
  const outcome = runCycle({
    intent: { ...intent, base: b, candidate, checks: [...firstChecks, { command: check.command }], supportingFiles },
    prepareOnly: true,
    snapshotReader: reader,
    artifactStore: createFsArtifactStore({ baseDir: path.join(work, `runs-${runCounter}`) })
  });
  return { outcome, ran: existsSync(check.path) };
}

const cases: Record<string, () => void> = {
  "the fixture: Git emits malformed bytes as text and a lossy decode cannot round-trip them": () => {
    const raw = gitBytes(["diff", "--no-color", base, malformedDiffCandidate]);
    assert.ok(raw.includes(MALFORMED), "Git puts the malformed bytes in the patch as text");
    assert.doesNotMatch(raw.toString("latin1"), /^Binary files/m, "Git does not classify the file as binary");
    const lossy = raw.toString("utf8");
    assert.ok(lossy.includes("�"), "a lossy decode inserts U+FFFD");
    assert.notDeepEqual(Buffer.from(lossy, "utf8"), raw, "the lossy text is not the subject's bytes");
  },

  "a diff with malformed UTF-8 is refused before checks, naming the field": () => {
    const { outcome, ran } = readEvidence(base, malformedDiffCandidate);
    assert.equal(outcome.ok, false, "malformed diff bytes must not become evidence");
    assert.ok(!outcome.ok);
    assert.equal(outcome.problem, "evidence-not-utf8");
    assert.match(outcome.detail ?? "", /^diff: /, "the detail names the diff");
    assert.equal(ran, false, "declared checks do not run");
  },

  "a malformed supporting file is refused before checks, naming the path": () => {
    for (const selection of [{ path: "stored.txt" }, { path: "stored.txt", startLine: 1, endLine: 1 }]) {
      const { outcome, ran } = readEvidence(baseWithMalformed, malformedSupportCandidate, [selection]);
      assert.equal(outcome.ok, false, `${JSON.stringify(selection)}: malformed content must not become evidence`);
      assert.ok(!outcome.ok);
      assert.equal(outcome.problem, "supporting-content");
      assert.match(outcome.detail ?? "", /^stored\.txt: content-not-utf8/);
      assert.equal(ran, false, "declared checks do not run");
    }
  },

  "the same valid diff still reads when the malformed file is not selected": () => {
    const { outcome, ran } = readEvidence(baseWithMalformed, malformedSupportCandidate);
    assert.ok(outcome.ok, JSON.stringify(outcome));
    assert.deepEqual(outcome.evidence.changedFiles, ["a.txt"]);
    assert.equal(ran, true, "declared checks run");
  },

  "valid text, BOM, CRLF, a real U+FFFD and binary files are recorded exactly": () => {
    const { outcome, ran } = readEvidence(base, validCandidate, [{ path: "text.txt" }, { path: "text.txt", startLine: 2, endLine: 2 }]);
    assert.ok(outcome.ok, JSON.stringify(outcome));
    assert.equal(ran, true, "declared checks run");
    const { diff, diffStat, supportingContents } = outcome.evidence;
    const rawDiff = gitBytes(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--submodule=short", "--unified=3", base, validCandidate]);
    assert.deepEqual(Buffer.from(diff, "utf8"), rawDiff, "the diff is Git's bytes exactly");
    assert.match(diff, /^Binary files a\/bin\.dat and b\/bin\.dat differ$/m, "binary content keeps Git's native representation");
    assert.ok(diff.includes("+﻿first line\r\n"), "the BOM and CRLF survive in the diff");
    assert.ok(diff.includes("real replacement � here"), "a real U+FFFD survives in the diff");
    assert.match(diffStat, /text\.txt/);
    const [whole, range] = supportingContents;
    assert.deepEqual(Buffer.from(whole?.content ?? "", "utf8"), VALID_TEXT, "full-file content is the file's bytes, BOM included");
    assert.equal(whole?.includedContentSha256, sha256(VALID_TEXT), "the content hash is the SHA-256 of the raw bytes");
    assert.equal(range?.content, "real replacement � here\r");
  },

  "a live cycle with a malformed diff writes no packet and no receipt": () => {
    const { outcome, ran } = prepareOnly(base, malformedDiffCandidate);
    assert.equal(outcome.route, null);
    assert.equal(outcome.problem, "evidence-not-utf8", JSON.stringify(outcome));
    assert.equal(outcome.exitCode, 21);
    assert.equal(outcome.prepared, false);
    assert.equal(outcome.packetPath, undefined, "no packet is written");
    assert.equal(outcome.packetSha256, undefined, "no packet identity is reported");
    assert.equal(outcome.receipt, undefined, "no receipt is written");
    assert.equal(outcome.receiptPath, undefined);
    assert.equal(ran, false, "declared checks do not run");
  },

  "a live cycle with valid text writes a packet whose diff is Git's bytes": () => {
    const { outcome, ran } = prepareOnly(base, validCandidate, [{ path: "text.txt" }]);
    assert.equal(outcome.problem, undefined, JSON.stringify(outcome));
    assert.equal(outcome.prepared, true);
    assert.equal(ran, true, "declared checks run");
    const packet = JSON.parse(readFileSync(outcome.packetPath as string, "utf8"));
    const direct = readEvidence(base, validCandidate);
    assert.ok(direct.outcome.ok, JSON.stringify(direct.outcome));
    assert.equal(packet.diff, direct.outcome.evidence.diff, "the persisted diff is the evidence read, unchanged");
    assert.equal(packet.supportingContents[0].includedContentSha256, sha256(VALID_TEXT));
    assert.ok(packet.supportingContents[0].content.startsWith("﻿"), "the BOM reaches the persisted packet");
  },

  "a hunk header Git cuts inside a long multi-byte line is still valid text": () => {
    const { outcome } = readEvidence(longLineBase, longLineCandidate);
    assert.ok(outcome.ok, JSON.stringify(outcome));
    assert.match(outcome.evidence.diff, /^@@ .* @@ f\u20ac+$/m);
  },

  "a check whose output is malformed UTF-8 stops the cycle, naming the stream, with no packet": () => {
    for (const [stream, redirect] of [["stdout", ""], ["stderr", " >&2"]] as const) {
      const command = `printf 'ok \\377\\n'${redirect}; exit 3`;
      const { outcome, ran } = prepareOnly(base, validCandidate, [], [{ command }]);
      assert.equal(outcome.problem, "evidence-not-utf8", `${stream}: ${JSON.stringify(outcome)}`);
      const detail = String(outcome.detail);
      assert.ok(detail.startsWith(`check ${stream}: `), detail);
      assert.ok(detail.includes("ended with status 3") && detail.endsWith(command), detail);
      assert.equal(outcome.route, null, "an operational failure has no route");
      assert.equal(outcome.exitCode, 21);
      assert.equal(outcome.prepared, false);
      assert.equal(outcome.packetPath, undefined, "no packet is written");
      assert.equal(outcome.receipt, undefined, "no receipt is written");
      assert.equal(ran, false, "no later check runs");
    }
  },

  "valid check output reaches the persisted packet exactly": () => {
    // The check prints the committed file, so its stdout is VALID_TEXT.
    const { outcome } = prepareOnly(base, validCandidate, [], [{ command: "cat text.txt; cat text.txt >&2" }]);
    assert.equal(outcome.prepared, true, JSON.stringify(outcome));
    const [check] = JSON.parse(readFileSync(outcome.packetPath as string, "utf8")).checkEvidence;
    assert.deepEqual(Buffer.from(check.stdout, "utf8"), VALID_TEXT);
    assert.deepEqual(Buffer.from(check.stderr, "utf8"), VALID_TEXT);
  },

  "a snapshot file with a real U+FFFD is read, and one with malformed bytes is refused": () => {
    const read = (commitId: string, name: string, bytes: Buffer) => {
      const check = marker();
      const outcome = readSnapshotEvidence(dir, {
        repository: "fixture",
        commit: commitId,
        tree: git(["rev-parse", `${commitId}^{tree}`]),
        files: [{ path: name, commit: commitId, blob: git(["rev-parse", `${commitId}:${name}`]), includedContentSha256: sha256(bytes) }],
        requiredByCriterion: [[name]],
        claims: []
      }, [{ command: check.command }]);
      return { outcome, ran: existsSync(check.path) };
    };
    const valid = read(validCandidate, "text.txt", VALID_TEXT);
    assert.ok(valid.outcome.ok, JSON.stringify(valid.outcome));
    assert.deepEqual(Buffer.from(valid.outcome.evidence.supportingContents[0]?.content ?? "", "utf8"), VALID_TEXT);
    const malformed = read(baseWithMalformed, "stored.txt", MALFORMED);
    assert.deepEqual(malformed.outcome, { ok: false, problem: "unsafe-or-non-utf8-blob", detail: "stored.txt" });
    assert.equal(malformed.ran, false, "declared checks do not run");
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
      console.log(`not ok - ${name}\n  ${error instanceof Error ? error.message.split("\n").join("\n  ") : String(error)}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${Object.keys(cases).length - failures}/${Object.keys(cases).length} utf8 evidence cases passed`);
if (failures > 0) process.exitCode = 1;
