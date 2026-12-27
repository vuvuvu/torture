// Runs one command so that nothing it leaves in its process group outlives
// the call, however the call ends. Used for declared checks, critic launches
// and critic probes; contained-process-helper.ts does the work.
// Reference: docs/trust-model.md "What TORTURE stops when a command ends".
import { spawnSync, type StdioOptions } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPlainObject } from "../core/helpers.ts";

const SELF = fileURLToPath(import.meta.url);
// The same extension as this file: .ts from source, .js when built.
const HELPER = path.join(path.dirname(SELF), `contained-process-helper${path.extname(SELF)}`);
// The helper times the command. This later limit covers only a helper that
// overruns, or a process outside the group still holding an output pipe.
const HELPER_MARGIN_MS = 10000;
// A longer Node timer would fire at once.
const MAX_TIMER_MS = 2 ** 31 - 1 - HELPER_MARGIN_MS;

export const NOT_CONTAINED = "ERR_TORTURE_PROCESSES_NOT_CONTAINED";
// The helper's exit statuses once it has seen that the group is gone.
export const GROUP_GONE = 0;
export const GROUP_GONE_AFTER_CANCEL = 3;

export interface ContainedResult {
  // As spawnSync reports them. A command that was stopped has no status.
  status: number | null;
  signal: NodeJS.Signals | null;
  // ETIMEDOUT, ENOBUFS, the spawn error, or NOT_CONTAINED.
  errorCode: string | null;
  // TORTURE's process group was told to stop while the command ran.
  cancelled: boolean;
  stdout: string;
  stderr: string;
  // The same output before decoding. Empty for a stream sent to a file.
  stdoutBytes: Uint8Array;
  stderrBytes: Uint8Array;
  // maxBuffer was passed, so the command was stopped and its output cut.
  outputTruncated: boolean;
}

export function runContained({ command, args, cwd, env, stdio, timeoutMs, maxBuffer }: {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdio: ["pipe" | "ignore", "pipe" | number, "pipe" | number];
  timeoutMs: number;
  maxBuffer?: number;
}): ContainedResult {
  const limitMs = Math.min(timeoutMs, MAX_TIMER_MS);
  // The extra pipe, fd 3, carries the helper's report of how the command ended.
  const options: StdioOptions = [...stdio, "pipe"];
  const result = spawnSync(process.execPath, ["--no-warnings", HELPER, "relay", String(process.pid), String(limitMs), command, ...args], {
    cwd, env, stdio: options, encoding: "buffer", maxBuffer, timeout: limitMs + HELPER_MARGIN_MS
  });
  const errorCode = (result.error as NodeJS.ErrnoException | undefined)?.code ?? null;
  const bytesOf = (value: unknown): Buffer => Buffer.isBuffer(value) ? value : Buffer.alloc(0);
  const [stdoutBytes, stderrBytes] = [bytesOf(result.stdout), bytesOf(result.stderr)];
  const ended = (fields: Partial<ContainedResult>): ContainedResult => ({
    status: null, signal: null, errorCode: null, cancelled: false,
    stdout: stdoutBytes.toString("utf8"),
    stderr: stderrBytes.toString("utf8"),
    stdoutBytes, stderrBytes, outputTruncated: errorCode === "ENOBUFS",
    ...fields
  });
  // The helper itself did not start, so nothing did.
  if (!result.pid && errorCode !== null) return ended({ errorCode });
  if (result.status !== GROUP_GONE && result.status !== GROUP_GONE_AFTER_CANCEL) return ended({ errorCode: NOT_CONTAINED });
  if (errorCode !== null) return ended({ errorCode });
  const report = parseReport(bytesOf(result.output[3]).toString("utf8"));
  if (report === null) return ended({ errorCode: NOT_CONTAINED });
  return ended({ ...report, cancelled: result.status === GROUP_GONE_AFTER_CANCEL });
}

function parseReport(text: string): Pick<ContainedResult, "status" | "signal" | "errorCode"> | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!isPlainObject(value)) return null;
    const { status, signal, errorCode } = value;
    return {
      status: typeof status === "number" ? status : null,
      signal: typeof signal === "string" ? signal as NodeJS.Signals : null,
      errorCode: typeof errorCode === "string" ? errorCode : null
    };
  } catch {
    return null;
  }
}
