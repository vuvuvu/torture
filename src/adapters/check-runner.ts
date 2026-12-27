import { closeSync, fstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import path from "node:path";
import { NOT_CONTAINED, runContained } from "./contained-process.ts";
import { runGit } from "./git-command.ts";
import { decodeStrictUtf8 } from "./strict-utf8.ts";
import type { CapturedCheckRun, CheckCapturePort } from "../ports/evidence-capture.ts";

export const DEFAULT_CHECK_TIMEOUT_MS = 600000;
// Each stream keeps at most DEFAULT_OUTPUT_LIMIT_BYTES of the check's own
// output: all of it when it fits, otherwise its first quarter and last
// three quarters, with an omission marker added on top of the limit (see
// readBoundedOutput). Any cut is marked with the stream's real size, never
// silent. Exit status and timeout are recorded independently of output
// length: deterministic approval gating uses those facts even when output
// is cut. The critic still reads the captured output. Known limit: output
// printed only in the omitted middle is not in the packet; the capture
// (ports/evidence-capture.ts) keeps it apart from the packet.
// Reference: docs/walkthrough.md, "Stage 3"; docs/architecture.md,
// "Declared check runner"; tests/check-evidence.ts.
export const DEFAULT_OUTPUT_LIMIT_BYTES = 8000;
export const TIMED_OUT_EXIT_STATUS = 124;
export const SPAWN_FAILURE_EXIT_STATUS = 125;

export interface BoundedCheckEvidence {
  command: string;
  commit: string;
  // The extraction directory the command ran in: proof of separation from
  // the target repository, recorded even though the directory is ephemeral.
  cwd: string;
  exitStatus: number;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

function truncationMarker(limitBytes: number, totalBytes: number): string {
  return `\n...[truncated ${limitBytes} of ${totalBytes} bytes]`;
}

export function boundText(text: string | undefined | null, limitBytes: number): string {
  const value = String(text ?? "");
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes <= limitBytes) {
    return value;
  }
  const sliced = Buffer.from(value, "utf8").subarray(0, limitBytes).toString("utf8");
  return `${sliced}${truncationMarker(limitBytes, bytes)}`;
}

// The candidate's tree is loaded into a private index file; the repository's
// own index is never touched.
function indexCandidate({ repo, candidate, indexPath }: { repo: string; candidate: string; indexPath: string }, gitEnv: Record<string, string>): { ok: boolean; problem?: string; detail?: string } {
  const read = runGit(["read-tree", candidate], repo, { ...gitEnv, GIT_INDEX_FILE: indexPath });
  if (read.exitStatus !== 0) {
    return { ok: false, problem: "archive-failed", detail: (read.stderr ?? "").trim() };
  }
  return { ok: true };
}

// checkout-index, unlike git archive, does not apply the candidate's
// export-ignore or export-subst attributes, so the check sees every tracked
// file byte for byte.
function extractCandidateTree({ repo, indexPath, targetDir }: { repo: string; indexPath: string; targetDir: string }, gitEnv: Record<string, string>): { ok: boolean; problem?: string; detail?: string } {
  const checkout = runGit(["checkout-index", "--all", "--force", `--prefix=${targetDir}${path.sep}`], repo, { ...gitEnv, GIT_INDEX_FILE: indexPath });
  if (checkout.exitStatus !== 0) {
    return { ok: false, problem: "extract-failed", detail: (checkout.stderr ?? "").trim() };
  }
  return { ok: true };
}

// A Claude cloud container routes HTTPS through a local proxy that
// re-terminates TLS. Some tools (curl, pip, git) reach the network there
// without these variables; npm does not, and `npm ci` hangs until its
// timeout. They are forwarded only there; elsewhere the scrubbed
// environment is unchanged. They hold a proxy address, host lists and CA
// bundle paths, not credentials.
const CLOUD_PROXY_VARS = ["HTTPS_PROXY", "https_proxy"];
const CLOUD_NETWORK_VARS = [
  "NO_PROXY", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "PIP_CERT", "CARGO_HTTP_CAINFO", "GIT_SSL_CAINFO"
];

export function cloudNetworkEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (source.CLAUDE_CODE_REMOTE !== "true") return {};
  const env: NodeJS.ProcessEnv = {};
  for (const name of CLOUD_PROXY_VARS) {
    const value = source[name];
    if (value !== undefined && isCredentialFreeUrl(value)) env[name] = value;
  }
  for (const name of CLOUD_NETWORK_VARS) {
    if (source[name] !== undefined) env[name] = source[name];
  }
  return env;
}

