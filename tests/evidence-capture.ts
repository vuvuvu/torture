// What a cycle keeps of the checks and the critic call, through the real CLI.
//
// Invariant: output a check or the critic returned is on disk, byte for byte,
// whatever is decided about it afterwards. Keeping it changes nothing else:
// the same packets are admitted and refused, the critic is called at most
// once and is not shown the capture, and a copy that could not be made is
// reported as such.
//
// Expected bytes are written out here, and files are read and hashed here, so
// no case trusts the hashes or states TORTURE reports. "claude" and "codex"
// are local stand-ins on a private PATH; no live critic is called.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDeclaredChecks } from "../src/adapters/check-runner.ts";
import { createFsEvidenceCapture } from "../src/adapters/fs-evidence-capture.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const work = realpathSync(mkdtempSync(path.join(tmpdir(), "torture-kept-test-")));
const [source, bin, temporary] = ["source", "bin", "temporary"].map((name) => path.join(work, name)) as [string, string, string];
for (const dir of [source, bin, temporary]) mkdirSync(dir);
symlinkSync(spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim(), path.join(bin, "git"));

// Logs what it was given, then does what STUB says: runs a shell step, writes
// stated bytes (base64) and exits, or answers the packet with a status.
const stub = (name: string): string => `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") { console.log("9.9.9 (stand-in)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
if (args[0] === "login") { console.log("Logged in"); process.exit(0); }
const stub = JSON.parse(process.env.STUB || "{}");
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ args, files: fs.readdirSync(".", { recursive: true }), packet: fs.readFileSync("packet.json", "utf8") }) + "\\n");
if (stub.step) require("node:child_process").execFileSync("/bin/sh", ["-c", stub.step]);
const output = args[args.indexOf("--output-last-message") + 1];
if (stub.stderr) fs.writeSync(2, Buffer.from(stub.stderr, "base64"));
if (stub.file) fs.writeFileSync(output, Buffer.from(stub.file, "base64"));
if (stub.stdout) { fs.writeSync(1, Buffer.from(stub.stdout, "base64")); if (stub.sleep) setTimeout(() => {}, 60000); else process.exitCode = stub.exit ?? 0; }
else {
  const packet = JSON.parse(fs.readFileSync("packet.json", "utf8"));
  const approved = stub.status === undefined;
  const verdicts = (obligation, list) => list.map((_entry, index) => ({ obligation, index, result: approved ? "PASS" : "FAIL", evidence: "Fixture." }));
  const judgment = JSON.stringify({
    packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: stub.status ?? "APPROVED",
    findings: approved ? [] : [{ severity: "major", faultDomain: "IMPLEMENTATION_DEFECT", confidence: "HIGH", issue: "The check fails.", evidence: "exit 3", requiredAction: "Fix it.", requiredEvidence: "A passing check.", suggestedResolution: "Fix it." }],
    evidenceChecked: packet.checkEvidence.map((entry) => ({ label: entry.command, result: entry.exitStatus === 0 ? "PASS" : "FAIL", notes: "exit " + entry.exitStatus })),
    unsupportedOrAmbiguousClaims: [],
    obligationVerdicts: [...verdicts("criterion", packet.acceptanceCriteria), ...verdicts("claim", packet.workerClaims)],
    criticRouting: { returnTo: approved ? "Landing" : "Worker", reason: "Fixture route." }
  });
  if (${JSON.stringify(name)} === "codex") fs.writeFileSync(output, judgment);
  else process.stdout.write(JSON.stringify({ type: "result", result: judgment }));
}
`;
for (const name of ["claude", "codex"]) writeFileSync(path.join(bin, name), stub(name), { mode: 0o755 });

const env: NodeJS.ProcessEnv = { HOME: work, TMPDIR: temporary, LANG: "C", PATH: [bin, "/usr/bin", "/bin"].join(path.delimiter), TORTURE_HOME: path.join(work, "home") };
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
const candidate = commit("candidate\n");

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
type CriticCall = { args: string[]; files: string[]; packet: string };
const criticCalls = (log: string): CriticCall[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
const files = (directory: string): string[] => existsSync(directory)
  ? readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name))).sort() : [];
const json = (file: string): any => JSON.parse(readFileSync(file, "utf8"));
const base64 = (bytes: Uint8Array | string): string => Buffer.from(bytes as string).toString("base64");

let counter = 0;
function fixture(checks: { command: string; timeoutMs?: number }[]) {
  counter += 1;
  const out = path.join(work, `out-${counter}`);
  const semantics = {
    mission: "Update a.txt.", acceptanceCriteria: ["a.txt is updated"], intentSource: "harness", workerClaims: ["I updated a.txt"], checks
  };
  const input = path.join(work, `input-${counter}.json`);
  const intent = path.join(work, `intent-${counter}.json`);
  writeFileSync(input, JSON.stringify(semantics));
  writeFileSync(intent, JSON.stringify({ ...semantics, intentVersion: "2", repo: source, base, candidate }));
  return { out, input, intent, log: path.join(work, `critic-${counter}.jsonl`) };
}
/** Asynchronous, so independent cases can run at the same time. */
const call = (args: string[], stubEnv: NodeJS.ProcessEnv = {}): Promise<{ status: number | null; stdout: string }> => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd: work, env: { ...env, ...stubEnv }, stdio: ["ignore", "pipe", "ignore"], timeout: 120_000 });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.once("error", reject);
  child.once("close", (status) => resolve({ status, stdout }));
});

interface Reviewed { status: number | null; result: any; calls: CriticCall[]; capture: string; out: string; human: () => Promise<string> }
/** The scope call and the accepted call of `torture review`. */
type Checks = { command: string; timeoutMs?: number }[];
async function review(checks: Checks, behaviour: Record<string, unknown> | ((out: string) => Record<string, unknown>) = {}, reviewer = "claude", extra: string[] = []): Promise<Reviewed> {
  const { out, input, log } = fixture(checks);
  const stubEnv = { STUB: JSON.stringify(typeof behaviour === "function" ? behaviour(out) : behaviour), STUB_LOG: log };
  const args = ["review", "--source", source, "--base", base, "--reviewer", reviewer, "--input", input, ...(extra.includes("--out") ? [] : ["--out", out]), ...extra];
  const token = JSON.parse((await call([...args, "--json"], stubEnv)).stdout).scope.token;
  assert.equal(criticCalls(log).length, 0);
  const accepted = await call([...args, "--accept-scope", token, "--json"], stubEnv);
  const result = JSON.parse(accepted.stdout);
  const outcome = {
    status: accepted.status, result, calls: criticCalls(log), capture: String(result.artifacts.capture), out,
    human: async () => (await call([...args, "--accept-scope", token], stubEnv)).stdout
  };
  assert.equal(result.cleanup.cleanup, "removed", "the disposable subject is still removed");
  assert.equal(git("status", "--porcelain", "--ignored"), "", "the source holds no output");
  assert.equal(git("rev-parse", "HEAD"), candidate);
  return outcome;
}

