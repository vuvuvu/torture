// The critic reads the packet as files (src/core/packet-view.ts), and may be
// given an excerpt of a supporting file instead of all of it. Neither may
// change what is reviewed: the packet, its hash, its budget and its admission
// stay as they were, and the files hold exactly the packet's content.
// Zero model calls: every critic here is a stub.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFsArtifactStore } from "../src/adapters/fs-artifact-store.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import { canonicalize, computePacketSha256 } from "../src/core/canonical.ts";
import { requiredVerdictsFile } from "../src/core/obligations.ts";
import { validateIntent } from "../src/core/validate-intent.ts";
import type { ReviewPacket } from "../src/core/types.ts";
import type { CriticRequest, ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";
import { runCycle, type CycleOptions, type CycleOutcome } from "../src/run.ts";

interface ViewFile { path: string; content: string }
const viewUrl = new URL("../src/core/packet-view.ts", import.meta.url).href;
const view = (await import(viewUrl).catch(() => null)) as { packetView(packet: ReviewPacket): ViewFile[] } | null;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(path.join(tmpdir(), "torture-packet-view-"));
let count = 0;
let failed = 0;
function test(name: string, body: () => void): void {
  try { body(); count += 1; console.log(`ok ${count} - ${name}`); } catch (error) { failed += 1; console.error(`not ok - ${name}\n${(error as Error).stack}`); }
}

// Written apart from the product code on purpose: it rebuilds the packet from
// the files alone, as a reader would, through UTF-8 bytes as on disk.
function rebuild(files: ViewFile[]): unknown {
  const texts = new Map(files.map((file) => [file.path, Buffer.from(file.content, "utf8").toString("utf8")]));
  const used = new Set(["packet/index.json"]);
  const read = (value: unknown): unknown => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const { file } = value as { file: string };
    assert.ok(texts.has(file), `the index names ${file}, which is not there`);
    assert.ok(!used.has(file), `${file} is named twice`);
    used.add(file);
    return texts.get(file);
  };
  const index = JSON.parse(texts.get("packet/index.json") as string);
  if ("diff" in index) index.diff = read(index.diff);
  for (const check of index.checkEvidence) { check.stdout = read(check.stdout); check.stderr = read(check.stderr); }
  for (const entry of index.supportingContents) entry.content = read(entry.content);
  assert.deepEqual([...texts.keys()].sort(), [...used].sort(), "no file is left out of the index");
  return index;
}

function frozenPackets(directory: string): { name: string; packet: ReviewPacket }[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((name) => path.basename(name) === "packet.json").sort()
    .map((name) => ({ name, packet: JSON.parse(readFileSync(path.join(directory, name), "utf8")) as ReviewPacket }));
}

const long = (text: string): string => text.repeat(Math.ceil(2000 / text.length));
const base = frozenPackets(path.join(root, "fixtures/receipt-compat/v1.6")).find((entry) => entry.packet.diff !== undefined)!.packet;
const awkward: [string, string][] = [
  ["no final newline", long("a line\n") + "end"],
  ["only newlines", "\n".repeat(1500)],
  ["carriage returns", long("a\r\nb\rc\n")],
  ["non-ASCII text", long("lưới 🧪 \u2028 \u0000 \ufeff\n")],
  ["a byte-order mark first", `\ufeff${long("x\n")}`],
  ["a lone surrogate, which a UTF-8 file cannot hold", `${long("y\n")}\ud800`],
  ["text that looks like an index entry", long('{"file":"packet/index.json","lines":1}\n')]
];

test("the files rebuild every frozen packet exactly", () => {
  assert.ok(view, "src/core/packet-view.ts must exist");
  const packets = frozenPackets(path.join(root, "fixtures/receipt-compat"));
  assert.ok(packets.length > 20, "the frozen corpus was found");
  for (const { name, packet } of packets) assert.equal(canonicalize(rebuild(view.packetView(packet))), canonicalize(packet), name);
});

test("the files rebuild awkward text exactly, wherever it appears", () => {
  assert.ok(view);
  for (const [name, text] of awkward) {
    const packet = {
      ...base, diff: text,
      checkEvidence: [{ ...base.checkEvidence[0], stdout: text, stderr: text }],
      supportingContents: [{ path: "a.txt", selection: { kind: "full-file" }, content: text, includedContentSha256: "0".repeat(64) }]
    } as unknown as ReviewPacket;
    assert.equal(canonicalize(rebuild(view.packetView(packet))), canonicalize(packet), name);
  }
});

