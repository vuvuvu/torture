// When a packet over its byte limit is refused.
//
// Invariant: a packet that is over the limit without any check results is
// refused before a declared check runs. Nothing else is refused early: the
// bound never exceeds the assembled packet, a packet at the limit is
// admitted, and one whose check evidence or timestamp takes it over is still
// refused by its exact size, after check processing. Both refusals are `packet-over-budget`, with
// no packet and no receipt, and their details differ. The limit never
// trims evidence, and an admitted packet is byte for byte what it was.
//
// Cases use prepare-only or a resolver that must not be reached. No reviewer
// is called. tests/run-stage-stops.ts covers `torture review`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assemblePacket, packetBytesLowerBound, refuseBeforeChecks, type PacketAssemblyInput } from "../src/core/build-packet.ts";
import { canonicalize } from "../src/core/canonical.ts";
import { validatePacket } from "../src/core/packet-schema.ts";
import type { CheckEvidence, ReviewPacket } from "../src/core/types.ts";
import { runCycle, type CycleOptions, type CycleOutcome } from "../src/run.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(path.join(tmpdir(), "torture-packet-budget-"));
const repo = path.join(work, "repo");
mkdirSync(repo);

const git = (...args: string[]): string => {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};
const commit = (files: Record<string, string | Buffer>, parent?: string): string => {
  if (parent !== undefined) git("checkout", "-q", "--detach", parent);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(repo, name), content);
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  return git("rev-parse", "HEAD");
};
const bytes = (text: string): number => Buffer.byteLength(text, "utf8");
const sha256 = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");

// Text whose canonical size is far from its length: quotes, backslashes,
// control characters, two-, three- and four-byte characters.
const AWKWARD = "\"q\" \\ \t\u0001\u007f \u00e9\u20ac\u{1F600}\ufffd\n";
const MALFORMED = Buffer.from([0x6f, 0x6b, 0x20, 0xff, 0x0a]);
git("init", "-q");
const base = commit({ "a.txt": "one\n", "stored.txt": MALFORMED });
const small = commit({ "a.txt": "two\n" }, base);
const large = commit({ "a.txt": "two\n", "large.txt": AWKWARD.repeat(8000) }, base);
const malformed = commit({ "a.txt": "two\n", "bad.txt": MALFORMED }, base);

let counter = 0;
interface Result { outcome: CycleOutcome; ran: boolean; files: string[] }
/** One cycle with a check that leaves a marker, then runs `command`. */
function cycle(candidate: string, command: string, options: Partial<CycleOptions> = {}, intent: Record<string, unknown> = {}): Result {
  counter += 1;
  const marker = path.join(work, `ran-${String(counter).padStart(4, "0")}`);
  const outDir = path.join(work, `out-${String(counter).padStart(4, "0")}`);
  git("checkout", "-q", "--detach", candidate);
  const outcome = runCycle({
    // Through JSON, as the CLI reads it: a snapshot intent has no `base` key.
    intent: JSON.parse(JSON.stringify({
      intentVersion: "2", repo, base, candidate, mission: "Change a.txt to two.", acceptanceCriteria: ["a.txt reads two"],
      intentSource: "harness", workerClaims: ["Changed a.txt"], checks: [{ command: `printf ran > '${marker}'; ${command}` }], ...intent
    })),
    prepareOnly: true, outDir, now: () => "2026-01-01T00:00:00.000Z", ...options
  });
  return { outcome, ran: existsSync(marker), files: existsSync(outDir) ? readdirSync(outDir, { recursive: true, encoding: "utf8" }) : [] };
}

const EARLY = /^packet would be at least (\d+) canonical bytes without any check results; the limit is (\d+)\. No check was run\./;
const EXACT = /^packet is (\d+) canonical bytes; the limit is (\d+)\./;
function refused({ outcome, files, ran }: Result, detail: RegExp): number {
  assert.equal(outcome.problem, "packet-over-budget", JSON.stringify(outcome));
  assert.match(String(outcome.detail), detail);
  assert.equal(outcome.route, null);
  assert.equal(outcome.reviewerInvocation, "not-invoked");
  assert.equal(outcome.prepared, false);
  assert.equal(outcome.packetPath, undefined);
  assert.equal(outcome.receipt, undefined);
  // After the checks, what they returned is kept, and only that.
  assert.deepEqual(files.filter((name) => !name.startsWith("capture-")), [], "no packet or receipt was written");
  assert.equal(files.length > 0, ran, "a capture exists exactly when a check ran");
  return Number(detail.exec(String(outcome.detail))![1]);
}

