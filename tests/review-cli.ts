// Focused tests for the `torture review` terminal adapter (src/review-cli.ts):
// argument parsing, explicit stdin input, the no-prompt default (also on a
// terminal), JSON and human projections of core results, the interactive
// scope callback and prompt cancellation. The review core is replaced by a
// fake that records the request and returns a fixed outcome, so these cases
// pin only what the adapter does with a result: lifecycle, verification and
// route promotion are the core's and are tested in tests/review.ts.
//
// Subprocess cases run the real CLI and core up to cancellation or semantic
// pre-validation, which stop before any repository access. No
// reviewer CLI is executed and no critic is invoked anywhere here.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, getEventListeners } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import { review, reviewInputViolations } from "../src/review.ts";
import { parseReviewArgs, renderHuman, REVIEW_USAGE, ROUTE_LABELS, runReviewCommand, type ReviewCliDependencies } from "../src/review-cli.ts";
import type { ReviewDependencies, ReviewOutcome, ReviewRequest, ReviewScope } from "../src/review-types.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "src", "cli.ts");
// Outside the checkout, so a non-repository cwd does not inherit its Git root.
const work = mkdtempSync(path.join(tmpdir(), "torture-review-cli-"));

const SEMANTICS = {
  mission: "Retry HTTP 503 responses at most twice.",
  acceptanceCriteria: ["503 is retried at most twice"],
  intentSource: "harness",
  workerClaims: ["Only 503 responses are retried"],
  checks: [{ command: "npm test" }]
};

const SCOPE: ReviewScope = {
  token: "a".repeat(64),
  source: "/src/repo",
  base: "1".repeat(40),
  originalCandidate: "1".repeat(40),
  candidate: "2".repeat(40),
  candidateTree: "3".repeat(40),
  temporaryCommit: true,
  changedFiles: ["src/retry.ts"],
  includedUntracked: ["notes/todo.txt"],
  omittedEvidence: ["submodule vendor/lib has uncommitted changes"],
  inputSha256: "4".repeat(64),
  ignoredFiles: "Ignored files are not enumerated or included."
};

const ROUTE_EXITS = { APPROVED: 0, LOOP: 20, BLOCKED: 21, ESCALATE: 22 } as const;

function verifiedResult(route: keyof typeof ROUTE_EXITS): Record<string, unknown> {
  return {
    command: "review",
    status: "review-completed",
    exitCode: ROUTE_EXITS[route],
    route,
    routeReason: route === "APPROVED" ? "approved" : `critic-${route.toLowerCase()}`,
    findings: route === "APPROVED" ? [] : [{
      severity: "high", faultDomain: "candidate", confidence: "high",
      issue: `issue for ${route}`, evidence: "e", requiredAction: `act on ${route}`, requiredEvidence: "r", suggestedResolution: "s"
    }],
    lifecycle: { state: "verified", reasons: [] },
    verification: { state: "verified", receiptPath: "/runs/review-x/receipt.json", packetPath: "/runs/review-x/packet.json" },
    invocation: { state: route === "BLOCKED" ? "not-invoked" : "invoked" },
    checks: [{ command: "npm test", exitStatus: route === "LOOP" ? 1 : 0, timedOut: false }],
    scope: SCOPE,
    cleanup: { command: "cleanup-subject", cleanup: "removed", exitCode: 0 },
    needsInput: [],
    artifacts: { directory: "/runs/review-x", receipt: "/runs/review-x/receipt.json" },
    authority: { statement: "TORTURE grants no authority to repair." },
    nextAction: "Inspect the verified review and decide the next action.",
    stages: { handoff: { exitCode: 0, result: { provenance: { reviewer: { runtime: "claude", version: "9.9.9" } } } } }
  };
}

const NEEDS_SCOPE: Record<string, unknown> = {
  command: "review", status: "needs-input", exitCode: 23, route: null, routeReason: null, findings: null,
  lifecycle: { state: "incomplete" }, verification: { state: "none" }, invocation: { state: "not-invoked" },
  checks: [], scope: SCOPE, cleanup: { cleanup: "removed" },
  needsInput: [{ field: "acceptScope", detail: "Inspect the actual scope and omissions, then resubmit with this scope token." }],
  problem: "scope-acceptance-required", detail: "No checks or critic were invoked.",
  nextAction: "Inspect the retained stage records and resolve the reported problem."
};

// A completed but unverified run: its raw route must stay in stages only.
const UNVERIFIED: Record<string, unknown> = {
  command: "review", status: "operational-failure", exitCode: 24, route: null, routeReason: null, findings: null,
  lifecycle: { state: "incomplete", reasons: ["receipt-unpersisted"] }, verification: { state: "packet-only" },
  invocation: { state: "invoked" }, checks: [], scope: SCOPE, cleanup: { cleanup: "removed" }, needsInput: [],
  problem: "review-unverified", detail: "A verified durable review and matching handoff are required.",
  stages: { run: { route: "APPROVED", routeReason: "approved" } },
  nextAction: "Inspect the retained stage records."
};

