import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, accessSync, constants } from "node:fs";
import path from "node:path";
import { boundText } from "../check-runner.ts";
import { isPlainObject } from "../../core/helpers.ts";
import { JUDGMENT_PACKAGE_TYPE, type CriticJudgment } from "../../core/types.ts";
import type { RuntimeInvocationResult } from "../../ports/reviewer-runtime.ts";

export const PROBE_TIMEOUT_MS = 15000;
export const OUTPUT_LIMIT_BYTES = 4000;
export const STDERR_LIMIT_BYTES = 4000;

export function findBinary(pathEnv: string, name: string): string | null {
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir.length === 0) continue;
    const candidate = path.join(dir, name);
    try {
      if (!existsSync(candidate)) continue;
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

export function runProbeCommand(binaryPath: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(binaryPath, args, { encoding: "utf8", timeout: PROBE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : ""
  };
}

// The effort names both bundled runtimes accept and send as given. Codex also
// lists "ultra" (delegates to further agents, and is sent as xhigh) and
// "persistent" (open-ended work); neither fits one bounded critic.
// Reference: docs/reviewer-setup.md "Model and effort".
const CRITIC_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

export function unsupportedEffort(runtime: string, effort: string | undefined): string | null {
  return effort === undefined || CRITIC_EFFORTS.includes(effort)
    ? null
    : `effort ${JSON.stringify(effort)} is not one TORTURE forwards to ${runtime}; use ${CRITIC_EFFORTS.join(", ")}`;
}

// Every value recorded flags give an option, in either spelling of it.
export function optionValues(flags: readonly string[], ...names: string[]): string[] {
  return flags.flatMap((flag, index) => {
    if (names.includes(flag)) return [flags[index + 1] ?? ""];
    const name = names.find((candidate) => candidate.startsWith("--") && flag.startsWith(`${candidate}=`));
    return name === undefined ? [] : [flag.slice(name.length + 1)];
  });
}

export function firstLine(text: string): string | null {
  const line = text.trim().split(/\r?\n/)[0];
  return line === undefined || line.length === 0 ? null : line;
}

export function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

export function isJudgmentShaped(value: unknown): value is CriticJudgment {
  return isPlainObject(value) && value.packageType === JUDGMENT_PACKAGE_TYPE && typeof value.status === "string";
}

export function readOutputFile(outputPath: string): string {
  try {
    return existsSync(outputPath) ? readFileSync(outputPath, "utf8") : "";
  } catch {
    return "";
  }
}

export function spawnDetached({
  command,
  args,
  cwd,
  timeoutMs
}: {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
}): RuntimeInvocationResult {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 600000,
    maxBuffer: 64 * 1024 * 1024
  });
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  const signal = typeof result.signal === "string" ? result.signal : null;
  const spawnError = result.error as NodeJS.ErrnoException | undefined;
  const errorCode = typeof spawnError?.code === "string" ? spawnError.code : null;

  if (errorCode === "ETIMEDOUT") {
    return { status: "failed", failureReason: "timed-out", exitStatus: result.status, signal, errorCode, stdout, stderr };
  }
  if (result.error !== undefined) {
    const failureReason = errorCode === "ENOENT" || errorCode === "EACCES" || errorCode === "EPERM"
      ? "spawn-failed"
      : "adapter-error";
    return { status: "failed", failureReason, exitStatus: result.status, signal, errorCode, stdout, stderr };
  }
  if (signal !== null) {
    return { status: "failed", failureReason: "signalled", exitStatus: result.status, signal, errorCode: null, stdout, stderr };
  }
  if (typeof result.status === "number" && result.status !== 0) {
    return { status: "failed", failureReason: "nonzero-exit", exitStatus: result.status, signal: null, errorCode: null, stdout, stderr };
  }
  if (result.status === 0) {
    return { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null, stdout, stderr };
  }
  return { status: "failed", failureReason: "adapter-error", exitStatus: null, signal: null, errorCode: null, stdout, stderr };
}

export function boundedOutput(raw: string): string {
  return boundText(raw, OUTPUT_LIMIT_BYTES);
}

export function boundedStderr(raw: string): string {
  return boundText(raw, STDERR_LIMIT_BYTES);
}