/** Every stored stream is on disk with the size and hash its record gives, and no file is unaccounted for. */
function audited(capture: string): void {
  const known = new Set(["capture.json", "admission.json", "critic-started.json", "unpersisted-receipt.json"]);
  for (const name of files(capture).filter((entry) => /^(check-\d{3}|critic)\.json$/.test(entry))) {
    known.add(name);
    const record = json(path.join(capture, name));
    for (const stream of [record.stdout, record.stderr, record.outputFile].filter((entry) => entry?.parts !== undefined)) {
      for (const part of stream.parts) {
        known.add(part.file);
        const bytes = readFileSync(path.join(capture, part.file));
        assert.deepEqual([bytes.length, sha256(bytes)], [part.bytes, part.sha256], part.file);
      }
    }
  }
  assert.deepEqual(files(capture).filter((entry) => !known.has(entry)), [], "every captured file is named by a record");
  if (process.platform !== "win32") {
    assert.equal(statSync(capture).mode & 0o777, 0o700);
    for (const name of files(capture)) assert.equal(statSync(path.join(capture, name)).mode & 0o777, 0o600, name);
  }
}
const raw = (capture: string, name: string): Buffer => readFileSync(path.join(capture, name));
const tag = (result: any): string => JSON.stringify({ ...result, stages: undefined });
function noCritic({ result, calls, status }: Reviewed, problem: string): void {
  assert.equal(status, 24, tag(result));
  assert.equal(result.problem, problem, tag(result));
  assert.equal(result.invocation.state, "not-invoked");
  assert.equal(calls.length, 0, "no critic was called");
  assert.equal(result.route, null);
  assert.deepEqual(files(result.artifacts.directory).filter((name) => /(^|\/)(packet|receipt-[^/]*)\.json$/.test(name)), [], "no packet or receipt was written");
}

/** Runs synchronous code with one node:fs function replaced, for faults no path arrangement can cause. */
function withFs(name: "writeSync" | "openSync", replace: (real: any) => any, body: () => void): void {
  const real = fs[name] as any;
  (fs as any)[name] = replace(real);
  syncBuiltinESMExports();
  try {
    body();
  } finally {
    (fs as any)[name] = real;
    syncBuiltinESMExports();
  }
}
const RUN = { index: 0, command: "c", candidate, cwd: work, startedAt: "", durationMs: 0, outcome: "exited", exitStatus: 37, timedOut: false, signal: null, errorCode: null } as const;
/** Every byte that is claimed is the original one, and the claims add up. */
function claimsHold(stream: any, whole: Buffer, read: (part: any) => Buffer): void {
  assert.deepEqual([stream.bytes, stream.sha256], [whole.length, sha256(whole)]);
  let end = 0;
  for (const part of stream.parts) {
    assert.ok(part.offset >= end, "no byte is counted twice");
    end = part.offset + part.bytes;
    assert.ok(read(part).equals(whole.subarray(part.offset, end)), `${part.file} at ${part.offset}`);
  }
  assert.equal(stream.omittedBytes, whole.length - stream.parts.reduce((sum: number, part: any) => sum + part.bytes, 0));
}