test("a name from the reviewed repository never becomes a file name", () => {
  assert.ok(view);
  const names = ["../../escape", "/etc/passwd", "CLAUDE.md", "AGENTS.md", ".claude/settings.json", "packet/index.json", "judgment.schema.json", "a\u0000b", "dir/"];
  const packet = { ...base, supportingContents: names.map((name) => ({ path: name, selection: { kind: "full-file" }, content: long("x\n"), includedContentSha256: "0".repeat(64) })) } as unknown as ReviewPacket;
  const files = view.packetView(packet).map((file) => file.path);
  assert.equal(new Set(files).size, files.length, "no two texts share a file");
  for (const file of files) assert.match(file, /^packet\/(index\.json|diff\.patch|check-\d+-(stdout|stderr)\.txt|supporting-\d+\.txt)$/);
});

test("the index can be read by line, and says how long each file is", () => {
  assert.ok(view);
  const packet = { ...base, diff: long("+ added\n") } as ReviewPacket;
  const files = view.packetView(packet);
  const index = files.find((file) => file.path === "packet/index.json")!.content;
  assert.ok(index.split("\n").length > 20, "the index is not one line");
  const parsed = JSON.parse(index);
  assert.deepEqual(parsed.diff, { file: "packet/diff.patch", lines: packet.diff!.split("\n").length - 1 });
  assert.equal(Object.keys(parsed).at(-1), "workerClaims", "claims stay after the evidence, as in the canonical packet");
});