// A verified review whose cleanup was refused: the route survives, exit 24.
const CLEANUP_REFUSED: Record<string, unknown> = {
  ...verifiedResult("BLOCKED"),
  status: "operational-failure", exitCode: 24, problem: "cleanup-refused",
  detail: "Ownership-guarded cleanup did not complete.",
  cleanup: { command: "cleanup-subject", cleanup: "refused", problem: "marker-mismatch", exitCode: 21 }
};

class Capture extends Writable {
  text = "";
  isTTY?: boolean;
  onWrite?: (chunk: string) => void;
  override _write(chunk: Buffer | string, _encoding: BufferEncoding, done: () => void): void {
    const value = chunk.toString();
    this.text += value;
    this.onWrite?.(value);
    done();
  }
}

interface Harness {
  calls: { request: ReviewRequest; deps: ReviewDependencies }[];
  out: Capture;
  err: Capture;
  stdin: PassThrough & { isTTY?: boolean };
  signals: EventEmitter;
  deps: ReviewCliDependencies;
}

/** A fake core: records the request, optionally calls acceptScope, returns an outcome. */
function harness(options: {
  outcome?: (accepted: boolean | undefined, request: ReviewRequest) => ReviewOutcome;
  scope?: ReviewScope;
  tty?: boolean;
  answers?: string[];
  throws?: Error;
} = {}): Harness {
  const calls: Harness["calls"] = [];
  const out = new Capture();
  const err = new Capture();
  const stdin = new PassThrough() as PassThrough & { isTTY?: boolean };
  if (options.tty === true) {
    stdin.isTTY = true;
    out.isTTY = true;
  }
  // Feed one answer per prompt, only when a prompt is written, so readline
  // never receives a line before its question is pending.
  const answers = [...(options.answers ?? [])];
  err.onWrite = (chunk) => {
    if (/(: |> )$/.test(chunk) && answers.length > 0) {
      const answer = answers.shift() as string;
      setImmediate(() => stdin.write(`${answer}\n`));
    }
  };
  const signals = new EventEmitter();
  const deps: ReviewCliDependencies = {
    stdin, stdout: out, stderr: err, signals: signals as unknown as ReviewCliDependencies["signals"], cwd: work,
    reviewInputViolations: (input) => {
      const value = input as Record<string, unknown> | undefined;
      return ["mission", "acceptanceCriteria", "intentSource", "workerClaims", "checks"]
        .filter((key) => value === undefined || value === null || typeof value !== "object" || value[key] === undefined)
        .map((key) => ({ rule: `intent.schema.${key}`, detail: "missing" }));
    },
    review: async (request, coreDeps) => {
      calls.push({ request, deps: coreDeps });
      if (options.throws !== undefined) throw options.throws;
      let accepted: boolean | undefined;
      if (options.scope !== undefined && coreDeps.acceptScope !== undefined) accepted = await coreDeps.acceptScope(options.scope);
      return (options.outcome ?? (() => ({ exitCode: 23, result: NEEDS_SCOPE })))(accepted, request);
    }
  };
  return { calls, out, err, stdin, signals, deps };
}

function outcomeOf(result: Record<string, unknown>): () => ReviewOutcome {
  return () => ({ exitCode: result.exitCode as number, result });
}

