// Opt-in packet inspection: the pause after the packet is persisted and
// before the critic. Real Git fixture, stub reviewer runtime, no live critic.
// Pins: zero critic invocations on every refusal, one on exact acceptance,
// a fresh per-attempt challenge, a monotonic deadline that a blocking
// callback cannot beat, persisted-packet revalidation, and an unchanged
// default flow. The CLI part drives runReviewCommand with a fake core.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { canonicalize, sha256Hex } from "../src/core/canonical.ts";
import type { CriticJudgment, ReviewIntent, ReviewPacket } from "../src/core/types.ts";
import type { CriticRequest, ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";
import { runGit } from "../src/prepare-subject.ts";
import { review } from "../src/review.ts";
import { parseReviewArgs, runReviewCommand } from "../src/review-cli.ts";
import type { PacketInspectionRequest, ReviewDependencies, ReviewOutcome, ReviewRequest, ReviewScope } from "../src/review-types.ts";
import { runCycle, runCycleWithPacketInspection } from "../src/run.ts";
import { verifyReceipt } from "../src/verify.ts";
import { validateJudgment } from "../src/core/validate-judgment.ts";
import { assemblePacket } from "../src/core/build-packet.ts";

const work = mkdtempSync(path.join(tmpdir(), "torture-packet-inspection-"));
const source = path.join(work, "source");
const outDir = path.join(work, "artifacts");
mkdirSync(source);
const git = (cwd: string, ...args: string[]) => runGit(cwd, args, undefined, { scope: "source" }).toString().trim();
const file = (name: string, contents: string) => writeFileSync(path.join(source, name), contents);
const json = (filename: string): any => JSON.parse(readFileSync(filename, "utf8"));
const commit = (message: string) => {
  git(source, "add", "-A");
  git(source, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", message);
  return git(source, "rev-parse", "HEAD");
};
git(source, "init", "-q");
file("a.txt", "base\n");
const base = commit("base");
file("a.txt", "candidate\n");
commit("candidate");

const input = {
  mission: "Update a.txt to the candidate content.", acceptanceCriteria: ["a.txt contains candidate"],
  intentSource: "harness", workerClaims: ["I changed a.txt to candidate"],
  checks: [{ command: "test \"$(cat a.txt)\" = candidate" }]
};
const request: ReviewRequest = { source, base, reviewer: "stub", input, outDir };

let invocations = 0;
let criticSaw: string | undefined;

function judgment(req: CriticRequest): CriticJudgment {
  const packet = json(req.packetPath) as ReviewPacket;
  criticSaw = packet.packetSha256;
  return {
    packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: "APPROVED", findings: [],
    evidenceChecked: packet.checkEvidence.map((entry) => ({ label: entry.command, result: entry.exitStatus === 0 ? "PASS" : "FAIL", notes: `exit ${entry.exitStatus}` })),
    unsupportedOrAmbiguousClaims: [],
    obligationVerdicts: [
      ...packet.acceptanceCriteria.map((_entry, index) => ({ obligation: "criterion" as const, index, result: "PASS" as const, evidence: "a.txt:1" })),
      ...(packet.snapshot?.claims ?? packet.workerClaims).map((_entry, index) => ({ obligation: "claim" as const, index, result: "PASS" as const, evidence: "a.txt:1" }))
    ],
    criticRouting: { returnTo: "Landing", reason: "Fixture route." }
  };
}

const stub: ReviewerRuntimePort = {
  name: "stub",
  probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] }),
  isolationEvidence: () => ({ contractVersion: "stub-isolation-v1", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
  buildInvocation: (req) => ({ command: "stub", args: [req.promptText], cwd: req.scratchDir, promptArgIndex: 0, effectiveSchema: req.schemaContent }),
  invoke: () => {
    invocations += 1;
    return { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" };
  },
  extractJudgment: (_result, req) => ({ judgment: judgment(req), outputBounded: "", usage: null })
};
const resolveRuntime = () => ({ ok: true as const, runtime: stub, probes: [stub.probe()] });

const deps: ReviewDependencies = {
  doctor: () => ({ exitCode: 0, result: { ready: true } }),
  acceptScope: () => true,
  cycle: (options) => runCycle({ ...options, resolveRuntime }),
  inspectedCycle: (options, inspect) => runCycleWithPacketInspection({ ...options, resolveRuntime }, inspect)
};

async function gated(inspectPacket: ReviewDependencies["inspectPacket"], overrides: Partial<ReviewRequest> = {}, extra: ReviewDependencies = {}): Promise<ReviewOutcome> {
  invocations = 0;
  criticSaw = undefined;
  return review({ ...request, ...overrides }, { ...deps, inspectPacket, ...extra });
}
const echo = (req: PacketInspectionRequest) => ({ challenge: req.challenge, packetSha256: req.packetSha256 });
const inspection = (outcome: ReviewOutcome): any => outcome.result.packetInspection;

/** A refusal: exact exit and problem, no critic, no route or receipt, packet kept and unchanged. */
function refused(outcome: ReviewOutcome, exitCode: number, problem: string, state: string): void {
  const record = inspection(outcome);
  assert.equal(outcome.exitCode, exitCode, JSON.stringify(outcome.result));
  assert.equal(outcome.result.problem, problem);
  assert.equal(record.state, state);
  assert.equal(invocations, 0);
  assert.equal((outcome.result.invocation as any).state, "not-invoked");
  assert.equal(outcome.result.route, null);
  assert.equal((outcome.result.artifacts as any).receipt, undefined);
  assert.equal(outcome.result.stages && (outcome.result.stages as any).run.receiptPath, undefined);
  assert.equal(existsSync(record.packetPath), true);
  if (problem !== "packet-changed-during-inspection") assert.equal(json(record.packetPath).packetSha256, record.packetSha256);
}

let completed = 0;
async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  await body(); completed += 1; console.log(`ok ${completed} - ${name}`);
}

class Capture extends Writable {
  text = "";
  onWrite?: (chunk: string) => void;
  override _write(chunk: Buffer | string, _encoding: BufferEncoding, done: () => void): void {
    this.text += chunk.toString();
    this.onWrite?.(chunk.toString());
    done();
  }
}

try {
  await test("snapshot: pinned evidence, no diff, mandatory exact inspection and verified stub receipt", async () => {
    const candidate = git(source, "rev-parse", "HEAD");
    const snapshot = {
      repository: "fixture", commit: candidate, tree: git(source, "rev-parse", "HEAD^{tree}"),
      claims: [{ speaker: "fixture", path: "a.txt", line: 1, quote: "candidate", qualifications: "one line", criterion: 0 }],
      requiredByCriterion: [["a.txt"]],
      files: [{ path: "a.txt", startLine: 1, endLine: 1, commit: candidate, blob: git(source, "rev-parse", "HEAD:a.txt"), includedContentSha256: sha256Hex("candidate") }]
    };
    const semantic = { ...input, mission: "Check the existing statement", workerClaims: [], snapshot };
    const options = { base: undefined, input: semantic };
    const intent = { ...semantic, intentVersion: "3", repo: source, candidate };
    const prepared = runCycle({ intent, outDir, prepareOnly: true, resolveRuntime: () => { throw Error("unexpected resolution"); } });
    assert.equal(prepared.prepared, true, JSON.stringify(prepared));
    assert.equal(prepared.reviewerInvocation, "not-invoked");
    const same = runCycle({ intent: { ...input, intentVersion: "2", repo: source, base: candidate, candidate }, outDir, prepareOnly: true });
    assert.equal(same.problem, "empty-diff");
    const sample = json(prepared.packetPath!);
    const atSize = (size: number) => assemblePacket({
      subject: { ...sample, mission: sample.mission + "x".repeat(size - sample.packetBytes) },
      evidence: sample, createdAt: sample.createdAt, maxPacketBytes: 180000
    });
    const limit = atSize(180000);
    assert.ok(limit.ok);
    assert.equal(limit.packet.packetBytes, 180000);
    const over = atSize(180001);
    assert.ok(!over.ok && over.problem === "packet-over-budget");
    assert.equal(over.packetBytes, 180001);
    assert.equal(runCycle({ intent, outDir, resolveRuntime }).problem, "snapshot-inspection-required");
    for (const bad of [
      { ...snapshot, files: [{ ...snapshot.files[0], commit: base }] },
      { ...snapshot, files: [{ ...snapshot.files[0], blob: base }] },
      { ...snapshot, claims: [{ ...snapshot.claims[0], quote: "elsewhere" }] },
      { ...snapshot, tree: base }, { ...snapshot, requiredByCriterion: [["a.txt", "caller-bound.antt"]] }
    ]) {
      const stopped = await gated(echo, { ...options, input: { ...semantic, snapshot: bad } });
      assert.notEqual(stopped.exitCode, 0);
      assert.equal(invocations, 0);
      if (bad.requiredByCriterion !== snapshot.requiredByCriterion) assert.match(JSON.stringify(stopped.result.needsInput), /Evidence gap.*caller-bound/);
    }
    assert.equal((await gated(echo, { input: semantic })).exitCode, 64);
    assert.equal((await gated(undefined, options)).exitCode, 23);
    assert.equal((await gated(req => ({ ...echo(req), packetSha256: base }), options)).result.problem, "packet-inspection-mismatch");
    assert.equal(invocations, 0);
    file("a.txt", "uncommitted\n");
    const outcome = await gated(req => { assert.equal(invocations, 0); return echo(req); }, options);
    file("a.txt", "candidate\n");
    assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
    assert.equal(invocations, 1);
    const artifacts = outcome.result.artifacts as Record<string, string>;
    const packet = json(artifacts.packet!);
    const receipt = json(artifacts.receipt!);
    assert.equal(packet.packetSha256, criticSaw);
    assert.deepEqual(packet.snapshot, snapshot);
    assert.equal(packet.supportingContents[0].content, "candidate");
    for (const key of ["base", "diff", "diffStat", "changedFiles"]) assert.equal(key in packet, false);
    assert.equal(receipt.version, "1.6");
    assert.equal(verifyReceipt({ packet, receipt }).verified, true);
    for (const changed of [{ ...receipt, version: "1.4" }, { ...receipt, subject: { ...receipt.subject, snapshot: { ...snapshot, tree: base } } }]) {
      assert.equal(verifyReceipt({ packet, receipt: changed }).verified, false);
    }
    const changed = structuredClone(packet);
    changed.supportingContents[0].content = "other";
    assert.equal(verifyReceipt({ packet: changed, receipt }).verified, false);
    const [criterion, claim] = receipt.judgment.obligationVerdicts;
    for (const obligationVerdicts of [[criterion], [criterion, { ...claim, result: "UNSUPPORTED" }], [criterion, { ...claim, evidence: "a.txt:2" }]]) {
      assert.equal(validateJudgment({ packet, judgment: { ...receipt.judgment, obligationVerdicts } }).valid, false);
    }
    const token = (outcome.result.scope as ReviewScope).token;
    const stale = await gated(echo, { ...options, acceptScope: token, input: { ...semantic, checks: [{ command: "false" }] } });
    assert.equal(stale.result.problem, "scope-token-mismatch");
    assert.equal(invocations, 0);
  });

  await test("snapshot: the shipped example is exact for a repository with one root commit", async () => {
    const guide = readFileSync(new URL("../skills/torture/references/intent-preparation.md", import.meta.url), "utf8");
    const examples = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map(match => JSON.parse(match[1]!)).filter(value => "snapshot" in value);
    assert.equal(examples.length, 1);
    const example = examples[0];
    const single = path.join(work, "single");
    mkdirSync(path.join(single, "docs"), { recursive: true });
    git(single, "init", "-q", "--object-format=sha1");
    writeFileSync(path.join(single, "docs/retry-policy.md"), "# Retry policy\n\nClients retry a failed request at most twice.\n");
    git(single, "add", "-A");
    const tree = git(single, "write-tree");
    const person = "Example <example@example.invalid> 1767225600 +0000";
    // Written as a raw object so ambient Git configuration cannot change the ID.
    const root = runGit(single, ["hash-object", "-t", "commit", "-w", "--stdin"], Buffer.from(`tree ${tree}\nauthor ${person}\ncommitter ${person}\n\nAdd retry policy\n`), { scope: "source" }).toString().trim();
    git(single, "update-ref", "HEAD", root);
    assert.equal(git(single, "rev-list", "--all", "--parents"), root, "one commit, no parent");
    assert.deepEqual([example.snapshot.commit, example.snapshot.tree], [root, tree]);
    let packet: any;
    const outcome = await gated(shown => { packet = json(shown.packetPath); return null; }, { source: single, base: undefined, input: example });
    refused(outcome, 23, "packet-inspection-declined", "declined");
    assert.deepEqual(packet.snapshot, example.snapshot);
    assert.equal(packet.checkEvidence[0].stdout, "3:Clients retry a failed request at most twice.\n");
    assert.equal(git(single, "status", "--porcelain"), "");
    // An excerpt hashes its lines without the last newline; claim lines stay those of the original file.
    const [selected] = example.snapshot.files;
    const excerpt = (text: string) => ({ ...example, snapshot: { ...example.snapshot, files: [{ ...selected, startLine: 3, endLine: 3, includedContentSha256: sha256Hex(text) }] } });
    const line = "Clients retry a failed request at most twice.";
    refused(await gated(() => null, { source: single, base: undefined, input: excerpt(line) }), 23, "packet-inspection-declined", "declined");
    const withNewline = await gated(() => null, { source: single, base: undefined, input: excerpt(`${line}\n`) });
    assert.equal(withNewline.result.problem, "snapshot-evidence-gap");
    assert.equal(invocations, 0);
  });

  await test("absent callback: default flow, one invocation, no packetInspection field", async () => {
    invocations = 0;
    const outcome = await review(request, deps);
    assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
    assert.equal(invocations, 1);
    assert.equal("packetInspection" in outcome.result, false);
  });

  await test("exact echo accepts: one invocation, the critic sees the persisted packet", async () => {
    let shown: PacketInspectionRequest | undefined;
    const outcome = await gated((req) => { shown = req; return echo(req); });
    assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
    assert.equal(outcome.result.route, "APPROVED");
    assert.equal(invocations, 1);
    assert.equal(inspection(outcome).state, "accepted");
    assert.match(shown!.challenge, /^[0-9a-f-]{36}$/);
    assert.equal(criticSaw, shown!.packetSha256);
    assert.equal(json(shown!.packetPath).packetSha256, shown!.packetSha256);
  });

  await test("declined (null, false, undefined): exit 23, zero invocations, packet retained", async () => {
    for (const answer of [null, false, undefined] as const) {
      const outcome = await gated(() => answer);
      refused(outcome, 23, "packet-inspection-declined", "declined");
      assert.deepEqual((outcome.result.needsInput as any[]).map((entry) => entry.field), ["inspectPacket"]);
      assert.match(String(outcome.result.nextAction), /from the start/);
    }
  });

  await test("replayed challenge, wrong digest and malformed answers are mismatches", async () => {
    let first: PacketInspectionRequest | undefined;
    const before = await gated((req) => { first = req; return null; });
    const firstBytes = readFileSync(inspection(before).packetPath);
    let second: PacketInspectionRequest | undefined;
    const replay = await gated((req) => { second = req; return { challenge: first!.challenge, packetSha256: req.packetSha256 }; });
    refused(replay, 23, "packet-inspection-mismatch", "mismatch");
    assert.notEqual(second!.challenge, first!.challenge);
    assert.notEqual(inspection(replay).packetPath, inspection(before).packetPath);
    assert.deepEqual(readFileSync(inspection(before).packetPath), firstBytes);
    refused(await gated((req) => ({ challenge: req.challenge, packetSha256: "0".repeat(64) })), 23, "packet-inspection-mismatch", "mismatch");
    refused(await gated((req) => req.packetSha256 as any), 23, "packet-inspection-mismatch", "mismatch");
    refused(await gated(() => true as any), 23, "packet-inspection-mismatch", "mismatch");
  });

  await test("a blocking callback past the deadline is a timeout even with an exact echo", async () => {
    const outcome = await gated((req) => {
      const until = performance.now() + 60;
      while (performance.now() < until) { /* block the event loop */ }
      return echo(req);
    }, { inspectPacketTimeoutMs: 25 });
    refused(outcome, 23, "packet-inspection-timeout", "timed-out");
  });

  await test("a callback that never answers times out", async () => {
    refused(await gated(() => new Promise<null>(() => {}), { inspectPacketTimeoutMs: 30 }), 23, "packet-inspection-timeout", "timed-out");
  });

  await test("throwing callback, rejected promise and throwing getter fail closed (exit 24)", async () => {
    refused(await gated(() => { throw new Error("inspector crashed"); }), 24, "packet-inspection-failed", "failed");
    refused(await gated(() => Promise.reject(new Error("rejected"))), 24, "packet-inspection-failed", "failed");
    refused(await gated(() => ({ get challenge(): string { throw new Error("getter"); }, packetSha256: "x" })), 24, "packet-inspection-failed", "failed");
  });

  await test("abort during the pause: aborted, zero invocations", async () => {
    const controller = new AbortController();
    const outcome = await gated((req) => { controller.abort(); return echo(req); }, {}, { signal: controller.signal });
    assert.equal(outcome.exitCode, 24);
    assert.equal(outcome.result.problem, "aborted");
    assert.equal(inspection(outcome).state, "aborted");
    assert.equal(invocations, 0);
    assert.equal(outcome.result.route, null);
  });

  await test("packet file rewritten during the pause: changed, zero invocations", async () => {
    const outcome = await gated((req) => {
      const packet = json(req.packetPath);
      packet.mission = "A different mission.";
      writeFileSync(req.packetPath, JSON.stringify(packet, null, 2));
      return echo(req);
    });
    refused(outcome, 24, "packet-changed-during-inspection", "changed");
  });

  await test("source drift during the pause does not change the reviewed packet", async () => {
    let shown: PacketInspectionRequest | undefined;
    try {
      const outcome = await gated((req) => { shown = req; file("a.txt", "drifted\n"); return echo(req); });
      assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
      assert.equal(invocations, 1);
      assert.equal(criticSaw, shown!.packetSha256);
    } finally {
      file("a.txt", "candidate\n");
    }
  });

  await test("prepared workspace edited during the pause: evidence-time-source-mutation, no critic", async () => {
    let edited: string | undefined;
    const outcome = await gated(echo, {}, {
      inspectedCycle: (options, inspect) => runCycleWithPacketInspection({ ...options, resolveRuntime }, async (shown) => {
        const verdict = await inspect(shown);
        edited = path.join((options.intent as ReviewIntent).repo, "a.txt");
        writeFileSync(edited, "edited during the pause\n");
        return verdict;
      })
    });
    assert.ok(edited !== undefined && !edited.startsWith(source), "the edit targets the disposable subject, not the source");
    assert.equal(readFileSync(path.join(source, "a.txt"), "utf8"), "candidate\n");
    assert.equal(invocations, 0);
    assert.equal(outcome.exitCode, 24, JSON.stringify(outcome.result));
    assert.equal(outcome.result.route, null);
    assert.equal((outcome.result.invocation as any).state, "not-invoked");
    assert.equal((outcome.result.artifacts as any).receipt, undefined);
    assert.equal((outcome.result.stages as any).run.problem, "evidence-time-source-mutation");
    assert.equal(outcome.result.failedStage, "run");
    assert.match(String(outcome.result.nextAction), /^No critic was invoked\./);
    assert.ok(String(outcome.result.nextAction).includes(`is kept at ${inspection(outcome).packetPath} `));
    assert.equal((outcome.result.stages as any).run.route, null);
    assert.equal(inspection(outcome).state, "accepted");
  });

  // A token shown with the gate must not accept an uninspected review (the
  // silent downgrade), nor the reverse. The token without the gate is the
  // legacy one, so existing callers keep their tokens.
  await test("scope token binds the inspection setting in both directions; the legacy token is unchanged", async () => {
    const preview = (inspectPacket: ReviewDependencies["inspectPacket"]) => review(request, { ...deps, acceptScope: undefined, inspectPacket });
    const plainPreview = await preview(undefined);
    const gatedPreview = await preview(echo);
    for (const outcome of [plainPreview, gatedPreview]) assert.equal(outcome.result.problem, "scope-acceptance-required", JSON.stringify(outcome.result));
    const plainScope = plainPreview.result.scope as ReviewScope;
    const gatedScope = gatedPreview.result.scope as ReviewScope;
    const identities = Object.fromEntries(Object.entries(plainScope).filter(([key]) => !["candidate", "token", "ignoredFiles"].includes(key)));
    assert.equal(plainScope.token, sha256Hex(canonicalize(identities)), "without the gate the token is the legacy token");
    assert.equal(gatedScope.token, sha256Hex(canonicalize({ ...identities, inspectPacket: true })));
    assert.notEqual(gatedScope.token, plainScope.token);
    assert.deepEqual(Object.keys(gatedScope).sort(), Object.keys(plainScope).sort(), "no scope schema change");
    assert.equal(gatedScope.inputSha256, plainScope.inputSha256);

    const mismatch = (outcome: ReviewOutcome) => {
      assert.equal(outcome.exitCode, 23, JSON.stringify(outcome.result));
      assert.equal(outcome.result.problem, "scope-token-mismatch");
      assert.equal(invocations, 0);
      assert.equal((outcome.result.stages as any).run, undefined);
      assert.equal(outcome.result.route, null);
      assert.match(String((outcome.result.needsInput as any[])[0].detail), /--inspect-packet/);
    };
    // Downgrade: gated token presented without the gate.
    invocations = 0;
    const downgrade = await review({ ...request, acceptScope: gatedScope.token }, { ...deps, acceptScope: undefined });
    mismatch(downgrade);
    assert.equal("packetInspection" in downgrade.result, false);
    // Upgrade: plain token presented with the gate.
    const upgrade = await gated(echo, { acceptScope: plainScope.token }, { acceptScope: undefined });
    mismatch(upgrade);
    assert.equal(inspection(upgrade).state, "not-reached");

    // Each token still accepts under its own setting.
    const inspected = await gated(echo, { acceptScope: gatedScope.token }, { acceptScope: undefined });
    assert.equal(inspected.exitCode, 0, JSON.stringify(inspected.result));
    assert.equal(invocations, 1);
    assert.equal(inspection(inspected).state, "accepted");
    invocations = 0;
    const plain = await review({ ...request, acceptScope: plainScope.token }, { ...deps, acceptScope: undefined });
    assert.equal(plain.exitCode, 0, JSON.stringify(plain.result));
    assert.equal(invocations, 1);
    assert.equal("packetInspection" in plain.result, false);
  });

  await test("invalid inspectPacketTimeoutMs is a usage stop before preparation", async () => {
    const outcome = await gated(echo, { inspectPacketTimeoutMs: 0 }, { prepare: () => { throw new Error("prepare must not run"); } });
    assert.equal(outcome.exitCode, 64);
    assert.equal(inspection(outcome).state, "not-reached");
  });

  await test("low-level gate requires accepted === true exactly", async () => {
    const outcome = await gated(echo, {}, {
      inspectedCycle: (options) => runCycleWithPacketInspection({ ...options, resolveRuntime }, async () => ({ accepted: "yes" }) as any)
    });
    assert.equal(invocations, 0);
    assert.equal(outcome.exitCode, 24);
    assert.equal(outcome.result.problem, "packet-inspection-failed");
  });

  await test("CLI: flag validation", () => {
    for (const argv of [
      ["--base", "main", "--reviewer", "claude", "--inspect-packet"],
      ["--base", "main", "--reviewer", "claude", "--input", "-", "--inspect-packet"],
      ["--base", "main", "--reviewer", "claude", "--input", "i.json", "--inspect-packet", "--interactive"],
      ["--base", "main", "--reviewer", "claude", "--input", "i.json", "--inspect-packet-timeout-ms", "5"],
      ["--base", "main", "--reviewer", "claude", "--input", "i.json", "--inspect-packet", "--inspect-packet-timeout-ms", "0"]
    ]) assert.equal(parseReviewArgs(argv).ok, false, argv.join(" "));
    const parsed = parseReviewArgs(["--base", "main", "--reviewer", "claude", "--input", "i.json", "--inspect-packet", "--inspect-packet-timeout-ms", "5"]);
    assert.equal(parsed.ok, true);
  });

  const inputFile = path.join(work, "input.json");
  writeFileSync(inputFile, JSON.stringify(input));
  async function cli(reply: (event: any) => string | null): Promise<{ code: number; answer: unknown; events: any[]; stdout: string }> {
    const out = new Capture();
    const err = new Capture();
    const stdin = new PassThrough();
    const events: any[] = [];
    err.onWrite = (chunk) => {
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("{")) continue;
        const event = JSON.parse(line);
        events.push(event);
        const text = reply(event);
        setImmediate(() => (text === null ? stdin.end() : stdin.write(`${text}\n`)));
      }
    };
    let answer: unknown;
    const code = await runReviewCommand(["--base", "main", "--reviewer", "claude", "--input", inputFile, "--inspect-packet", "--json"], {
      stdin, stdout: out, stderr: err, signals: new EventEmitter() as any, cwd: work,
      reviewInputViolations: () => [],
      review: async (_request, coreDeps) => {
        try { answer = await coreDeps.inspectPacket!({ packetPath: "/runs/x/packet.json", packetSha256: "a".repeat(64), challenge: "c-1", timeoutMs: 1000 }); }
        catch (error) { answer = { threw: (error as Error).message }; }
        return { exitCode: 23, result: { command: "review", status: "needs-input", exitCode: 23 } };
      }
    });
    return { code, answer, events, stdout: out.text };
  }

  await test("CLI: one JSONL event on stderr, exact echo on stdin, one JSON on stdout", async () => {
    const run = await cli((event) => `${event.challenge} ${event.packetSha256}`);
    assert.equal(run.events.length, 1);
    assert.equal(run.events[0].event, "torture.packet-inspection");
    assert.equal(run.events[0].packetPath, "/runs/x/packet.json");
    assert.equal(run.events[0].challenge, "c-1");
    assert.deepEqual(run.answer, { challenge: "c-1", packetSha256: "a".repeat(64) });
    assert.equal(JSON.parse(run.stdout).status, "needs-input");
  });

  await test("CLI: reject, malformed line and EOF", async () => {
    assert.equal((await cli(() => "reject")).answer, null);
    assert.deepEqual((await cli(() => "yes")).answer, { challenge: "", packetSha256: "" });
    assert.match(JSON.stringify((await cli(() => null)).answer), /stdin ended/);
  });

  console.log(`# packet inspection: ${completed} passed`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