// Check output goes into the packet, so a proxy URL that carries a login is
// withheld rather than handed to repository-controlled code.
function isCredentialFreeUrl(value: string): boolean {
  try {
    const url = new URL(value);
    // Without a scheme, "user:secret@host" parses as scheme "user:" with no
    // username, so the scheme and host are required too.
    return /^https?:$/.test(url.protocol) && url.hostname !== "" && !value.includes("@");
  } catch {
    return false;
  }
}

function buildScrubbedEnv(): NodeJS.ProcessEnv {
  return {
    ...cloudNetworkEnv(process.env),
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: tmpdir(),
    LANG: "C.UTF-8",
    TORTURE_DECLARED_CHECK: "1"
  };
}

// Up to limitBytes, a check's output file is recorded whole. Over it, the
// record keeps the file's first quarter and its last three quarters, joined
// by a marker, added beyond limitBytes, giving the bytes omitted, the file's
// real size and the bytes kept on each side. The tail gets most of the budget because test runners
// print failures and totals last; anything printed only in the omitted
// middle is lost. Each cut moves at most three bytes so it falls between
// UTF-8 characters, so up to six bytes under the limit may be kept. The
// approval gate reads exitStatus and timedOut, never this text, but the
// critic reads it.
// Null means the bytes that would be recorded are not valid UTF-8. The
// omitted middle is not recorded, so it is not examined.
// Reference: docs/walkthrough.md "Stage 3"; pinned by tests/check-evidence.ts.
function readBoundedOutput(fd: number, limitBytes: number): string | null {
  const totalBytes = fstatSync(fd).size;
  if (totalBytes <= limitBytes) {
    return decodeStrictUtf8(readBytes(fd, totalBytes, 0));
  }
  const headBudget = Math.floor(limitBytes / 4);
  const tailBudget = limitBytes - headBudget;
  // One byte past the head shows whether the cut would split a character.
  const headRead = readBytes(fd, headBudget + 1, 0);
  let headEnd = Math.min(headBudget, headRead.length);
  for (let step = 0; step < 3 && headEnd > 0 && isUtf8Continuation(headRead[headEnd]); step += 1) {
    headEnd -= 1;
  }
  const tailRead = readBytes(fd, tailBudget, totalBytes - tailBudget);
  let tailStart = 0;
  for (let step = 0; step < 3 && tailStart < tailRead.length && isUtf8Continuation(tailRead[tailStart]); step += 1) {
    tailStart += 1;
  }
  const head = headRead.subarray(0, headEnd);
  const tail = tailRead.subarray(tailStart);
  const marker = `\n...[omitted ${totalBytes - head.length - tail.length} of ${totalBytes} bytes: kept the first ${head.length} and the last ${tail.length}]...\n`;
  const headText = decodeStrictUtf8(head);
  const tailText = decodeStrictUtf8(tail);
  return headText === null || tailText === null ? null : `${headText}${marker}${tailText}`;
}

function readBytes(fd: number, length: number, position: number): Buffer {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const read = readSync(fd, buffer, filled, length - filled, position + filled);
    if (read === 0) {
      break;
    }
    filled += read;
  }
  return buffer.subarray(0, filled);
}

function isUtf8Continuation(byte: number | undefined): boolean {
  return byte !== undefined && (byte & 0xc0) === 0x80;
}

// A check ended by a signal its timeout did not send records the shell
// convention, 128 plus the signal number (137 for SIGKILL, 143 for SIGTERM).
function signalExitStatus(signal: NodeJS.Signals): number {
  const number = osConstants.signals[signal];
  return typeof number === "number" ? 128 + number : SPAWN_FAILURE_EXIT_STATUS;
}

