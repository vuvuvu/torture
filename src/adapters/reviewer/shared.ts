import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync, accessSync, constants } from "node:fs";
import path from "node:path";
import { boundText } from "../check-runner.ts";
import { isPlainObject } from "../../core/helpers.ts";
import { JUDGMENT_PACKAGE_TYPE, type CriticJudgment } from "../../core/types.ts";
import type { RuntimeInvocation, RuntimeInvocationResult } from "../../ports/reviewer-runtime.ts";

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

// The executable an adapter's probe admitted: the path that was probed and the
// identity of the file it led to. Declared checks run between admission and
// launch, so without this the critic could be a file no probe ever saw.
export interface ExecutablePin {
  path: string;
  identity: string;
}

// Follows symlinks, so re-pointing one changes the identity. File metadata
// only; the content is not hashed. Null when there is no such file.
// Reference: docs/trust-model.md "Reviewer boundary".
export function pinExecutable(binaryPath: string): ExecutablePin | null {
  try {
    const absolute = path.resolve(binaryPath);
    const target = realpathSync(absolute);
    const { dev, ino, size, mode, uid, mtimeNs, ctimeNs } = statSync(target, { bigint: true });
    return { path: absolute, identity: [target, dev, ino, size, mode, uid, mtimeNs, ctimeNs].join(":") };
  } catch {
    return null;
  }
}

export function pinHolds(pin: ExecutablePin | null): boolean {
  return pin !== null && pinExecutable(pin.path)?.identity === pin.identity;
}

export const CHANGED_DURING_PROBE = "the executable changed while it was being probed";

// The only way a bundled adapter launches its critic: the admitted file or
// nothing. The name is never looked up on PATH again.
export function invokePinned(pin: ExecutablePin | null, invocation: RuntimeInvocation, timeoutMs: number): RuntimeInvocationResult {
  if (pin === null || !pinHolds(pin)) {
    return {
      status: "failed", failureReason: "spawn-failed", exitStatus: null, signal: null,
      errorCode: "ERR_TORTURE_REVIEWER_NOT_ADMITTED_FILE", stdout: "",
      stderr: pin === null
        ? `no probe admitted a ${invocation.command} executable; nothing was launched`
        : `${pin.path} is no longer the file the probe admitted; nothing was launched`
    };
  }
  return spawnDetached({ command: pin.path, args: invocation.args, cwd: invocation.cwd, timeoutMs });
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