const check = (stdout: string): CheckEvidence => ({ command: "true", commit: "c".repeat(40), cwd: "/tmp/x", exitStatus: 0, timedOut: false, durationMs: 1, stdout, stderr: "" });
const assembly = (text: string, checkEvidence: CheckEvidence[], maxPacketBytes = 10_000_000): PacketAssemblyInput => ({
  subject: {
    repo: `/r/${text}`, base: "b".repeat(40), candidate: "c".repeat(40), mission: `m${text}`, acceptanceCriteria: [`a${text}`, text], intentSource: "harness",
    callerRequest: text, workerClaims: [text], knownRisks: [text], omittedEvidence: [text]
  },
  evidence: {
    candidateTree: "d".repeat(40), diff: text, diffStat: text, changedFiles: [text], checkEvidence,
    supportingContents: [{ path: text, selection: { kind: "full-file" }, content: text, includedContentSha256: sha256(text) }]
  },
  maxPacketBytes, createdAt: "2026-01-01T00:00:00.000Z"
});

const cases: Record<string, () => void> = {
  "the bound is the packet less its check evidence and timestamp, to the byte": () => {
    // A lone surrogate cannot come from strict UTF-8 evidence but can come
    // from caller text, so the arithmetic must hold for it too.
    for (const text of ["x", "plain ascii", "\"\\\n\t\u0000\u001f", "\u00e9\u20ac\u{1F600}\ufffd\u2028", "\ud800", AWKWARD.repeat(50)]) {
      for (const evidence of [[], [check("")], [check(text), check(text)]]) {
        const input = assembly(text, evidence);
        const built = assemblePacket(input);
        const size = built.ok ? built.packet.packetBytes : assert.fail(JSON.stringify(built));
        const bound = packetBytesLowerBound(input);
        assert.equal(size - bound, bytes(canonicalize(evidence)) - bytes("[]") + bytes(canonicalize(input.createdAt)) - bytes("\"\""), JSON.stringify(text));
        assert.ok(bound <= size);
      }
    }
  },

  "the bound counts canonical bytes, not characters or raw bytes": () => {
    const [plain, awkward] = ["x".repeat(AWKWARD.length), AWKWARD].map((diff) => {
      const input = assembly("t", []);
      return packetBytesLowerBound({ ...input, evidence: { ...input.evidence, diff } });
    });
    assert.equal(awkward! - plain!, bytes(JSON.stringify(AWKWARD)) - bytes(JSON.stringify("x".repeat(AWKWARD.length))));
    assert.ok(awkward! - plain! > bytes(AWKWARD) - AWKWARD.length, "escapes count as well as multi-byte characters");
  },

  "only a bound over the limit is refused; the limit itself is not": () => {
    // Limits of one width, because the packet records its own limit.
    const probe = assembly("t", [], 9999);
    const bound = packetBytesLowerBound(probe);
    assert.ok(bound >= 1000 && bound < 9999, String(bound));
    assert.equal(refuseBeforeChecks({ ...probe, maxPacketBytes: bound }), null);
    assert.match(String(refuseBeforeChecks({ ...probe, maxPacketBytes: bound - 1 })?.detail), EARLY);
    // With no check evidence at all, the exact size is still over that limit,
    // by the timestamp alone: an exact refusal does not show that a check ran.
    const unchecked = assemblePacket({ ...probe, maxPacketBytes: bound });
    assert.ok(!unchecked.ok && unchecked.problem === "packet-over-budget");
    assert.equal(unchecked.packetBytes, bound + probe.createdAt.length);
    assert.match(unchecked.detail, EXACT);
    // An unusable limit keeps its own problem, from the exact decision.
    for (const unusable of [0, -5, Number.NaN, 1.5]) {
      assert.equal(refuseBeforeChecks({ ...probe, maxPacketBytes: unusable }), null);
      const built = assemblePacket({ ...probe, maxPacketBytes: unusable });
      assert.ok(!built.ok && built.problem === "invalid-budget-limit");
    }
    // The exact decision still admits a packet of exactly the limit.
    const full = assembly("t", [check("out")], 9999);
    const built = assemblePacket(full);
    const size = built.ok ? built.packet.packetBytes : 0;
    assert.equal(assemblePacket({ ...full, maxPacketBytes: size }).ok, true);
    assert.equal(assemblePacket({ ...full, maxPacketBytes: size - 1 }).ok, false);
  },

  "frozen packets from earlier kernels reassemble to the same bytes": () => {
    let compared = 0;
    for (const name of ["v1.4/approved", "v1.5/snapshot-missing-location", "v1.6/change-omitted-codex", "v1.6/snapshot-model-requested"]) {
      const frozen = JSON.parse(readFileSync(path.join(root, "fixtures", "receipt-compat", name, "packet.json"), "utf8")) as ReviewPacket;
      const built = assemblePacket({ subject: frozen, evidence: frozen, maxPacketBytes: frozen.maxPacketBytes, createdAt: frozen.createdAt } as PacketAssemblyInput);
      assert.ok(built.ok, `${name}: ${JSON.stringify(built)}`);
      assert.equal(canonicalize(built.packet), canonicalize(frozen), name);
      assert.ok(packetBytesLowerBound({ subject: frozen, evidence: frozen, maxPacketBytes: frozen.maxPacketBytes }) < frozen.packetBytes, name);
      compared += 1;
    }
    assert.equal(compared, 4);
  },

  "a diff over the limit is refused before its check runs, live and prepare-only": () => {
    const prepared = cycle(large, "true");
    assert.ok(refused(prepared, EARLY) > 180_000);
    assert.equal(prepared.ran, false);
    const live = cycle(large, "true", {
      prepareOnly: false, reviewerName: "stub",
      resolveRuntime: () => {
        const probe = { runtime: "stub", binaryPath: "stub", version: "0", authenticated: true, admitted: true, warnings: [], errors: [] };
        const never = () => { throw new Error("the critic must not be reached"); };
        return { ok: true, probes: [probe], runtime: { name: "stub", probe: () => probe, isolationEvidence: never, buildInvocation: never, invoke: never, extractJudgment: never } };
      }
    });
    refused(live, EARLY);
    assert.equal(live.ran, false);
  },

  "a supporting file counts too, and a limit it fits is not refused": () => {
    git("checkout", "-q", "--detach", large);
    const next = commit({ "a.txt": "three\n" }, large);
    const pick = { base: large, supportingFiles: [{ path: "large.txt" }] };
    const over = cycle(next, "true", {}, pick);
    refused(over, EARLY);
    assert.equal(over.ran, false);
    const fits = cycle(next, "true", { maxPacketBytes: 1_000_000 }, pick);
    assert.equal(fits.outcome.prepared, true, JSON.stringify(fits.outcome));
    assert.equal(fits.ran, true);
    assert.equal(cycle(next, "true", {}, { base: large }).outcome.prepared, true, "the unselected file does not count");
  },

  "at the bound the checks run and the exact size decides; one byte under, they do not": () => {
    // Every run's marker path has the same length, so the bound is the same.
    const bound = refused(cycle(small, "true", { maxPacketBytes: 1000 }), EARLY);
    assert.ok(bound > 1000 && bound < 9999, String(bound));
    const under = cycle(small, "true", { maxPacketBytes: bound - 1 });
    assert.equal(refused(under, EARLY), bound);
    assert.equal(under.ran, false);
    const at = cycle(small, "true", { maxPacketBytes: bound });
    assert.ok(refused(at, EXACT) > bound);
    assert.equal(at.ran, true);
  },

  "check output that pushes a packet over is refused by its exact size, after the check": () => {
    const noisy = cycle(small, "awk 'BEGIN { for (i = 0; i < 400; i++) print \"0123456789\" }'", { maxPacketBytes: 5000 });
    assert.ok(refused(noisy, EXACT) > 5000);
    assert.equal(noisy.ran, true);
    const quiet = cycle(small, "true", { maxPacketBytes: 5000 });
    assert.equal(quiet.outcome.prepared, true, JSON.stringify(quiet.outcome));
  },

  "an admitted packet is valid and holds the evidence whole": () => {
    const { outcome, ran } = cycle(large, "cat a.txt", { maxPacketBytes: 1_000_000 });
    assert.equal(outcome.prepared, true, JSON.stringify(outcome));
    assert.equal(ran, true);
    const packet = JSON.parse(readFileSync(outcome.packetPath!, "utf8")) as ReviewPacket;
    assert.deepEqual(validatePacket(packet), []);
    assert.equal(packet.diff!.split("\n").filter((line) => line.startsWith("+\"q\"")).length, 8000, "no line was trimmed");
    assert.equal(packet.checkEvidence[0]!.stdout, "two\n");
  },

  "evidence that is not UTF-8 keeps its own refusal, whatever the limit": () => {
    for (const [candidate, supportingFiles, problem] of [[malformed, [], "evidence-not-utf8"], [small, [{ path: "stored.txt" }], "supporting-content"]] as const) {
      const stopped = cycle(candidate, "true", { maxPacketBytes: 1 }, { supportingFiles });
      assert.equal(stopped.outcome.problem, problem, JSON.stringify(stopped.outcome));
      assert.equal(stopped.ran, false);
      assert.deepEqual(stopped.files, []);
    }
  },

  "a snapshot is held to 180000 before its checks, even with a higher limit": () => {
    const tree = git("rev-parse", `${large}^{tree}`);
    const snapshot = (name: string, content: Buffer, startLine?: number, endLine?: number) => ({
      intentVersion: "3", base: undefined, workerClaims: [],
      snapshot: {
        repository: "fixture", commit: large, tree, requiredByCriterion: [[name]],
        claims: [{ speaker: "fixture", path: name, line: 1, quote: "q", qualifications: "none", criterion: 0 }],
        files: [{ path: name, commit: large, blob: git("rev-parse", `${large}:${name}`), includedContentSha256: sha256(content), ...(startLine === undefined ? {} : { startLine, endLine }) }]
      }
    });
    const run = (intent: Record<string, unknown>, maxPacketBytes: number) => cycle(large, "true", { maxPacketBytes }, intent);
    const whole = Buffer.from(AWKWARD.repeat(8000), "utf8");
    const over = run(snapshot("large.txt", whole), 1_000_000);
    assert.ok(refused(over, EARLY) > 180_000);
    assert.match(String(over.outcome.detail), /the limit is 180000\. No check was run\. Snapshot not admitted\.$/);
    assert.equal(over.ran, false);
    const excerpt = Buffer.from(whole.toString("utf8").split("\n").slice(0, 3).join("\n"), "utf8");
    const fits = run(snapshot("large.txt", excerpt, 1, 3), 1_000_000);
    assert.equal(fits.outcome.prepared, true, JSON.stringify(fits.outcome));
    assert.equal(fits.ran, true);
    assert.equal((JSON.parse(readFileSync(fits.outcome.packetPath!, "utf8")) as ReviewPacket).maxPacketBytes, 180_000);
    const lower = run(snapshot("large.txt", excerpt, 1, 3), 500);
    refused(lower, EARLY);
    assert.match(String(lower.outcome.detail), /the limit is 500\./);
    assert.equal(lower.ran, false);
    const unreadable = run(snapshot("stored.txt", MALFORMED), 1);
    assert.equal(unreadable.outcome.problem, "unsafe-or-non-utf8-blob", JSON.stringify(unreadable.outcome));
    assert.equal(unreadable.ran, false);
  },

  "torture run --prepare-only refuses early from the command line": () => {
    git("checkout", "-q", "--detach", large);
    const marker = path.join(work, "cli-ran");
    const file = path.join(work, "cli-intent.json");
    writeFileSync(file, JSON.stringify({
      intentVersion: "2", repo, base, candidate: large, mission: "Change a.txt to two.", acceptanceCriteria: ["a.txt reads two"],
      intentSource: "harness", workerClaims: ["Changed a.txt"], checks: [{ command: `printf ran > '${marker}'` }]
    }));
    const cli = (...extra: string[]) => {
      const done = spawnSync(process.execPath, [path.join(root, "src", "cli.ts"), "run", "--intent", file, "--prepare-only", "--out", path.join(work, "cli-out"), ...extra], { encoding: "utf8" });
      return { status: done.status, result: JSON.parse(done.stdout) };
    };
    const over = cli();
    assert.equal(over.status, 21);
    assert.equal(over.result.problem, "packet-over-budget");
    assert.match(over.result.detail, EARLY);
    assert.equal(existsSync(marker), false);
    const raised = cli("--max-packet-bytes", "1000000");
    assert.equal(raised.status, 0, JSON.stringify(raised.result));
    assert.equal(existsSync(marker), true);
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
      console.log(`not ok - ${name}\n  ${error instanceof Error ? error.message.slice(0, 1500).split("\n").join("\n  ") : String(error)}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${Object.keys(cases).length - failures}/${Object.keys(cases).length} packet budget cases passed`);
if (failures > 0) process.exitCode = 1;