function inputFile(value: unknown): string {
  const file = path.join(work, `input-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

function onlyJson(out: Capture): Record<string, unknown> {
  return JSON.parse(out.text) as Record<string, unknown>;
}

function runCli(args: string[], options: { cwd?: string } = {}): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: options.cwd ?? work, encoding: "utf8", timeout: 20000, input: "" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The actual CLI, with stdin kept open and a handshake when its reader starts. */
async function cancelPendingStdin(signal: "SIGINT" | "SIGTERM"): Promise<void> {
  const directory = mkdtempSync(path.join(work, "stdin-cancel-"));
  const temporary = path.join(directory, "temporary");
  const binaries = path.join(directory, "bin");
  const artifacts = path.join(directory, "artifacts");
  const invoked = path.join(directory, "unexpected-invocation");
  mkdirSync(temporary);
  mkdirSync(binaries);
  // No real Git or reviewer can run, even if this early-input path regresses.
  for (const binary of ["git", "codex", "claude"]) {
    writeFileSync(path.join(binaries, binary), `#!/bin/sh\nprintf invoked >> '${invoked}'\nexit 97\n`, { mode: 0o700 });
  }
  const bootstrap = path.join(directory, "stdin-ready.mjs");
  writeFileSync(bootstrap, `
    process.stdin.on('newListener', function reading(event) {
      if (event !== 'readable') return;
      process.stdin.off('newListener', reading);
      setImmediate(() => process.send('stdin-reading', () => process.disconnect()));
    });
  `);
  const child = spawn(process.execPath, ["--import", bootstrap, cli, "review", "--current", "--reviewer", "codex", "--input", "-", "--json", "--out", artifacts], {
    cwd: directory,
    env: { ...process.env, PATH: binaries, TMPDIR: temporary, TORTURE_HOME: artifacts },
    stdio: ["pipe", "pipe", "pipe", "ipc"]
  });
  let stdout = "";
  let stderr = "";
  let sent = false;
  let timedOut = false;
  let cancellationDeadline: ReturnType<typeof setTimeout> | undefined;
  const killOwnedChild = () => { timedOut = true; child.kill("SIGKILL"); };
  const startupDeadline = setTimeout(killOwnedChild, 15000);
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  child.on("message", (message) => {
    if (message !== "stdin-reading" || sent) return;
    sent = true;
    clearTimeout(startupDeadline);
    cancellationDeadline = setTimeout(killOwnedChild, 3000);
    child.kill(signal);
  });
  try {
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, exitSignal) => resolve({ code, signal: exitSignal }));
      child.stdin!.write('{"mission":'); // Partial JSON; deliberately no EOF.
    });
    assert.equal(sent, true, `stdin readiness handshake missing: ${stderr}`);
    assert.equal(timedOut, false, `${signal}: CLI did not exit within 3000 ms of cancellation; killed owned child (${result.signal})`);
    assert.equal(result.code, 24, `${signal}: ${stdout}\n${stderr}`);
    assert.equal(result.signal, null);
    const outcome = JSON.parse(stdout) as Record<string, unknown>;
    assert.equal(outcome.status, "operational-failure");
    assert.equal(outcome.problem, "aborted");
    assert.equal(outcome.route, null);
    assert.deepEqual(outcome.invocation, { state: "not-invoked" });
    assert.deepEqual(outcome.checks, []);
    assert.deepEqual(outcome.cleanup, { state: "not-prepared" });
    assert.deepEqual(outcome.stages, {});
    assert.deepEqual(outcome.artifacts, {});
    assert.equal(stderr, "");
    assert.equal(existsSync(invoked), false, "no Git or reviewer command ran");
    assert.equal(existsSync(artifacts), false, "no preparation or run artifacts were created");
    assert.deepEqual(readdirSync(temporary), [], "no prepared subject was created or leaked");
  } finally {
    clearTimeout(startupDeadline);
    clearTimeout(cancellationDeadline);
    child.stdin!.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}

// A real pseudo-terminal through the system `script` utility, when present.
function runUnderPty(args: string[]): { status: number | null; output: string } | null {
  const command = [process.execPath, cli, ...args].map((part) => `'${part.replace(/'/g, "'\\''")}'`).join(" ");
  let spawned;
  // script(1) needs a terminal-capable or null stdin, not a socket.
  const nullInput = openSync("/dev/null", "r");
  if (process.platform === "darwin") {
    spawned = spawnSync("script", ["-q", "/dev/null", "sh", "-c", `${command}; echo "exit=$?"`], { cwd: work, encoding: "utf8", timeout: 20000, stdio: [nullInput, "pipe", "pipe"] });
  } else if (process.platform === "linux") {
    spawned = spawnSync("script", ["-qec", `${command}; echo "exit=$?"`, "/dev/null"], { cwd: work, encoding: "utf8", timeout: 20000, stdio: [nullInput, "pipe", "pipe"] });
  } else {
    closeSync(nullInput);
    return null;
  }
  closeSync(nullInput);
  if (spawned.error !== undefined && (spawned.error as NodeJS.ErrnoException).code === "ENOENT") return null;
  return { status: spawned.status, output: `${spawned.stdout ?? ""}${spawned.stderr ?? ""}` };
}