const LONG = Array.from({ length: 2000 }, (_line, index) => `line ${index}\n`).join("");
const longOutput = "i=0; while [ $i -lt 2000 ]; do echo \"line $i\"; i=$((i+1)); done";
const cases: Record<string, () => Promise<void>> = {
  "a failing check is kept and admitted under the usual rules": async () => {
    const { status, result, calls, capture } = await review([{ command: "echo out; echo err >&2; exit 3" }], { status: "LOOP" });
    assert.equal(status, 20, tag(result));
    assert.equal(result.route, "LOOP");
    assert.equal(calls.length, 1);
    const admitted = json(result.artifacts.packet).checkEvidence[0];
    assert.deepEqual([admitted.exitStatus, admitted.stdout, admitted.stderr], [3, "out\n", "err\n"]);
    assert.equal((await call(["verify", "--receipt", result.artifacts.receipt])).status, 0, "the receipt verifies on its own");
    audited(capture);
    assert.deepEqual([raw(capture, "check-000/stdout").toString(), raw(capture, "check-000/stderr").toString()], ["out\n", "err\n"]);
    const record = json(path.join(capture, "check-000.json"));
    assert.deepEqual([record.exitStatus, record.timedOut, record.outcome, record.candidate, record.command], [3, false, "exited", result.scope.candidate, "echo out; echo err >&2; exit 3"]);
    assert.equal(record.durationMs, admitted.durationMs);
    assert.equal(result.evidenceCapture.state, "persisted");
    assert.equal(json(path.join(capture, "admission.json")).packetSha256, result.verification.packetSha256);
  },

  "the whole output is kept beside a packet that cut it, and the critic is not shown it": async () => {
    const { status, result, calls, capture } = await review([{ command: longOutput }]);
    assert.equal(status, 0, tag(result));
    audited(capture);
    assert.equal(raw(capture, "check-000/stdout").toString(), LONG);
    assert.match(json(result.artifacts.packet).checkEvidence[0].stdout, /\.\.\.\[omitted \d+ of \d+ bytes/, "the packet keeps its own limit");
    assert.equal(calls.length, 1);
    const [given] = calls;
    assert.ok(!JSON.stringify(given).includes("capture-"), "neither arguments, packet nor working files name the capture");
    assert.deepEqual(given!.files.filter((name) => !name.startsWith("packet/")).sort(), ["judgment.schema.json", "packet", "packet.json", "required-verdicts.json"]);
    assert.deepEqual(files(path.dirname(result.artifacts.packet)), ["packet.json", path.basename(result.artifacts.receipt)].sort(), "the packet's directory gains no file");
  },

  "over budget after the checks: the refusal stands and every byte is kept": async () => {
    const reviewed = await review([{ command: longOutput }, { command: "echo second >&2; exit 4" }], {}, "claude", ["--max-packet-bytes", "5000"]);
    noCritic(reviewed, "packet-over-budget");
    const { result, capture } = reviewed;
    assert.match(result.detail, /^packet is \d+ canonical bytes; the limit is 5000\./);
    audited(capture);
    assert.equal(raw(capture, "check-000/stdout").toString(), LONG);
    assert.equal(raw(capture, "check-001/stderr").toString(), "second\n");
    assert.equal(json(path.join(capture, "check-001.json")).exitStatus, 4);
    const admission = json(path.join(capture, "admission.json"));
    assert.deepEqual([admission.state, admission.problem], ["refused", "packet-over-budget"]);
    assert.ok(result.nextAction.includes(capture), result.nextAction);
    assert.equal(json(result.artifacts.final).artifacts.capture, capture, "the saved result names it too");
    assert.ok((await reviewed.human()).includes("Evidence capture: persisted on this machine only"));
  },

  "over budget before the checks: nothing runs and nothing is captured": async () => {
    const marker = path.join(work, "early-marker");
    const reviewed = await review([{ command: `echo ran > '${marker}'` }], {}, "claude", ["--max-packet-bytes", "500"]);
    noCritic(reviewed, "packet-over-budget");
    assert.match(reviewed.result.detail, /No check was run\./);
    assert.equal(existsSync(marker), false);
    assert.equal(reviewed.result.evidenceCapture ?? null, null);
    assert.deepEqual(files(reviewed.out).filter((name) => name.includes("capture-")), []);
  },

  "output that is not UTF-8 is refused, with its exact bytes and the earlier check kept": async () => {
    const reviewed = await review([{ command: "echo first" }, { command: "printf 'ok \\377\\n'; printf '\\300\\257' >&2; exit 5" }, { command: "echo never" }]);
    noCritic(reviewed, "evidence-not-utf8");
    assert.match(reviewed.result.detail, /^check stdout and stderr: not valid UTF-8.*ended with status 5/);
    const { capture } = reviewed;
    audited(capture);
    assert.equal(raw(capture, "check-000/stdout").toString(), "first\n");
    assert.deepEqual([...raw(capture, "check-001/stdout")], [0x6f, 0x6b, 0x20, 0xff, 0x0a]);
    assert.deepEqual([...raw(capture, "check-001/stderr")], [0xc0, 0xaf]);
    assert.equal(json(path.join(capture, "check-001.json")).exitStatus, 5);
    assert.equal(existsSync(path.join(capture, "check-002.json")), false, "a check that did not run has no record");
    assert.equal(json(path.join(capture, "capture.json")).checks.length, 3, "and the capture says it was declared");
  },

  "a critic return that cannot be read is kept whole": async () => {
    const answer = Buffer.concat([Buffer.from("not json "), Buffer.alloc(9000, 0x78), Buffer.from([0xff, 0xfe]), Buffer.from(" end")]);
    const { status, result, calls, capture } = await review([{ command: "true" }], { stdout: base64(answer), stderr: base64("why\n") });
    assert.deepEqual([status, result.route, result.routeReason], [21, "BLOCKED", "invalid-judgment"], tag(result));
    assert.equal(calls.length, 1);
    audited(capture);
    assert.deepEqual(raw(capture, "critic/stdout"), answer);
    assert.equal(raw(capture, "critic/stderr").toString(), "why\n");
    const record = json(path.join(capture, "critic.json"));
    assert.deepEqual([record.runtime, record.version, record.execution.status, record.packetSha256], ["claude", "9.9.9 (stand-in)", "completed", result.verification.packetSha256]);
  },

  "a critic that fails or runs out of time keeps what it had written": async () => {
    const failed = await review([{ command: "true" }], { stdout: base64("partial"), stderr: base64("boom\n"), exit: 7 });
    assert.deepEqual([failed.status, failed.result.routeReason, failed.calls.length], [21, "reviewer-nonzero-exit", 1], tag(failed.result));
    audited(failed.capture);
    assert.deepEqual([raw(failed.capture, "critic/stdout").toString(), raw(failed.capture, "critic/stderr").toString()], ["partial", "boom\n"]);
    const late = await review([{ command: "true" }], { stdout: base64("so far"), sleep: true }, "claude", ["--reviewer-timeout-ms", "3000"]);
    assert.deepEqual([late.status, late.result.routeReason, late.calls.length], [21, "reviewer-timed-out", 1], tag(late.result));
    assert.equal(raw(late.capture, "critic/stdout").toString(), "so far");
    assert.equal(json(path.join(late.capture, "critic.json")).execution.failureReason, "timed-out");
  },

  "codex: its events and its unusable answer file are both kept": async () => {
    const answer = Buffer.concat([Buffer.from("{\"packageType\": "), Buffer.alloc(6000, 0x79), Buffer.from([0xff])]);
    const { status, result, calls, capture } = await review([{ command: "true" }], { stdout: base64("{\"type\":\"event\"}\n"), file: base64(answer) }, "codex");
    assert.deepEqual([status, result.routeReason, calls.length], [21, "invalid-judgment", 1], tag(result));
    audited(capture);
    assert.deepEqual(raw(capture, "critic/output"), answer);
    assert.equal(raw(capture, "critic/stdout").toString(), "{\"type\":\"event\"}\n");
  },

  "a link at the critic's output path is not followed": async () => {
    const secret = path.join(work, "elsewhere.txt");
    writeFileSync(secret, "not critic output\n");
    // The stand-in runs its step in the scratch directory, codex's output path.
    const reviewed = await review([{ command: "true" }], { step: `ln -s '${secret}' judgment.json`, stdout: base64("{}\n") }, "codex");
    const { capture, result, calls } = reviewed;
    // The answer was there and was not stored, so this is not persisted.
    assert.deepEqual([result.evidenceCapture.state, calls.length], ["incomplete", 1]);
    const critic = result.evidenceCapture.entries.find((entry: any) => entry.record === "critic");
    assert.deepEqual([critic.state, critic.path, critic.temporaryPath, critic.partialFiles], ["failed", path.join(capture, "critic.json"), undefined, undefined]);
    assert.match(critic.detail, /output file could not be opened, or is a link \(E[A-Z]+\); no complete copy/);
    assert.equal(json(path.join(capture, "critic.json")).outputFile.state, "failed");
    assert.equal(raw(capture, "critic/stdout").toString(), "{}\n", "the good stream is stored");
    audited(capture);
    assert.ok((await reviewed.human()).includes("critic: failed (the reviewer's output file could not be opened"));
    for (const name of files(capture)) assert.ok(!raw(capture, name).includes("not critic output"), name);
  },

  "no answer file is normal, and one that cannot be stored is not": async () => {
    const none = await review([{ command: "true" }], { stdout: base64("{}\n") }, "codex");
    assert.deepEqual([none.result.evidenceCapture.state, none.calls.length], ["persisted", 1]);
    assert.equal(json(path.join(none.capture, "critic.json")).outputFile.state, "missing");

    const identity = { runtime: "codex", version: null, packetSha256: "0", packetPath: "p", startedAt: "" };
    const save = (name: string, outputPath: string, blocked: RegExp) => {
      const capture = createFsEvidenceCapture({ baseDir: path.join(work, name), declared: {} });
      capture.open();
      withFs("openSync", (real) => (file: any, flags: any, ...rest: any[]) => {
        if (flags === "wx" && blocked.test(String(file))) throw new Error("ENOSPC: no space left on device");
        return real(file, flags, ...rest);
      }, () => capture.saveCriticReturn(identity, { durationMs: 0, execution: {}, stdout: Buffer.from("OUT"), stderr: Buffer.from("ERR"), decodedOnly: false, outputTruncated: false, outputPath }));
      const { directory, entries, state } = capture.summary() as { directory: string; entries: any[]; state: string };
      assert.deepEqual([state, entries[0].state], ["incomplete", "failed"]);
      return { directory, entry: entries[0] };
    };
    const answer = path.join(work, "answer.json");
    writeFileSync(answer, "ANSWER");
    const streamsKept = (directory: string) => {
      audited(directory);
      assert.deepEqual([raw(directory, "critic/stdout").toString(), raw(directory, "critic/stderr").toString()], ["OUT", "ERR"]);
      assert.equal(json(path.join(directory, "critic.json")).outputFile.state, "failed");
    };

    const stored = save("answer-temporary", answer, /critic\/output$/);
    streamsKept(stored.directory);
    assert.match(stored.entry.detail, /could not be stored \(ENOSPC/);
    assert.equal(readFileSync(path.join(stored.entry.temporaryPath, "output"), "utf8"), "ANSWER");
    rmSync(stored.entry.temporaryPath, { recursive: true });

    const lost = save("answer-lost", answer, /\/output$/);
    streamsKept(lost.directory);
    assert.equal(lost.entry.temporaryPath, undefined);
    assert.match(lost.entry.detail, /ENOSPC.*no complete copy of it was kept/);

    const directory = save("answer-directory", work, /never/);
    streamsKept(directory.directory);
    assert.match(directory.entry.detail, /not a regular file/);

    // critic.json fails in the capture, and the answer in the fallback.
    const fallback = save("answer-fallback", answer, /capture-[^/]*\/critic\.json$|\/output$/);
    assert.match(fallback.entry.detail, /ENOSPC.*in the temporary copy: .*could not be stored/);
    assert.equal(readFileSync(path.join(fallback.entry.temporaryPath, "critic/stdout"), "utf8"), "OUT");
    rmSync(fallback.entry.temporaryPath, { recursive: true });
  },

  "a cut that fails part way loses none of the tail": async () => {
    // A real write failure: a file-size limit stops the move, for any user.
    const limitBytes = 65536;
    const child = `const [module, base, rawDirectory] = process.argv.slice(1);
      const fs = await import("node:fs");
      const { createFsEvidenceCapture } = await import(module);
      const capture = createFsEvidenceCapture({ baseDir: base, declared: {}, limitBytes: ${limitBytes} });
      capture.open();
      fs.writeFileSync(capture.summary().directory + "/check-000", "");
      const [stdoutFd, stderrFd] = ["stdout", "stderr"].map((name) => fs.openSync(rawDirectory + "/" + name, "r+"));
      const run = ${JSON.stringify(RUN)}, raw = { stdoutFd, stderrFd, rawDirectory };
      capture.saveCheck(run, raw);
      const names = capture.retryCheck(run, raw);
      console.log(JSON.stringify({ names, entry: capture.summary().entries[0] }));`;
    const module = new URL("../src/adapters/fs-evidence-capture.ts", import.meta.url).href;
    for (const size of [limitBytes + 100, 200_000]) {
      for (const limited of [true, false]) {
        const whole = Buffer.alloc(size);
        for (let index = 0; index + 4 <= size; index += 4) whole.writeUInt32LE(index, index);
        const rawDirectory = mkdtempSync(path.join(work, "part-way-"));
        writeFileSync(path.join(rawDirectory, "stdout"), whole);
        writeFileSync(path.join(rawDirectory, "stderr"), "");
        // 48 blocks are 24 or 48 KiB, depending on the shell: past the head
        // and short of the end of the move either way.
        const ran = spawnSync("sh", ["-c", `${limited ? "ulimit -f 48; " : ""}exec "$0" "$@"`, process.execPath, "--input-type=module", "-e", child, module, path.join(rawDirectory, "base"), rawDirectory], { encoding: "utf8" });
        assert.equal(ran.status, 0, ran.stderr);
        const { names, entry } = JSON.parse(ran.stdout);
        const stream = entry.temporaryStreams.stdout;
        const left = readFileSync(path.join(rawDirectory, "stdout"));
        assert.deepEqual([names, entry.state, entry.check.exitStatus, stream.state], [["stdout", "stderr"], "failed", 37, "truncated"]);
        claimsHold(stream, whole, ({ fileOffset, bytes }) => left.subarray(fileOffset, fileOffset + bytes));
        const tailKept = stream.parts.reduce((sum: number, part: any) => sum + Math.max(0, part.offset + part.bytes - Math.max(part.offset, size - limitBytes * 3 / 4)), 0);
        assert.equal(tailKept, limitBytes * 3 / 4, "the whole tail is still there");
        assert.equal(left.length, limited ? size : limitBytes, "only a cut that worked shortens the file");
        assert.notEqual(left.equals(whole), true, "the move had begun");
        if (limited) {
          assert.match(stream.error, /not cut to the limit \(EFBIG/);
          assert.match(entry.detail, /was not cut: see temporaryStreams/);
        } else assert.equal(stream.error, undefined);
      }
    }
  },

  "after a cut that failed part way, a second write still stores the exact ends": async () => {
    const limitBytes = 64;
    // changed: bytes the failing write altered before it reported an error.
    for (const [size, changed] of [[70, 0], [70, 5], [400, 0], [400, 5]] as const) {
      for (const blocked of [false, true]) {
        const whole = Buffer.from(Array.from({ length: size }, (_byte, index) => (index * 7) % 256));
        const rawDirectory = mkdtempSync(path.join(work, "dirty-"));
        writeFileSync(path.join(rawDirectory, "stdout"), whole);
        writeFileSync(path.join(rawDirectory, "stderr"), "");
        const [stdoutFd, stderrFd] = ["stdout", "stderr"].map((name) => openSync(path.join(rawDirectory, name), "r+")) as [number, number];
        const capture = createFsEvidenceCapture({ baseDir: path.join(rawDirectory, "base"), declared: {}, limitBytes });
        capture.open();
        const { directory } = capture.summary() as { directory: string };
        writeFileSync(path.join(directory, "check-000"), "");
        assert.equal(capture.saveCheck(RUN, { stdoutFd, stderrFd, rawDirectory }), false);
        if (!blocked) rmSync(path.join(directory, "check-000"));
        let writes = 0;
        withFs("writeSync", (real) => (fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
          if (fd !== stdoutFd) return real(fd, buffer, offset, length, position);
          writes += 1;
          if (writes === 1) return real(fd, buffer, offset, 10, position);
          if (changed > 0) real(fd, buffer, offset, changed, position);
          throw new Error("EIO: i/o error, write");
        }, () => { assert.deepEqual(capture.retryCheck(RUN, { stdoutFd, stderrFd, rawDirectory }), blocked ? ["stdout", "stderr"] : []); });
        for (const fd of [stdoutFd, stderrFd]) closeSync(fd);
        const entry = capture.summary()?.entries[0] as any;
        if (blocked) {
          const left = readFileSync(path.join(rawDirectory, "stdout"));
          claimsHold(entry.temporaryStreams.stdout, whole, ({ fileOffset, bytes }) => left.subarray(fileOffset, fileOffset + bytes));
          assert.equal(entry.temporaryStreams.stdout.omittedBytes, size === 70 ? 6 : 10 + changed, "only what was overwritten is gone");
          assert.match(entry.temporaryStreams.stdout.error, /EIO/);
        } else {
          assert.equal(entry.state, "truncated");
          audited(directory);
          const { stdout } = json(path.join(directory, "check-000.json"));
          claimsHold(stdout, whole, ({ file }) => raw(directory, file));
          assert.equal(stdout.omittedBytes, size - limitBytes, "head and tail are complete");
        }
      }
    }
  },

  "a receipt that cannot be written: the critic's return and the receipt value are kept, unverified": async () => {
    // A file takes the run directory's place, which no privilege can write
    // into. chmod would not stop a run as root.
    const { status, result, calls, capture } = await review([{ command: "echo kept" }], (out) =>
      ({ step: `for run in "${out}"/review-*/*/packet.json; do run=$(dirname "$run"); mv "$run" "$run.aside"; echo blocked > "$run"; done` }));
    assert.equal(status, 24, tag(result));
    assert.equal(calls.length, 1);
    assert.deepEqual([result.route, result.failedStage, result.invocation.state], [null, "run", "invoked"]);
    assert.notEqual(result.verification.state, "verified");
    assert.equal(result.stages.run.receiptPersistence.problem, "receipt-write-failed");
    assert.match(result.stages.run.receiptPersistence.detail, /^(EEXIST|ENOTDIR)/);
    assert.match(result.nextAction, /Do not call a critic again without new authority/);
    assert.ok(result.nextAction.includes(capture), result.nextAction);
    audited(capture);
    assert.equal(JSON.parse(JSON.parse(raw(capture, "critic/stdout").toString()).result).status, "APPROVED");
    assert.deepEqual(json(path.join(capture, "unpersisted-receipt.json")), result.stages.run.receipt);
    assert.equal(raw(capture, "check-000/stdout").toString(), "kept\n");
  },

  "a capture that stops working is reported, with the raw output left in temporary storage": async () => {
    // The capture directory is replaced by a file, first during the critic
    // call and then during a check.
    const replace = (out: string) => `for dir in "${out}"/review-*/capture-*; do mv "$dir" "$dir.aside"; echo blocked > "$dir"; done`;
    const during = await review([{ command: "echo kept" }], (out) => ({ step: replace(out) }));
    assert.deepEqual([during.status, during.result.route, during.calls.length], [0, "APPROVED", 1], "the review itself is unaffected");
    assert.equal(during.result.evidenceCapture.state, "incomplete");
    const critic = during.result.evidenceCapture.entries.find((entry: any) => entry.record === "critic");
    assert.equal(critic.state, "failed");
    assert.equal(critic.path, undefined);
    assert.match(readFileSync(path.join(critic.temporaryPath, "critic/stdout"), "utf8"), /APPROVED/);

    // Only this case's captures match: its artifact directory is made first.
    const own = path.join(work, "in-check");
    mkdirSync(own);
    const inCheck = await review([{ command: `${replace(own)}; printf 'raw\\377'` }], {}, "claude", ["--out", own]);
    noCritic(inCheck, "evidence-not-utf8");
    const [check] = inCheck.result.evidenceCapture.entries;
    assert.deepEqual([check.record, check.state, check.path], ["check:0", "failed", undefined]);
    assert.deepEqual([...readFileSync(path.join(check.temporaryPath, "stdout"))], [0x72, 0x61, 0x77, 0xff]);
    assert.deepEqual(readdirSync(check.temporaryPath).sort(), ["stderr", "stdout"], "only the extraction was removed");
    assert.match(inCheck.result.nextAction, /not completely/);
  },

  "raw output left in temporary storage is cut to the limit, and the next check still runs": async () => {
    // A small limit, and a file where the first check's directory belongs, so
    // both writes fail for any user. The check also writes beside its output.
    const limitBytes = 64;
    const numbered = Array.from({ length: 100 }, (_line, index) => `${index + 100}\n`).join("");
    const checks = [{ command: "i=100; while [ $i -lt 200 ]; do echo $i; i=$((i+1)); done; printf small >&2; echo more > ../beside" }, { command: "echo second" }];
    const capture = createFsEvidenceCapture({ baseDir: path.join(work, "bounded"), declared: {}, limitBytes });
    const planted = () => path.join(capture.summary()?.directory as string, "check-000");
    const blocked = { ...capture, open: () => { const opened = capture.open(); writeFileSync(planted(), "in the way"); return opened; } };
    const run = (extra: object) => runDeclaredChecks({ repo: source, candidate, checks, outputLimitBytes: 100, ...extra });
    const [outcome, plain] = [run({ capture: blocked }), run({})];
    // The packet's text, with its count of the whole output, is unaffected.
    const texts = ({ checkEvidence }: typeof plain) => checkEvidence.map(({ stdout, stderr, exitStatus }) => ({ stdout, stderr, exitStatus }));
    assert.equal(outcome.ok, true, outcome.detail);
    assert.deepEqual(texts(outcome), texts(plain));
    assert.match(texts(plain)[0]?.stdout ?? "", /of 400 bytes/);

    const [first, second] = capture.summary()?.entries as any[];
    assert.deepEqual([first.state, first.path, first.partialFiles, second.state], ["failed", undefined, undefined, "persisted"]);
    assert.match(first.detail, /EEXIST.*not all of the output is left/);
    assert.deepEqual(readdirSync(first.temporaryPath).sort(), ["stderr", "stdout"], "nothing else stays, whatever the check wrote beside it");
    const left = readFileSync(path.join(first.temporaryPath, "stdout"), "utf8");
    assert.equal(left, numbered.slice(0, 16) + numbered.slice(-48));
    assert.deepEqual(first.temporaryStreams.stdout, {
      state: "truncated", bytes: 400, sha256: sha256(Buffer.from(numbered)), omittedBytes: 336,
      parts: [{ file: "stdout", fileOffset: 0, offset: 0, bytes: 16 }, { file: "stdout", fileOffset: 16, offset: 352, bytes: 48 }]
    });
    assert.equal(readFileSync(path.join(first.temporaryPath, "stderr"), "utf8"), "small", "a stream under the limit stays whole");
    assert.deepEqual(first.temporaryStreams.stderr, { state: "whole", bytes: 5, sha256: sha256(Buffer.from("small")), omittedBytes: 0, parts: [{ file: "stderr", fileOffset: 0, offset: 0, bytes: 5 }] });
    assert.equal(readFileSync(planted(), "utf8"), "in the way", "a file TORTURE did not make is not removed");
    assert.equal(raw(capture.summary()?.directory as string, "check-001/stdout").toString(), "second\n");
    rmSync(first.temporaryPath, { recursive: true });
  },

  "a check whose first write fails is stored by the second, without running again": async () => {
    const [limitBytes, ran] = [64, path.join(work, "ran-once")];
    const capture = createFsEvidenceCapture({ baseDir: path.join(work, "second-write"), declared: {}, limitBytes });
    const blocker = () => path.join(capture.summary()?.directory as string, "check-000.json");
    const roots: string[] = [];
    const cleared = {
      ...capture,
      // The record's own name is taken, so the streams are copied first and
      // that partial copy has to go before the second write.
      open: () => { const opened = capture.open(); writeFileSync(blocker(), "in the way"); return opened; },
      retryCheck: (...args: Parameters<typeof capture.retryCheck>) => {
        roots.push(args[1].rawDirectory);
        assert.equal(existsSync(path.dirname(blocker()) + "/check-000"), false, "the partial copy is gone");
        assert.deepEqual(readdirSync(args[1].rawDirectory).sort(), ["stderr", "stdout"], "the extraction is gone before the second write");
        renameSync(blocker(), path.join(work, "moved-blocker"));
        return capture.retryCheck(...args);
      }
    };
    const outcome = runDeclaredChecks({ repo: source, candidate, capture: cleared, checks: [{ command: `echo ran >> '${ran}'; printf 'start%0200d' 7; printf end` }] });
    assert.equal(outcome.ok, true, outcome.detail);
    const whole = Buffer.from(`start${"7".padStart(200, "0")}end`);
    assert.equal(outcome.checkEvidence[0]?.stdout, whole.toString());
    assert.equal(readFileSync(ran, "utf8"), "ran\n");
    const { directory, entries } = capture.summary() as { directory: string; entries: any[] };
    assert.deepEqual([entries.length, entries[0].state, entries[0].temporaryPath], [1, "truncated", undefined]);
    assert.match(entries[0].detail, /second attempt.*EEXIST/);
    audited(directory);
    const { stdout } = json(path.join(directory, "check-000.json"));
    assert.deepEqual([stdout.state, stdout.bytes, stdout.sha256, stdout.omittedBytes], ["truncated", whole.length, sha256(whole), whole.length - limitBytes]);
    assert.deepEqual(stdout.parts.map((part: any) => part.offset), [0, whole.length - 48]);
    assert.ok(Buffer.concat([raw(directory, "check-000/stdout.head"), raw(directory, "check-000/stdout.tail")]).equals(Buffer.concat([whole.subarray(0, 16), whole.subarray(-48)])));
    assert.equal(existsSync(roots[0] as string), false, "no raw copy is left once it is stored");
  },

  "cutting at and just over the limit keeps the exact ends": async () => {
    // Over 1 MiB, so the tail moves in several overlapping steps.
    const limitBytes = 4 * 1024 * 1024;
    for (const extra of [0, 1, 70_000]) {
      const whole = Buffer.alloc(limitBytes + extra, 0);
      for (let index = 0; index < whole.length; index += 4) whole.writeUInt32LE(index, Math.min(index, whole.length - 4));
      const rawDirectory = mkdtempSync(path.join(work, "cut-"));
      for (const [name, content] of [["stdout", whole], ["stderr", ""]] as const) writeFileSync(path.join(rawDirectory, name), content);
      const [stdoutFd, stderrFd] = ["stdout", "stderr"].map((name) => openSync(path.join(rawDirectory, name), "r+")) as [number, number];
      const capture = createFsEvidenceCapture({ baseDir: path.join(work, `cut-out-${extra}`), declared: {}, limitBytes });
      capture.open();
      writeFileSync(path.join(capture.summary()?.directory as string, "check-000"), "");
      const run = { index: 0, command: "c", candidate, cwd: work, startedAt: "", durationMs: 0, outcome: "exited", exitStatus: 0, timedOut: false, signal: null, errorCode: null } as const;
      const output = { stdoutFd, stderrFd, rawDirectory };
      assert.equal(capture.saveCheck(run, output), false);
      assert.ok(readFileSync(path.join(rawDirectory, "stdout")).equals(whole), "nothing is cut before the retry");
      assert.deepEqual(capture.retryCheck(run, output), ["stdout", "stderr"]);
      for (const fd of [stdoutFd, stderrFd]) closeSync(fd);
      const expected = extra === 0 ? whole : Buffer.concat([whole.subarray(0, limitBytes / 4), whole.subarray(-limitBytes * 3 / 4)]);
      assert.ok(readFileSync(path.join(rawDirectory, "stdout")).equals(expected), `${extra} bytes over`);
      const stream = capture.summary()?.entries[0]?.temporaryStreams?.stdout as any;
      assert.deepEqual([stream.bytes, stream.sha256, stream.omittedBytes], [whole.length, sha256(whole), extra]);
    }
  },

  "a check's command and status outlive a failed capture when the packet is refused or cannot be written": async () => {
    // Over budget, through review: the capture directory is replaced by a file.
    const refusedOut = path.join(work, "status-refused");
    mkdirSync(refusedOut);
    const refusedCommand = `for dir in "${refusedOut}"/review-*/capture-*; do mv "$dir" "$dir.aside"; echo blocked > "$dir"; done; ${longOutput}; exit 37`;
    const refused = await review([{ command: refusedCommand }], {}, "claude", ["--out", refusedOut, "--max-packet-bytes", "5000"]);
    noCritic(refused, "packet-over-budget");
    // Neither the capture nor a packet can be written: --out itself is replaced.
    const target = path.join(work, "status-unwritten");
    const unwrittenCommand = `mv '${target}' '${target}.aside'; echo blocked > '${target}'; echo important-output; exit 37`;
    const { intent } = fixture([{ command: unwrittenCommand }]);
    const unwritten = await call(["run", "--intent", intent, "--prepare-only", "--out", target]);
    const unwrittenResult = JSON.parse(unwritten.stdout);
    assert.deepEqual([unwritten.status, unwrittenResult.problem, unwrittenResult.prepared], [1, "internal-error", false]);
    for (const [entries, command, stdout] of [
      [refused.result.evidenceCapture.entries, refusedCommand, LONG],
      [unwrittenResult.evidenceCapture.entries, unwrittenCommand, "important-output\n"]
    ]) {
      const [entry] = entries;
      assert.deepEqual([entry.record, entry.state], ["check:0", "failed"]);
      const { index, command: ran, candidate: commit, outcome, exitStatus, timedOut, signal } = entry.check;
      assert.deepEqual({ index, ran, commit, outcome, exitStatus, timedOut, signal }, { index: 0, ran: command, commit: candidate, outcome: "exited", exitStatus: 37, timedOut: false, signal: null });
      assert.equal(readFileSync(path.join(entry.temporaryPath, "stdout"), "utf8"), stdout);
      assert.equal(JSON.stringify(entry).includes("line 1000"), false, "the raw output is not repeated in the entry");
    }
    assert.equal(json(refused.result.artifacts.final).evidenceCapture.entries[0].check.exitStatus, 37, "the saved result holds it");
    assert.ok((await refused.human()).includes(`check ${JSON.stringify(refusedCommand)} ended with status 37`));
  },

  "trouble with one stream does not drop what is known of the other": async () => {
    const limitBytes = 64;
    const long = Buffer.from("0123456789".repeat(20));
    const run = RUN;
    // A descriptor without read access cannot be measured, and one without
    // write access can be neither moved nor shortened, for any user.
    const attempt = (name: string, stdoutMode: string, stderrMode: string) => {
      const rawDirectory = mkdtempSync(path.join(work, "stream-"));
      for (const stream of ["stdout", "stderr"]) writeFileSync(path.join(rawDirectory, stream), long);
      const [stdoutFd, stderrFd] = [openSync(path.join(rawDirectory, "stdout"), stdoutMode), openSync(path.join(rawDirectory, "stderr"), stderrMode)];
      const capture = createFsEvidenceCapture({ baseDir: path.join(work, name), declared: {}, limitBytes });
      capture.open();
      writeFileSync(path.join(capture.summary()?.directory as string, "check-000"), "in the way");
      assert.equal(capture.saveCheck(run, { stdoutFd, stderrFd, rawDirectory }), false);
      assert.deepEqual(capture.summary()?.entries[0]?.check, run);
      assert.deepEqual(capture.retryCheck(run, { stdoutFd, stderrFd, rawDirectory }), ["stdout", "stderr"]);
      for (const fd of [stdoutFd, stderrFd]) closeSync(fd);
      const entry = capture.summary()?.entries[0] as any;
      assert.deepEqual([entry.state, entry.check, entry.temporaryPath], ["failed", run, rawDirectory]);
      assert.match(entry.detail, /see temporaryStreams/);
      return { ...entry.temporaryStreams, left: (stream: string) => readFileSync(path.join(rawDirectory, stream)) };
    };
    const cut = {
      state: "truncated", bytes: 200, sha256: sha256(long), omittedBytes: 136,
      parts: [{ file: "stdout", fileOffset: 0, offset: 0, bytes: 16 }, { file: "stdout", fileOffset: 16, offset: 152, bytes: 48 }]
    };
    const unread = attempt("stderr-unread", "r+", "a");
    assert.deepEqual(unread.stdout, cut);
    assert.ok(unread.left("stdout").equals(Buffer.concat([long.subarray(0, 16), long.subarray(-48)])));
    assert.deepEqual([unread.stderr.state, unread.stderr.file, unread.stderr.bytes, unread.stderr.sha256], ["unmeasured", "stderr", undefined, undefined]);
    assert.match(unread.stderr.error, /EBADF/);
    assert.ok(unread.left("stderr").equals(long), "a file that could not be read is left as it is");

    const uncut = attempt("stderr-uncut", "r+", "r");
    assert.deepEqual(uncut.stdout, cut);
    assert.match(uncut.stderr.error, /not cut to the limit \(EBADF/);
    assert.deepEqual([uncut.stderr.state, uncut.stderr.omittedBytes, uncut.left("stderr").equals(long)], ["whole", 0, true]);
    assert.deepEqual([uncut.stderr.bytes, uncut.stderr.sha256], [200, sha256(long)]);
    for (const { fileOffset, offset, bytes } of uncut.stderr.parts) {
      assert.ok(uncut.left("stderr").subarray(fileOffset, fileOffset + bytes).equals(long.subarray(offset, offset + bytes)), "each range is where the entry says");
    }
  },

  "raw output whose path the check replaced is not reported as kept": async () => {
    const capture = createFsEvidenceCapture({ baseDir: path.join(work, "replaced"), declared: {} });
    const blocked = { ...capture, open: () => { const opened = capture.open(); writeFileSync(path.join(capture.summary()?.directory as string, "check-000"), ""); return opened; } };
    const outcome = runDeclaredChecks({ repo: source, candidate, capture: blocked, checks: [{ command: "echo real; rm ../stdout; echo other > ../stdout; echo err >&2" }] });
    assert.equal(outcome.checkEvidence[0]?.stdout, "real\n");
    const entry = capture.summary()?.entries[0] as any;
    assert.deepEqual(entry.temporaryStreams.stdout, { state: "missing", bytes: 5, sha256: sha256(Buffer.from("real\n")), omittedBytes: 5, parts: [] });
    assert.match(entry.detail, /not all of the output is left/);
    assert.deepEqual(readdirSync(entry.temporaryPath), ["stderr"], "a file that is not the output is not left under its name");
    rmSync(entry.temporaryPath, { recursive: true });
  },

  "a critic return that is stored only in part names the files that are left": async () => {
    const identity = { runtime: "claude", version: null, packetSha256: "0", packetPath: "p", startedAt: "" };
    const returned = { durationMs: 0, execution: {}, stdout: Buffer.from("OUT"), stderr: Buffer.from("ERR"), decodedOnly: false, outputTruncated: false, outputPath: path.join(work, "no-output") };
    const previous = process.env.TMPDIR;
    const partial = (name: string) => {
      const capture = createFsEvidenceCapture({ baseDir: path.join(work, name), declared: {} });
      capture.open();
      const { directory } = capture.summary() as { directory: string };
      writeFileSync(path.join(directory, "critic.json"), "in the way");
      capture.saveCriticReturn(identity, returned);
      const entry = capture.summary()?.entries[0] as any;
      assert.equal(entry.state, "failed");
      assert.deepEqual(entry.partialFiles, ["critic/stdout", "critic/stderr"].map((file) => path.join(directory, file)));
      assert.deepEqual(entry.partialFiles.map((file: string) => readFileSync(file, "utf8")), ["OUT", "ERR"]);
      return entry;
    };
    try {
      process.env.TMPDIR = path.join(work, "no-such-directory");
      assert.equal(partial("no-temporary").temporaryPath, undefined);
      process.env.TMPDIR = temporary;
      assert.equal(readFileSync(path.join(partial("with-temporary").temporaryPath, "critic/stdout"), "utf8"), "OUT");
    } finally {
      if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous;
    }
  },

  "storage that is unusable from the start stops before any check": async () => {
    const marker = path.join(work, "storage-marker");
    const { out, intent, log } = fixture([{ command: `echo ran > '${marker}'` }]);
    writeFileSync(out, "a file, not a directory\n");
    const outcome = await call(["run", "--intent", intent, "--reviewer", "claude", "--out", out], { STUB_LOG: log });
    const result = JSON.parse(outcome.stdout);
    assert.deepEqual([existsSync(marker), criticCalls(log).length], [false, 0], "nothing ran, so nothing was lost");
    assert.deepEqual([outcome.status, result.problem, result.reviewerInvocation, result.route], [21, "capture-storage-unavailable", "not-invoked", null]);
    assert.equal(readFileSync(out, "utf8"), "a file, not a directory\n");
  },

  "a stopped check keeps what it had printed": async () => {
    const marker = path.join(work, "cancel-marker");
    const { out, intent } = fixture([{ command: `echo before; echo ran > '${marker}'; sleep 60` }]);
    const child = spawn(process.execPath, [cli, "run", "--intent", intent, "--prepare-only", "--out", out], { cwd: work, env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    const closed = new Promise((resolve) => child.once("close", resolve));
    for (const deadline = Date.now() + 30_000; !existsSync(marker);) {
      assert.ok(Date.now() < deadline, "the check started");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // The run is synchronous and so ends by itself; only its helper is told.
    const helper = spawnSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" }).stdout.trim().split("\n")[0];
    process.kill(Number(helper), "SIGTERM");
    await closed;
    const result = JSON.parse(stdout);
    assert.equal(result.problem, "check-cancelled", stdout);
    const capture = result.evidenceCapture.directory;
    audited(capture);
    assert.equal(raw(capture, "check-000/stdout").toString(), "before\n");
    assert.equal(json(path.join(capture, "check-000.json")).outcome, "cancelled");
  },

  "output over the retention limit is cut with its real size and hash": async () => {
    const size = 70_000_000;
    const { out, intent } = fixture([{ command: `printf start; head -c ${size} /dev/zero; printf end` }]);
    const outcome = await call(["run", "--intent", intent, "--prepare-only", "--out", out]);
    const result = JSON.parse(outcome.stdout);
    assert.equal(outcome.status, 0, outcome.stdout.slice(0, 500));
    assert.equal(result.evidenceCapture.state, "incomplete");
    const capture = result.evidenceCapture.directory;
    audited(capture);
    const { stdout } = json(path.join(capture, "check-000.json"));
    const whole = Buffer.concat([Buffer.from("start"), Buffer.alloc(size), Buffer.from("end")]);
    assert.deepEqual([stdout.state, stdout.bytes, stdout.sha256], ["truncated", whole.length, sha256(whole)]);
    const [head, tail] = [raw(capture, "check-000/stdout.head"), raw(capture, "check-000/stdout.tail")];
    assert.ok(head.equals(whole.subarray(0, head.length)) && tail.equals(whole.subarray(whole.length - tail.length)));
    assert.equal(stdout.omittedBytes, whole.length - head.length - tail.length);
    assert.equal(head.length + tail.length, 64 * 1024 * 1024);
  },

  "cycles that share an artifact directory at the same time do not share a capture": async () => {
    const { out, intent } = fixture([{ command: "echo $$; sleep 1" }]);
    const results = await Promise.all([0, 1, 2].map(() => new Promise<any>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "run", "--intent", intent, "--prepare-only", "--out", out], { cwd: work, env, stdio: ["ignore", "pipe", "ignore"] });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.once("error", reject);
      child.once("close", () => resolve(JSON.parse(stdout)));
    })));
    const directories = results.map((result) => result.evidenceCapture.directory);
    assert.equal(new Set(directories).size, 3);
    for (const [index, result] of results.entries()) {
      assert.equal(result.prepared, true, JSON.stringify(result));
      audited(directories[index]);
      assert.equal(raw(directories[index], "check-000/stdout").toString(), json(result.packetPath).checkEvidence[0].stdout, "each capture is its own cycle's");
    }
  }
};

let failures = 0;
const queue = Object.entries(cases);
try {
  // Each case has its own artifact directory, critic log and markers.
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [name, body] = next;
      try {
        await body();
        console.log(`ok - ${name}`);
      } catch (error) {
        failures += 1;
        console.log(`not ok - ${name}\n  ${error instanceof Error ? error.message.split("\n").slice(0, 12).join("\n  ") : String(error)}`);
      }
    }
  }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${Object.keys(cases).length - failures}/${Object.keys(cases).length} evidence capture cases passed`);
if (failures > 0) process.exitCode = 1;
