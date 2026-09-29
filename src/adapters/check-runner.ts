import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runGit } from "./git-command.ts";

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

// The candidate's tree is loaded into a private index file; the repository's
// own index is never touched.
function indexCandidate({ repo, candidate, indexPath }: { repo: string; candidate: string; indexPath: string }): { ok: boolean; problem?: string; detail?: string } {
  const read = runGit(["read-tree", candidate], repo, { GIT_INDEX_FILE: indexPath });
  if (read.exitStatus !== 0) {
    return { ok: false, problem: "archive-failed", detail: (read.stderr ?? "").trim() };
  }
  return { ok: true };
}

// checkout-index, unlike git archive, does not apply the candidate's
// export-ignore or export-subst attributes, so the check sees every tracked
// file byte for byte.
function extractCandidateTree({ repo, indexPath, targetDir }: { repo: string; indexPath: string; targetDir: string }): { ok: boolean; problem?: string; detail?: string } {
  const checkout = runGit(["checkout-index", "--all", "--force", `--prefix=${targetDir}${path.sep}`], repo, { GIT_INDEX_FILE: indexPath });
  if (checkout.exitStatus !== 0) {
    return { ok: false, problem: "extract-failed", detail: (checkout.stderr ?? "").trim() };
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
  // Each declared check gets its own root, created with an unpredictable
  // name only after the previous check has exited and its root was removed.
  // The root holds that check's private index and extraction and nothing
  // else, so no directory or index a later check uses exists, or has a
  // derivable path, while an earlier check runs. This separates checks from
  // each other; it is not a sandbox, and a check can still write anywhere
  // its user can.
  const checkEvidence: BoundedCheckEvidence[] = [];
  for (const check of checks) {
    const checkRoot = mkdtempSync(path.join(tmpdir(), "torture-checks-"));
    try {
      const indexPath = path.join(checkRoot, "candidate.index");
      const indexed = indexCandidate({ repo, candidate, indexPath });
      if (!indexed.ok) {
        return { ok: false, problem: indexed.problem, detail: indexed.detail, checkEvidence: [] };
      }
      const treeDir = path.join(checkRoot, "tree");
      const materialized = extractCandidateTree({ repo, indexPath, targetDir: treeDir });
      if (!materialized.ok) {
        return { ok: false, problem: materialized.problem, detail: materialized.detail, checkEvidence: [] };
      }
      checkEvidence.push(runOneCheck({ treeDir, check, candidate, outputLimitBytes }));
    } finally {
      rmSync(checkRoot, { recursive: true, force: true });
    }
  }
  return { ok: true, checkEvidence };
}