// The check's stdout and stderr go to two files in its private root rather
// than to pipes, so output size never ends a check: only the timeout does.
// Output is therefore not capped while the check runs; a runaway check can
// fill the disk until its timeout fires, as it could already by writing
// anywhere its user can. The shell's exit ends the check: a background
// process it leaves in its process group is stopped, not waited for.
function runOneCheck({ checkRoot, treeDir, check, index, candidate, outputLimitBytes, capture, keepRaw }: {
  checkRoot: string; treeDir: string; check: { command: string; timeoutMs?: number }; index: number; candidate: string; outputLimitBytes: number;
  capture?: CheckCapturePort; keepRaw: (names: string[]) => void;
}): BoundedCheckEvidence | { problem: string; detail: string } {
  const stdoutFd = openSync(path.join(checkRoot, "stdout"), "w+", 0o600);
  try {
    const stderrFd = openSync(path.join(checkRoot, "stderr"), "w+", 0o600);
    let unsaved: CapturedCheckRun | undefined;
    try {
      const startedAtTime = new Date().toISOString();
      const startedAt = process.hrtime.bigint();
      const result = runContained({
        command: "/bin/sh",
        args: ["-c", check.command],
        cwd: treeDir,
        env: buildScrubbedEnv(),
        stdio: ["pipe", stdoutFd, stderrFd],
        timeoutMs: typeof check.timeoutMs === "number" && Number.isSafeInteger(check.timeoutMs) && check.timeoutMs > 0 ? check.timeoutMs : DEFAULT_CHECK_TIMEOUT_MS
      });
      const durationMs = Number((process.hrtime.bigint() - startedAt) / 1000000n);
      const notContained = result.errorCode === NOT_CONTAINED;
      const timedOut = result.errorCode === "ETIMEDOUT";
      const exitStatus = result.status ?? (timedOut
        ? TIMED_OUT_EXIT_STATUS
        : result.signal
          ? signalExitStatus(result.signal)
          : SPAWN_FAILURE_EXIT_STATUS);
      // Before any refusal below and before anything is decoded: the check has
      // run, so its raw output is kept whatever becomes of the packet.
      if (capture !== undefined) {
        const run: CapturedCheckRun = {
          index, command: check.command, candidate, cwd: treeDir, startedAt: startedAtTime, durationMs,
          outcome: notContained ? "not-contained" : result.cancelled ? "cancelled" : timedOut ? "timed-out" : "exited",
          exitStatus: notContained ? null : exitStatus, timedOut, signal: result.signal, errorCode: result.errorCode
        };
        if (!capture.saveCheck(run, { stdoutFd, stderrFd, rawDirectory: checkRoot })) unsaved = run;
      }
      if (notContained) {
        return { problem: "check-processes-not-contained", detail: `could not confirm that every process of this check stopped: ${check.command}` };
      }
      // Neither a further check nor the critic starts after a stop request.
      if (result.cancelled) {
        return { problem: "check-cancelled", detail: `${result.signal ?? "a stop request"} arrived while this check ran: ${check.command}` };
      }
      // Output the packet cannot carry exactly is refused, not recorded with
      // U+FFFD in place of what the check printed. The check has run, so the
      // detail keeps how it ended.
      const stdout = readBoundedOutput(stdoutFd, outputLimitBytes);
      const stderr = readBoundedOutput(stderrFd, outputLimitBytes);
      if (stdout === null || stderr === null) {
        const streams = [stdout === null ? "stdout" : "", stderr === null ? "stderr" : ""].filter(Boolean).join(" and ");
        return { problem: "evidence-not-utf8", detail: `check ${streams}: not valid UTF-8, so the packet cannot record it exactly; the check ${timedOut ? "timed out" : `ended with status ${exitStatus}`}: ${check.command}` };
      }
      return {
        command: check.command,
        commit: candidate,
        cwd: treeDir,
        exitStatus,
        timedOut,
        durationMs,
        stdout,
        stderr
      };
    } finally {
      // Only now, because the retry cuts the files the packet text was read
      // from. The extraction goes first: it may hold the space the copy needs.
      if (capture !== undefined && unsaved !== undefined) {
        const raw = ["stdout", "stderr"];
        keepRaw(raw);
        try { removeAllBut(checkRoot, raw); } catch { /* the caller removes it again, and reports it */ }
        keepRaw(capture.retryCheck(unsaved, { stdoutFd, stderrFd, rawDirectory: checkRoot }));
      }
      closeSync(stderrFd);
    }
  } finally {
    closeSync(stdoutFd);
  }
}