const asyncCases: Record<string, () => Promise<void> | void> = {
  "parser refuses duplicated, unknown, valueless and conflicting options"() {
    const refused: [string[], RegExp][] = [
      [["--base", "main", "--base", "dev"], /--base may be given once/],
      [["--json", "--json"], /--json may be given once/],
      [["--frobnicate"], /unknown option/],
      [["--reviewer"], /--reviewer needs a value/],
      [["--reviewer", ""], /--reviewer needs a value/],
      [["--reviewer", "--json"], /--reviewer needs a value/],
      [["--input", "-x"], /--input needs a value/],
      [["--current", "--candidate", "abc"], /cannot be combined with --current/],
      [["--interactive", "--json"], /choose one/],
      [["--interactive", "--accept-scope", "t"], /alternative ways/],
      [["--interactive", "--input", "-"], /--input - reads stdin/],
      [["--max-packet-bytes", "0"], /positive integer/],
      [["--reviewer-timeout-ms", "1.5"], /positive integer/],
      [["--expect-version", "latest"], /--expect-version needs a version/],
      [["--base", "main", "--help"], /--help takes no other options/]
    ];
    for (const [argv, message] of refused) {
      const parsed = parseReviewArgs(argv);
      assert.equal(parsed.ok, false, argv.join(" "));
      assert.match((parsed as { message?: string }).message ?? "", message, argv.join(" "));
    }
    const accepted = parseReviewArgs(["--current", "--base", "main", "--input", "-", "--reviewer", "claude", "--max-packet-bytes", "1000", "--reviewer-timeout-ms", "5000", "--expect-version", "0.3.1", "--json"]);
    assert.equal(accepted.ok, true);
  },

  async "usage error with --json prints one machine-readable document and exits 64"() {
    const h = harness();
    const code = await runReviewCommand(["--json", "--bogus"], h.deps);
    assert.equal(code, 64);
    const doc = onlyJson(h.out);
    assert.equal(doc.status, "usage-error");
    assert.equal(doc.exitCode, 64);
    assert.match(String(doc.detail), /unknown option/);
    assert.equal(h.calls.length, 0);
  },

  async "usage error without --json writes usage to stderr only"() {
    const h = harness();
    assert.equal(await runReviewCommand(["--current", "--candidate", "x"], h.deps), 64);
    assert.equal(h.out.text, "");
    assert.match(h.err.text, /usage:\n  torture review/);
  },

  async "--help prints usage on stdout and exits 0"() {
    const h = harness();
    assert.equal(await runReviewCommand(["--help"], h.deps), 0);
    assert.match(h.out.text, /--accept-scope <token>/);
    assert.match(h.out.text, /Exit 23 needs input/);
  },

  async "--input - reads semantic JSON from stdin explicitly"() {
    const h = harness();
    h.stdin.end(JSON.stringify(SEMANTICS));
    const code = await runReviewCommand(["--base", "main", "--reviewer", "claude", "--input", "-", "--json"], h.deps);
    assert.equal(code, 23);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0]?.request.input, SEMANTICS);
    assert.equal(h.calls[0]?.request.base, "main");
    assert.equal(h.calls[0]?.request.reviewer, "claude");
    assert.equal(getEventListeners(h.calls[0]!.deps.signal!, "abort").length, 0);
  },

  async "invalid stdin JSON is needs-input before the core runs"() {
    const h = harness();
    h.stdin.end("{not json");
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude", "--input", "-", "--json"], h.deps), 23);
    const doc = onlyJson(h.out);
    assert.equal(doc.status, "needs-input");
    assert.equal((doc.needsInput as { field: string }[])[0]?.field, "input");
    assert.equal(h.calls.length, 0);
  },

  async "real CLI cancels an unfinished stdin pipe on SIGINT and SIGTERM"() {
    for (const signal of ["SIGINT", "SIGTERM"] as const) await cancelPendingStdin(signal);
  },

  async "stdin cancellation removes abort and signal listeners and forwards no partial JSON"() {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const h = harness({ outcome: outcomeOf({ command: "review", status: "operational-failure", problem: "aborted", exitCode: 24 }) });
      h.stdin.write('{"mission":');
      const pending = runReviewCommand(["--current", "--reviewer", "claude", "--input", "-", "--json"], h.deps);
      h.signals.emit(signal);
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const code = await Promise.race([
          pending,
          new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error("stdin cancellation did not settle")), 3000); })
        ]);
        assert.equal(code, 24);
        assert.equal(h.calls.length, 1);
        assert.equal(h.calls[0]!.request.input, undefined);
        const receivedSignal = h.calls[0]!.deps.signal!;
        assert.equal(receivedSignal.aborted, true);
        assert.equal(getEventListeners(receivedSignal, "abort").length, 0);
        assert.equal(h.stdin.destroyed, true);
        assert.equal(h.signals.listenerCount("SIGINT"), 0);
        assert.equal(h.signals.listenerCount("SIGTERM"), 0);
        assert.equal(onlyJson(h.out).problem, "aborted");
        assert.equal(h.err.text, "");
      } finally {
        clearTimeout(deadline);
        h.stdin.destroy();
      }
    }
  },

  async "stdin read errors remain internal errors rather than cancellation or malformed JSON"() {
    const h = harness();
    const pending = runReviewCommand(["--current", "--input", "-", "--json"], h.deps);
    h.stdin.destroy(new Error("stdin read failed"));
    assert.equal(await pending, 1);
    assert.equal(onlyJson(h.out).problem, "internal-error");
    assert.match(String(onlyJson(h.out).detail), /stdin read failed/);
    assert.equal(h.calls.length, 0);
    assert.equal(h.signals.listenerCount("SIGINT"), 0);
    assert.equal(h.signals.listenerCount("SIGTERM"), 0);
  },

  async "unreadable --input file is needs-input before the core runs"() {
    const h = harness();
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude", "--input", path.join(work, "absent.json"), "--json"], h.deps), 23);
    assert.match(String((onlyJson(h.out).needsInput as { detail: string }[])[0]?.detail), /file-unreadable/);
    assert.equal(h.calls.length, 0);
  },

  async "without --input stdin is never read and no reviewer is defaulted"() {
    const h = harness();
    let read = false;
    h.stdin.on("data", () => { read = true; });
    h.stdin.pause();
    h.stdin.write("{}");
    const code = await runReviewCommand(["--current", "--json"], h.deps);
    assert.equal(code, 23);
    assert.equal(read, false);
    const request = h.calls[0]?.request;
    assert.equal(request?.input, undefined);
    assert.equal(request?.reviewer, undefined);
    assert.equal(request?.current, true);
  },

  async "default and --json never prompt, even on a terminal"() {
    for (const argv of [["--current", "--reviewer", "claude"], ["--current", "--reviewer", "claude", "--json"]]) {
      const h = harness({ tty: true, scope: SCOPE });
      const code = await runReviewCommand(argv, h.deps);
      assert.equal(code, 23, argv.join(" "));
      assert.equal(h.calls[0]?.deps.acceptScope, undefined, "no scope callback without --interactive");
      assert.equal(h.err.text, "", "nothing written to stderr");
    }
  },

  async "--interactive refuses without both terminals"() {
    const h = harness({ tty: false });
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude", "--interactive"], h.deps), 64);
    assert.match(h.err.text, /needs terminal stdin and stdout/);
    assert.equal(h.calls.length, 0);
  },

  async "options are forwarded to the core unchanged"() {
    const h = harness();
    const input = inputFile(SEMANTICS);
    await runReviewCommand(["--base", "main", "--candidate", "feature", "--reviewer", "codex", "--input", input, "--accept-scope", "tok", "--out", "artifacts", "--source", "repo", "--expect-version", "1.2.3", "--max-packet-bytes", "4096", "--reviewer-timeout-ms", "777", "--json"], h.deps);
    const request = h.calls[0]?.request as ReviewRequest;
    assert.equal(request.candidate, "feature");
    assert.equal(request.current, undefined);
    assert.equal(request.acceptScope, "tok");
    assert.equal(request.outDir, path.join(work, "artifacts"));
    assert.equal(request.source, path.join(work, "repo"));
    assert.equal(request.expectVersion, "1.2.3");
    assert.equal(request.maxPacketBytes, 4096);
    assert.equal(request.reviewerTimeoutMs, 777);
    assert.ok(h.calls[0]?.deps.signal instanceof AbortSignal);
  },

  async "JSON output is exactly the core result for every route and failure"() {
    const results = [
      ...Object.keys(ROUTE_EXITS).map((route) => verifiedResult(route as keyof typeof ROUTE_EXITS)),
      NEEDS_SCOPE, UNVERIFIED, CLEANUP_REFUSED,
      { command: "review", status: "internal-error", exitCode: 1, problem: "internal-error", detail: "boom" }
    ];
    for (const result of results) {
      const h = harness({ outcome: outcomeOf(result) });
      const code = await runReviewCommand(["--current", "--reviewer", "claude", "--json"], h.deps);
      assert.equal(code, result.exitCode);
      assert.deepEqual(onlyJson(h.out), result);
      assert.equal(h.err.text, "");
    }
  },

  async "human output follows core fields for every verified route"() {
    for (const route of Object.keys(ROUTE_EXITS) as (keyof typeof ROUTE_EXITS)[]) {
      const result = verifiedResult(route);
      const h = harness({ outcome: outcomeOf(result) });
      const code = await runReviewCommand(["--current", "--reviewer", "claude"], h.deps);
      assert.equal(code, ROUTE_EXITS[route]);
      const text = h.out.text;
      assert.match(text, new RegExp(`^TORTURE review: review-completed \\(exit ${ROUTE_EXITS[route]}\\)`));
      assert.match(text, new RegExp(`Route: ${route} \\(${String(result.routeReason)}\\)`));
      if (route !== "APPROVED") assert.match(text, new RegExp(`issue for ${route}[\\s\\S]*required action: act on ${route}`));
      else assert.match(text, /Findings: none recorded/);
      assert.match(text, new RegExp(`npm test: exit ${route === "LOOP" ? 1 : 0}`));
      assert.match(text, /Lifecycle: verified; verification: verified/);
      assert.match(text, /Reviewer invocation: (invoked|not-invoked)/);
      assert.match(text, /Reviewer runtime \(verified handoff provenance\): claude 9\.9\.9/);
      assert.match(text, /Receipt: \/runs\/review-x\/receipt\.json/);
      assert.match(text, /Cleanup: removed/);
      assert.match(text, /Authority: TORTURE grants no authority to repair\./);
      assert.doesNotMatch(text, /source writes are impossible/i);
    }
  },

  async "human output never promotes an unverified raw route"() {
    const h = harness({ outcome: outcomeOf(UNVERIFIED) });
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude"], h.deps), 24);
    assert.match(h.out.text, /review: operational-failure \(exit 24\)/);
    assert.match(h.out.text, /Route: none \(no verified review route\)/);
    assert.match(h.out.text, /Problem: review-unverified/);
    assert.doesNotMatch(h.out.text, /APPROVED/);
    assert.doesNotMatch(h.out.text, /Reviewer runtime/);
  },

  async "human readiness failure includes the actual probe problems without a review route"() {
    const result = {
      ...NEEDS_SCOPE, status: "operational-failure", exitCode: 24,
      problem: "readiness-failed", scope: null, cleanup: { state: "not-prepared" }, needsInput: [],
      stages: { doctor: { exitCode: 21, result: { ready: false, problems: [
        { problem: "reviewer-not-admitted", detail: "claude reports it is not logged in" }
      ] } } }
    };
    const h = harness({ outcome: outcomeOf(result) });
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude"], h.deps), 24);
    assert.match(h.out.text, /Readiness problems:\n  - reviewer-not-admitted: claude reports it is not logged in/);
    assert.match(h.out.text, /Route: none/);
    assert.doesNotMatch(h.out.text, /verified handoff provenance/);
  },

  async "cleanup refusal keeps the verified route and reports exit 24"() {
    const h = harness({ outcome: outcomeOf(CLEANUP_REFUSED) });
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude"], h.deps), 24);
    assert.match(h.out.text, /operational-failure \(exit 24\)/);
    assert.match(h.out.text, /Route: BLOCKED/);
    assert.match(h.out.text, /Cleanup: refused \(marker-mismatch\)/);
  },

  async "needs-input output shows the scope, token, omissions and ignored-file limit"() {
    const h = harness();
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude"], h.deps), 23);
    const text = h.out.text;
    assert.match(text, /Needs input:\n  - acceptScope: /);
    assert.match(text, /Included untracked: notes\/todo\.txt/);
    assert.match(text, /Reported omissions: submodule vendor\/lib/);
    assert.match(text, /Ignored files: Ignored files are not enumerated/);
    assert.match(text, new RegExp(`Scope token: ${"a".repeat(64)}`));
    assert.match(text, /Route: none/);
  },

  async "core exception becomes internal-error exit 1"() {
    const h = harness({ throws: new Error("unexpected\nsecond line") });
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude", "--json"], h.deps), 1);
    const doc = onlyJson(h.out);
    assert.equal(doc.status, "internal-error");
    assert.equal(doc.detail, "unexpected");
  },

  async "interactive scope prompt rejects unless the human types yes"() {
    for (const [answer, expected] of [["no", false], ["", false], ["yes", true]] as const) {
      const h = harness({ tty: true, scope: SCOPE, outcome: (accepted) => ({ exitCode: accepted ? 0 : 23, result: { command: "review", status: accepted ? "review-completed" : "needs-input", exitCode: accepted ? 0 : 23, accepted } }), answers: [answer] });
      const input = inputFile(SEMANTICS);
      const code = await runReviewCommand(["--current", "--reviewer", "claude", "--input", input, "--interactive"], h.deps);
      assert.equal(code, expected ? 0 : 23, `answer ${JSON.stringify(answer)}`);
      assert.match(h.err.text, /Prepared scope \(no check or critic has run\)/);
      assert.match(h.err.text, /included untracked files:\n    notes\/todo\.txt/);
      assert.match(h.err.text, /omissions \(caller-declared and preparation-reported\):\n    submodule vendor\/lib/);
      assert.match(h.err.text, /ignored files: Ignored files are not enumerated/);
      assert.match(h.err.text, /temporary review commit/);
      assert.doesNotMatch(h.out.text, /Prepared scope/, "prompts stay on stderr");
    }
  },

  async "interactive prompts collect only missing semantics, verbatim and without defaults"() {
    const partial = { mission: SEMANTICS.mission, acceptanceCriteria: SEMANTICS.acceptanceCriteria };
    const h = harness({ tty: true, answers: ["harness", "", "claim one", "claim two", "", "npm test", "", "claude"] });
    const input = inputFile(partial);
    await runReviewCommand(["--current", "--input", input, "--interactive"], h.deps);
    const request = h.calls[0]?.request as ReviewRequest;
    assert.deepEqual(request.input, {
      ...partial, intentSource: "harness", workerClaims: ["claim one", "claim two"], checks: [{ command: "npm test" }]
    });
    assert.equal(request.reviewer, "claude");
    assert.doesNotMatch(h.err.text, /Mission \(/, "supplied fields are not asked again");
  },

  async "interactive asks for a required callerRequest when other semantics are complete"() {
    const partial = { ...SEMANTICS, intentSource: "verbatim-request" };
    const requestText = "  Retry HTTP 503 responses at most twice.  ";
    const h = harness({ tty: true, answers: [requestText] });
    // Use the real validator: the general harness only checks unconditional fields.
    h.deps.reviewInputViolations = reviewInputViolations;
    const code = await runReviewCommand(["--current", "--reviewer", "claude", "--input", inputFile(partial), "--interactive"], h.deps);
    assert.match(h.err.text, /Human's request, word for word \(required for verbatim-request\)/);
    assert.deepEqual(h.calls[0]?.request.input, { ...partial, callerRequest: requestText });
    assert.deepEqual(reviewInputViolations(h.calls[0]?.request.input), []);
    assert.equal(code, 23, "the fake core still requires scope acceptance");
    assert.doesNotMatch(h.err.text, /still incomplete|Mission \(|Worker claims:/);
  },

  async "blank conditional callerRequest remains needs-input without readiness or invocation"() {
    const partial = { ...SEMANTICS, intentSource: "verbatim-request" };
    const h = harness({ tty: true, answers: ["   "] });
    h.deps.reviewInputViolations = reviewInputViolations;
    let outcome: ReviewOutcome | undefined;
    h.deps.review = async (request, deps) => {
      outcome = await review(request, deps);
      return outcome;
    };
    const code = await runReviewCommand(["--current", "--reviewer", "claude", "--input", inputFile(partial), "--interactive"], h.deps);
    assert.match(h.err.text, /Human's request, word for word \(required for verbatim-request\)/);
    assert.equal(code, 23);
    assert.match(h.err.text, /still incomplete/);
    assert.match(h.out.text, /callerRequest/);
    assert.equal(outcome?.result.status, "needs-input");
    assert.deepEqual((outcome?.result.needsInput as { field: string }[]).map((entry) => entry.field), ["callerRequest"]);
    assert.deepEqual(outcome?.result.invocation, { state: "not-invoked" });
    assert.deepEqual(outcome?.result.stages, {});
  },

  async "a blank required answer stays absent rather than invented"() {
    const h = harness({ tty: true, answers: ["", "", "", "", "", "", "", ""] });
    await runReviewCommand(["--current", "--reviewer", "claude", "--interactive"], h.deps);
    assert.deepEqual(h.calls[0]?.request.input, {});
    assert.match(h.err.text, /still incomplete/);
  },

  async "SIGINT cancels a pending scope prompt and listeners are removed"() {
    const h = harness({ tty: true, scope: SCOPE, outcome: (accepted) => ({ exitCode: 24, result: { command: "review", status: "operational-failure", exitCode: 24, accepted } }) });
    h.err.onWrite = (chunk) => {
      if (/Type yes to accept: $/.test(chunk)) setImmediate(() => h.signals.emit("SIGINT"));
    };
    const input = inputFile(SEMANTICS);
    assert.equal(h.signals.listenerCount("SIGINT"), 0);
    const code = await runReviewCommand(["--current", "--reviewer", "claude", "--input", input, "--interactive"], h.deps);
    assert.equal(code, 24);
    assert.match(h.out.text, /operational-failure/);
    assert.equal(h.calls[0]?.deps.signal?.aborted, true);
    assert.match(h.err.text, /SIGINT received; stopping at the next safe point/);
    assert.equal(h.signals.listenerCount("SIGINT"), 0);
    assert.equal(h.signals.listenerCount("SIGTERM"), 0);
  },

  async "SIGTERM during a noninteractive core call aborts its signal without prompting"() {
    const h = harness();
    h.deps.review = async (request, coreDeps) => {
      h.calls.push({ request, deps: coreDeps });
      h.signals.emit("SIGTERM");
      return { exitCode: 24, result: { command: "review", status: "operational-failure", exitCode: 24, aborted: coreDeps.signal?.aborted } };
    };
    assert.equal(await runReviewCommand(["--current", "--reviewer", "claude", "--json"], h.deps), 24);
    assert.equal(onlyJson(h.out).aborted, true);
    assert.equal(h.err.text, "", "--json keeps stderr quiet");
    assert.equal(h.signals.listenerCount("SIGTERM"), 0);
  },

  "renderHuman shows a verified refusal's recorded rules and no-judgment state"() {
    const refused = verifiedResult("BLOCKED");
    refused.routeReason = "invalid-judgment";
    refused.stages = { handoff: { result: { review: { blocker: null, judgmentValidation: { valid: false, violations: [{ rule: "judgment.coverage.missingObligation", detail: "no verdict for criterion 0" }] } } } } };
    assert.match(renderHuman(refused), /Refused judgment \(rules as the receipt records them\):\n  - judgment\.coverage\.missingObligation: no verdict for criterion 0/);
    const noJudgment: Record<string, unknown> = { ...verifiedResult("BLOCKED"), routeReason: "reviewer-nonzero-exit", findings: null };
    // As the pipeline reports a verified route: the cause is routeReason and
    // review.blocker is null (tests/review.ts INV-2 renders real results).
    noJudgment.stages = { handoff: { result: { review: { blocker: null } } } };
    const text = renderHuman(noJudgment);
    assert.match(text, /Route: BLOCKED \(reviewer-nonzero-exit\)/);
    assert.match(text, /Findings: none \(the verified receipt records no critic judgment\)/);
    // The same raw stage data without a verified lifecycle is not shown.
    const unverified = { ...noJudgment, lifecycle: { state: "incomplete" } };
    assert.doesNotMatch(renderHuman(unverified), /Findings: none \(the verified/);
  },

  // One wording for the four codes. Presence only: it keeps the pages that
  // explain a route in step with the CLI, not their readers.
  "every page that explains the routes uses the CLI's words beside each code"() {
    assert.deepEqual(Object.keys(ROUTE_LABELS).sort(), Object.keys(ROUTE_EXITS).sort());
    for (const page of ["README.md", "docs/glossary.md", "docs/routes.md", "skills/torture/references/results-and-follow-up.md"]) {
      const rows = readFileSync(path.join(root, page), "utf8").split("\n").filter((line) => line.startsWith("|"));
      for (const [route, label] of Object.entries(ROUTE_LABELS)) {
        assert.ok(rows.some((row) => row.includes(`\`${route}\``) && row.toLowerCase().includes(label)), `${page} must explain ${route} as "${label}"`);
      }
    }
    const usage = REVIEW_USAGE.replace(/\s+/g, " ");
    for (const [route, label] of Object.entries(ROUTE_LABELS)) assert.ok(usage.includes(`${route}: ${label}`), `--help must explain ${route}`);
  },

  "renderHuman explains only a route it knows"() {
    assert.doesNotMatch(renderHuman({ ...verifiedResult("LOOP"), route: "FUTURE" }), /Meaning:/);
    assert.doesNotMatch(renderHuman({ ...verifiedResult("LOOP"), route: "constructor" }), /Meaning:/);
  },

  "renderHuman reads no route from the exit code"() {
    const text = renderHuman({ command: "review", status: "needs-input", exitCode: 21 });
    assert.match(text, /Route: none/);
    assert.doesNotMatch(text, /BLOCKED/);
  },

  "real CLI and core: no input and no reviewer are needs-input 23 without prompting"() {
    const result = runCli(["review", "--current", "--json"]);
    assert.equal(result.status, 23, result.stderr);
    const doc = JSON.parse(result.stdout) as { status: string; needsInput: { field: string }[] };
    assert.equal(doc.status, "needs-input");
    // The core names the missing semantic input and the missing reviewer;
    // the exact semantic field names are the core's (tests/review.ts).
    const fields = doc.needsInput.map((entry) => entry.field);
    assert.ok(fields.includes("reviewer"), fields.join(","));
    assert.ok(fields.length >= 2, fields.join(","));
    assert.equal(result.stderr, "");
  },

  "real CLI: low-level commands are unchanged by the review branch"() {
    const help = runCli(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stderr, /torture doctor \[--reviewer <name>\]/);
    const usage = runCli(["review", "--json", "--nope"]);
    assert.equal(usage.status, 64);
    assert.equal((JSON.parse(usage.stdout) as { status: string }).status, "usage-error");
  },

  "real CLI: run --help and verify --help print their own usage and exit 0"() {
    for (const [command, line] of [["run", /^usage:\n  torture run --intent <intent\.json>/], ["verify", /^usage:\n  torture verify --receipt <receipt\.json>/]] as const) {
      for (const flag of ["--help", "help"]) {
        const help = runCli([command, flag]);
        assert.equal(help.status, 0, `${command} ${flag}: ${help.stderr}`);
        assert.match(help.stdout, line);
        assert.match(help.stdout, /A usage error exits 64\.$/m);
        assert.equal(help.stderr, "");
      }
      // Help is the only argument; anything else is still a usage error.
      const mixed = runCli([command, "--help", "--extra"]);
      assert.equal(mixed.status, 64);
      assert.equal(mixed.stdout, "");
    }
    const general = runCli(["--help"]);
    for (const part of [/run options:/, /verify re-derives a receipt/, /The verify exit code is 0/]) assert.match(general.stderr, part);
  },

  "real pseudo-terminal: default and --json do not prompt or hang"() {
    for (const argv of [["review", "--current"], ["review", "--current", "--json"]]) {
      const ran = runUnderPty(argv);
      if (ran === null) {
        console.log("     (skipped: no script(1) pseudo-terminal utility on this platform)");
        return;
      }
      assert.equal(ran.status, 0, `script ran: ${ran.output.slice(0, 200)}`);
      assert.match(ran.output, /exit=23/, ran.output.slice(0, 400));
      assert.match(ran.output, /needs-input/);
      assert.doesNotMatch(ran.output, /Mission \(|Type yes to accept/);
    }
  }
};

let failures = 0;
try {
  for (const [name, body] of Object.entries(asyncCases)) {
    try {
      await body();
      console.log(`ok   ${name}`);
    } catch (error) {
      failures += 1;
      const message = (error as Error).message.split("\n").slice(0, 6).map((line) => line.slice(0, 160));
      console.log(`FAIL ${name}\n     ${message.join("\n     ")}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`review-cli: ${failures} FAILED`);
  process.exitCode = 1;
} else {
  console.log("review-cli: PASS");
}