// --- through the real kernel cycle ---------------------------------------
function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const source = Array.from({ length: 400 }, (_, index) => `export const value${index + 1} = ${index + 1};`);
function subject(name: string, edit: string): { repo: string; base: string; candidate: string } {
  const repo = path.join(work, name);
  mkdirSync(repo);
  git(repo, "init", "-q");
  writeFileSync(path.join(repo, "big.js"), `${source.join("\n")}\n`);
  git(repo, "add", "-A"); git(repo, "commit", "-qm", "base");
  const from = git(repo, "rev-parse", "HEAD");
  writeFileSync(path.join(repo, "big.js"), `${source.map((line, index) => index === 199 ? edit : line).join("\n")}\n`);
  git(repo, "add", "-A"); git(repo, "commit", "-qm", "candidate");
  return { repo, base: from, candidate: git(repo, "rev-parse", "HEAD") };
}
interface Seen { files: string[]; checklist: string; verdictCount: number | undefined; packetBytes: string; view: ViewFile[]; prompt: string }
let seen: Seen | null = null;
const runtime: ReviewerRuntimePort = {
  name: "stub",
  probe: () => ({ runtime: "stub", binaryPath: "stub", version: "0", authenticated: true, admitted: true, warnings: [], errors: [] }),
  isolationEvidence: () => ({ contractVersion: "stub", trustLevel: "stub", strongIsolationEquivalent: false, backend: "stub", gaps: [] }),
  buildInvocation: (request: CriticRequest) => ({ command: "stub", args: [request.promptText], cwd: request.scratchDir, promptArgIndex: 0, effectiveSchema: request.schemaContent }),
  invoke: (request) => {
    const files = readdirSync(request.scratchDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => path.relative(request.scratchDir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")).sort();
    const load = (file: string): string => readFileSync(path.join(request.scratchDir, file), "utf8");
    seen = { files, checklist: load("required-verdicts.json"), verdictCount: request.verdictCount, packetBytes: load("packet.json"), prompt: request.promptText, view: files.filter((file) => file.startsWith("packet/")).map((file) => ({ path: file, content: load(file) })) };
    return { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout: "", stderr: "" };
  },
  extractJudgment: () => ({ judgment: null, outputBounded: "", usage: null })
};
let cycles = 0;
function cycle(at: { repo: string; base: string; candidate: string }, supportingFiles: unknown[], options: Partial<CycleOptions> = {}): CycleOutcome {
  cycles += 1;
  seen = null;
  return runCycle({
    intent: {
      intentVersion: "2", ...at, mission: "Change one value.", acceptanceCriteria: ["Only value200 changes"], intentSource: "harness", workerClaims: ["Changed value200"],
      checks: [{ command: "node -e \"console.log('x'.repeat(3000))\"" }], supportingFiles
    },
    snapshotReader: createGitSnapshotReader(), artifactStore: createFsArtifactStore({ baseDir: path.join(work, `runs-${cycles}`) }),
    reviewerName: "stub", resolveRuntime: () => ({ ok: true, runtime, probes: [runtime.probe()] }), ...options
  } as CycleOptions);
}
const persisted = (outcome: CycleOutcome): ReviewPacket => JSON.parse(readFileSync(outcome.packetPath as string, "utf8")) as ReviewPacket;
const first = subject("first", "export const value200 = 0;");
const second = subject("second", "export const value200 = -1;");

test("the critic is handed the canonical packet unchanged, and files that hold the same content", () => {
  const outcome = cycle(first, [{ path: "big.js" }]);
  assert.ok(seen, `the critic ran: ${JSON.stringify(outcome.violations ?? outcome.detail)}`);
  const packet = persisted(outcome);
  assert.equal(seen.packetBytes, canonicalize(packet), "packet.json is still the canonical packet");
  assert.equal(computePacketSha256(JSON.parse(seen.packetBytes)), packet.packetSha256);
  assert.ok(seen.view.length > 0, "the critic gets the packet as files");
  assert.equal(canonicalize(rebuild(seen.view)), canonicalize(packet), "the files hold exactly the hashed packet");
  assert.deepEqual(seen.files.filter((file) => !file.startsWith("packet/")), ["judgment.schema.json", "packet.json", "required-verdicts.json"], "nothing else is added");
  assert.equal(seen.checklist, requiredVerdictsFile(packet), "the checklist is this packet's");
  assert.equal(seen.verdictCount, 2, "one criterion and one claim");
  assert.deepEqual(readdirSync(path.dirname(outcome.packetPath as string)).filter((name) => !name.startsWith("receipt-")), ["packet.json"], "the durable record gains no file");
});

test("the prompt points at the files and stays the same policy for every packet", () => {
  const one = cycle(first, [{ path: "big.js" }]);
  assert.match(seen!.prompt, /packet\/index\.json/);
  const two = cycle(second, []);
  const policy = (outcome: CycleOutcome): string | undefined => outcome.receipt?.policyIdentity?.effectiveCriticPromptSha256;
  assert.match(String(policy(one)), /^[0-9a-f]{64}$/);
  assert.equal(policy(one), policy(two), "the prompt identity may not depend on the packet");
});

test("an over-budget packet is still refused before the critic, never trimmed", () => {
  const outcome = cycle(first, [{ path: "big.js" }], { maxPacketBytes: 5000 });
  assert.equal(outcome.problem, "packet-over-budget");
  assert.equal(outcome.reviewerInvocation, "not-invoked");
  assert.equal(seen, null);
});

test("a change review admits an excerpt, records its range and is smaller for it", () => {
  const whole = persisted(cycle(first, [{ path: "big.js" }], { prepareOnly: true }));
  const part = persisted(cycle(first, [{ path: "big.js", startLine: 190, endLine: 210 }], { prepareOnly: true }));
  assert.deepEqual(part.supportingContents[0]!.selection, { kind: "line-range", startLine: 190, endLine: 210 });
  assert.equal(part.supportingContents[0]!.content.split("\n")[10], "export const value200 = 0;", "line 1 of the excerpt is startLine of the file");
  assert.ok(part.packetBytes < whole.packetBytes / 2, `${part.packetBytes} against ${whole.packetBytes}`);
  assert.equal(part.diff, whole.diff, "the change itself is never excerpted");
});

const goodIntent = { intentVersion: "2", ...first, mission: "m", acceptanceCriteria: ["c"], intentSource: "harness", workerClaims: ["w"], checks: [{ command: "true" }] };
test("a malformed excerpt is refused before any declared check runs", () => {
  const marker = path.join(work, "check-ran");
  for (const range of [{ startLine: 5 }, { endLine: 5 }, { startLine: 0, endLine: 5 }, { startLine: 9, endLine: 5 }, { startLine: 1.5, endLine: 5 }, { startLine: "1", endLine: 5 }, { startLine: 1, endLine: 999999 }]) {
    const outcome = cycle(first, [], { intent: { ...goodIntent, checks: [{ command: `touch '${marker}'` }], supportingFiles: [{ path: "big.js", ...range }] } });
    assert.equal(outcome.reviewerInvocation, "not-invoked", JSON.stringify(range));
    assert.ok(outcome.problem !== undefined, JSON.stringify(range));
    assert.ok(!existsSync(marker), `no check ran for ${JSON.stringify(range)}`);
  }
});

test("the published intent schema describes the excerpt a change review accepts", () => {
  const schema = JSON.parse(readFileSync(path.join(root, "schemas/intent.schema.json"), "utf8"));
  const properties = schema.properties.supportingFiles.items.properties;
  assert.equal(properties.startLine?.type, "integer");
  assert.equal(properties.endLine?.type, "integer");
  assert.deepEqual(validateIntent({ ...goodIntent, supportingFiles: [{ path: "big.js", startLine: 1, endLine: 2 }] }), []);
  assert.ok(validateIntent({ ...goodIntent, supportingFiles: [{ path: "big.js", startLine: 1 }] }).length > 0, "half a range is refused at admission");
});

rmSync(work, { recursive: true, force: true });
if (failed > 0) { console.error(`packet view: FAIL (${failed} failed, ${count} passed)`); process.exitCode = 1; } else console.log(`packet view: PASS (${count} tests)`);
