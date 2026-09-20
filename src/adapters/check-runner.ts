import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const DEFAULT_CHECK_TIMEOUT_MS = 600000;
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

export function boundText(text: string | undefined | null, limitBytes: number): string {
  const value = String(text ?? "");
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes <= limitBytes) {
    return value;
  }
  const sliced = Buffer.from(value, "utf8").subarray(0, limitBytes).toString("utf8");
  return `${sliced}\n...[truncated ${limitBytes} of ${bytes} bytes]`;
}

function materializeCandidateTree({ repo, candidate, targetDir }: { repo: string; candidate: string; targetDir: string }): { ok: boolean; problem?: string; detail?: string } {
  const archivePath = path.join(path.dirname(targetDir), "candidate.tar");
  const archive = spawnSync("git", ["archive", "--format=tar", "--output", archivePath, candidate], {
    cwd: repo,
    encoding: "utf8"
  });
  if (archive.status !== 0) {
    return { ok: false, problem: "archive-failed", detail: (archive.stderr ?? "").trim() };
  }
  const extract = spawnSync("tar", ["-x", "-f", archivePath, "-C", targetDir], { encoding: "utf8" });
  rmSync(archivePath, { force: true });
  if (extract.status !== 0) {
    return { ok: false, problem: "extract-failed", detail: (extract.stderr ?? "").trim() };
  }
  return { ok: true };
}

function buildScrubbedEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: tmpdir(),
    LANG: "C.UTF-8",
    TORTURE_DECLARED_CHECK: "1"
  };
}

function runOneCheck({ treeDir, check, candidate, outputLimitBytes }: { treeDir: string; check: { command: string; timeoutMs?: number }; candidate: string; outputLimitBytes: number }): BoundedCheckEvidence {
  const startedAt = process.hrtime.bigint();
  const result = spawnSync(check.command, {
    cwd: treeDir,
    shell: true,
    encoding: "utf8",
    timeout: typeof check.timeoutMs === "number" && Number.isSafeInteger(check.timeoutMs) && check.timeoutMs > 0 ? check.timeoutMs : DEFAULT_CHECK_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    env: buildScrubbedEnv()
  });
  const durationMs = Number((process.hrtime.bigint() - startedAt) / 1000000n);
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" || result.signal === "SIGTERM";
  const status = result.status;
  const exitStatus = typeof status === "number"
    ? status
    : timedOut
      ? TIMED_OUT_EXIT_STATUS
      : SPAWN_FAILURE_EXIT_STATUS;
  return {
    command: check.command,
    commit: candidate,
    cwd: treeDir,
    exitStatus,
    timedOut,
    durationMs,
    stdout: boundText(result.stdout, outputLimitBytes),
    stderr: boundText(result.stderr, outputLimitBytes)
  };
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
  outputLimitBytes = DEFAULT_OUTPUT_LIMIT_BYTES
}: {
  repo: string;
  candidate: string;
  checks: { command: string; timeoutMs?: number }[];
  outputLimitBytes?: number;
}): DeclaredChecksOutcome {
  if (!Array.isArray(checks) || checks.length === 0) {
    return { ok: false, problem: "no-checks-declared", checkEvidence: [] };
  }
  for (const check of checks) {
    if (typeof check?.command !== "string" || check.command.length === 0) {
      return { ok: false, problem: "invalid-check-declaration", detail: JSON.stringify(check), checkEvidence: [] };
    }
  }
  const tempRoot = mkdtempSync(path.join(tmpdir(), "torture-checks-"));
  try {
    const treeDir = path.join(tempRoot, "tree");
    mkdirSync(treeDir, { recursive: true });
    const materialized = materializeCandidateTree({ repo, candidate, targetDir: treeDir });
    if (!materialized.ok) {
      return { ok: false, problem: materialized.problem, detail: materialized.detail, checkEvidence: [] };
    }
    const checkEvidence = checks.map((check) => runOneCheck({ treeDir, check, candidate, outputLimitBytes }));
    return { ok: true, checkEvidence };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