function removeAllBut(directory: string, names: string[]): void {
  const targets = names.length === 0 ? [directory] : readdirSync(directory).filter((name) => !names.includes(name)).map((name) => path.join(directory, name));
  for (const target of targets) rmSync(target, { recursive: true, force: true });
}

export interface DeclaredChecksOutcome {
  ok: boolean;
  problem?: string;
  detail?: string;
  checkEvidence: BoundedCheckEvidence[];
}

export function runDeclaredChecks({
  repo,
  candidate,
  checks,
  snapshot = false,
  outputLimitBytes = DEFAULT_OUTPUT_LIMIT_BYTES,
  capture
}: {
  repo: string;
  candidate: string;
  checks: { command: string; timeoutMs?: number }[];
  snapshot?: boolean;
  outputLimitBytes?: number;
  capture?: CheckCapturePort;
}): DeclaredChecksOutcome {
  if (!Array.isArray(checks) || checks.length === 0) {
    return { ok: false, problem: "no-checks-declared", checkEvidence: [] };
  }
  for (const check of checks) {
    if (typeof check?.command !== "string" || check.command.length === 0) {
      return { ok: false, problem: "invalid-check-declaration", detail: JSON.stringify(check), checkEvidence: [] };
    }
  }
  // Checks run in extractions of the candidate commit, never in the review
  // repository: a check is repository-controlled code that may write files,
  // and its side effects must not redefine the candidate the packet
  // describes.
  // Reference: docs/architecture.md, "Declared check runner"; check plan
  // "declared check runner scenario".
  // Each declared check gets its own root, created with an unpredictable
  // name only after the previous check has exited and its root was removed.
  // The root holds that check's private index, extraction and output files
  // and nothing else, so no directory or index a later check uses exists, or
  // has a derivable path, while an earlier check runs. This separates checks from
  // each other; it is not a sandbox, and a check can still write anywhere
  // its user can.
  const checkEvidence: BoundedCheckEvidence[] = [];
  const gitEnv: Record<string, string> = snapshot ? { GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" } : {};
  // Running checks whose results could not be stored would lose them, so
  // unusable storage stops here, before the first one.
  const opened = capture?.open();
  if (opened !== undefined && !opened.ok) {
    return { ok: false, problem: "capture-storage-unavailable", detail: `the artifact directory cannot hold what the checks return (${opened.detail}). No check was run.`, checkEvidence: [] };
  }
  for (const [index, check] of checks.entries()) {
    let rawToKeep: string[] = [];
    const checkRoot = mkdtempSync(path.join(tmpdir(), "torture-checks-"));
    try {
      const indexPath = path.join(checkRoot, "candidate.index");
      const indexed = indexCandidate({ repo, candidate, indexPath }, gitEnv);
      if (!indexed.ok) {
        return { ok: false, problem: indexed.problem, detail: indexed.detail, checkEvidence: [] };
      }
      const treeDir = path.join(checkRoot, "tree");
      const materialized = extractCandidateTree({ repo, indexPath, targetDir: treeDir }, gitEnv);
      if (!materialized.ok) {
        return { ok: false, problem: materialized.problem, detail: materialized.detail, checkEvidence: [] };
      }
      const ran = runOneCheck({ checkRoot, treeDir, check, index, candidate, outputLimitBytes, capture, keepRaw: (names) => { rawToKeep = names; } });
      if ("problem" in ran) return { ok: false, ...ran, checkEvidence: [] };
      checkEvidence.push(ran);
    } finally {
      // Raw output that could not be stored elsewhere stays here, cut to the
      // retention limit, and the capture reports it as temporary. The rest
      // goes, including anything the check wrote beside it.
      removeAllBut(checkRoot, rawToKeep);
    }
  }
  return { ok: true, checkEvidence };
}
