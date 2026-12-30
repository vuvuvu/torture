import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmdirSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  CaptureEntry, CapturedCheckRun, CriticCallIdentity, CriticReturn, EvidenceCapturePort, EvidenceCaptureSummary, RawCheckOutput, TemporaryStream
} from "../ports/evidence-capture.ts";

// Kept per stream. The reviewer's pipes already stop at this size; a check's
// output has no limit while it runs, so a larger stream keeps its first
// quarter and last three quarters, with the size and hash of the whole.
export const CAPTURE_LIMIT_BYTES = 64 * 1024 * 1024;
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const CHUNK_BYTES = 1024 * 1024;
const DETAIL_LIMIT = 200;

interface StreamPart { file: string; offset: number; bytes: number; sha256: string }
type StreamRecord =
  | { state: "persisted" | "truncated"; bytes: number; sha256: string; omittedBytes: number; parts: StreamPart[] }
  // missing: there was nothing to store. failed: there was, and it is not here.
  | { state: "missing" | "failed"; reason: string };

// What is kept of an open file: its whole size and hash, and each kept range
// at its offset in the original output and where the file holds it now.
interface Range { suffix: "" | ".head" | ".tail" | ".rest"; offset: number; at: number; bytes: number }
interface Kept { bytes: number; sha256: string; ranges: Range[] }

// Files and directories one attempt created, so that a failed attempt can
// name or remove exactly those.
type Made = { path: string; directory: boolean }[];

function firstLine(error: unknown): string {
  return ((error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "").slice(0, DETAIL_LIMIT);
}

// Hashes one range of an open file and, given a target, copies it there.
function readRange(fd: number, offset: number, length: number, target?: { path: string; made: Made }): string {
  const hash = createHash("sha256");
  const out = target === undefined ? null : create(target.path, target.made);
  try {
    const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, Math.max(length, 1)));
    let done = 0;
    while (done < length) {
      const read = readChunk(fd, buffer, length - done, offset + done);
      hash.update(buffer.subarray(0, read));
      for (let written = 0; out !== null && written < read;) written += writeSync(out, buffer, written, read - written);
      done += read;
    }
  } finally {
    if (out !== null) closeSync(out);
  }
  return hash.digest("hex");
}

function readChunk(fd: number, buffer: Buffer, wanted: number, position: number): number {
  const read = readSync(fd, buffer, 0, Math.min(buffer.length, wanted), position);
  if (read === 0) throw new Error(`the stream ended at ${position} bytes, before its recorded size`);
  return read;
}

function create(file: string, made: Made): number {
  const fd = openSync(file, "wx", PRIVATE_FILE_MODE);
  made.push({ path: file, directory: false });
  return fd;
}

function createDirectory(directory: string, made: Made): void {
  mkdirSync(directory, { mode: PRIVATE_DIR_MODE });
  made.push({ path: directory, directory: true });
}

function writeNew(file: string, content: string | Uint8Array, made: Made): void {
  const fd = create(file, made);
  try {
    writeFileSync(fd, content);
  } finally {
    closeSync(fd);
  }
}

function removeMade(made: Made): void {
  for (const { path: target, directory } of made.reverse()) {
    try {
      if (directory) rmdirSync(target); else unlinkSync(target);
    } catch { /* what is left is a partial copy; the entry already says failed */ }
  }
}

function survey(fd: number, limitBytes: number): Kept {
  const bytes = fstatSync(fd).size;
  const sha256 = readRange(fd, 0, bytes);
  if (bytes <= limitBytes) return { bytes, sha256, ranges: [{ suffix: "", offset: 0, at: 0, bytes }] };
  const head = Math.floor(limitBytes / 4);
  const tail = limitBytes - head;
  return { bytes, sha256, ranges: [{ suffix: ".head", offset: 0, at: 0, bytes: head }, { suffix: ".tail", offset: bytes - tail, at: bytes - tail, bytes: tail }] };
}

// Cuts a file that is over the limit to its kept ranges, in place, so it needs
// no free space: the tail moves down to follow the head. If a write fails, the
// file keeps its full length, because cutting it then would drop the part of
// the tail that did not move. left says what such a file still holds, and
// kept what a copy within the limit can take from it.
interface Trimmed { kept: Kept; left?: Range[]; error?: string }
function trimInPlace(fd: number, kept: Kept): Trimmed {
  const [head, tail] = kept.ranges;
  if (head === undefined || tail === undefined) return { kept };
  const [buffer, before] = [Buffer.alloc(CHUNK_BYTES), Buffer.alloc(CHUNK_BYTES)];
  let done = 0;
  let writing = { at: 0, bytes: 0 };
  try {
    while (done < tail.bytes) {
      const read = readChunk(fd, buffer, tail.bytes - done, tail.at + done);
      for (let written = 0; written < read;) {
        writing = { at: head.bytes + done, bytes: readChunk(fd, before, read - written, head.bytes + done) };
        const count = writeSync(fd, buffer, written, writing.bytes, writing.at);
        writing.bytes = 0;
        written += count;
        done += count;
      }
    }
    ftruncateSync(fd, head.bytes + done);
    return { kept: { ...kept, ranges: [head, { ...tail, at: head.bytes }] } };
  } catch (error) {
    // Everything from here on is still the original output at its own offset.
    const intact = head.bytes + done + changedBytes(fd, before.subarray(0, writing.bytes), writing.at);
    const moved = Math.min(done, Math.max(0, intact - tail.offset));
    const left: Range[] = intact === head.bytes
      ? [{ suffix: "", offset: 0, at: 0, bytes: kept.bytes }]
      : [head, { ...tail, at: head.bytes, bytes: moved }, { suffix: ".rest" as const, offset: intact, at: intact, bytes: kept.bytes - intact }].filter((range) => range.bytes > 0);
    return { kept: intact <= tail.at ? kept : { ...kept, ranges: left }, left, error: `the file was not cut to the limit (${firstLine(error)})` };
  }
}

// How far a failed write changed the file, from what was there before it. All
// of it, when that cannot be read back.
function changedBytes(fd: number, before: Buffer, at: number): number {
  const now = Buffer.alloc(before.length);
  try {
    for (let done = 0; done < now.length;) done += readChunk(fd, now.subarray(done), now.length - done, at + done);
  } catch {
    return before.length;
  }
  let changed = before.length;
  while (changed > 0 && now[changed - 1] === before[changed - 1]) changed -= 1;
  return changed;
}

const omitted = (kept: Kept, ranges = kept.ranges): number => kept.bytes - ranges.reduce((sum, range) => sum + range.bytes, 0);

function copyStream(root: string, fd: number, name: string, kept: Kept, made: Made): StreamRecord {
  const parts = kept.ranges.map(({ suffix, offset, at, bytes }): StreamPart => {
    const file = `${name}${suffix}`;
    return { file, offset, bytes, sha256: readRange(fd, at, bytes, { path: path.join(root, file), made }) };
  });
  return { state: omitted(kept) > 0 ? "truncated" : "persisted", bytes: kept.bytes, sha256: kept.sha256, omittedBytes: omitted(kept), parts };
}

// A check can replace the path of its own output file. The descriptor still
// reads the output, but then nothing at that path holds it.
function isAt(fd: number, file: string): boolean {
  try {
    const [open, named] = [fstatSync(fd), lstatSync(file)];
    return named.isFile() && open.ino === named.ino && open.dev === named.dev;
  } catch {
    return false;
  }
}

function saveBytes(root: string, content: Uint8Array | null, name: string, made: Made): StreamRecord {
  if (content === null) return { state: "missing", reason: "the reviewer adapter returned no output" };
  writeNew(path.join(root, name), content, made);
  const sha256 = createHash("sha256").update(content).digest("hex");
  return { state: "persisted", bytes: content.length, sha256, omittedBytes: 0, parts: [{ file: name, offset: 0, bytes: content.length, sha256 }] };
}

// The critic could put anything at its output path, so only a regular file
// there is copied; a link is not followed to a file elsewhere. O_NONBLOCK
// keeps a FIFO from blocking the open.
function saveOutputFile(root: string, source: string, name: string, limitBytes: number, made: Made): StreamRecord {
  let fd: number;
  try {
    fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT"
      ? { state: "missing", reason: "the reviewer wrote no output file" }
      : { state: "failed", reason: `the reviewer's output file could not be opened, or is a link (${code ?? "unknown"})` };
  }
  try {
    return fstatSync(fd).isFile() ? copyStream(root, fd, name, survey(fd, limitBytes), made) : { state: "failed", reason: "the reviewer's output path is not a regular file" };
  } catch (error) {
    return { state: "failed", reason: `the reviewer's output file could not be stored (${firstLine(error)})` };
  } finally {
    closeSync(fd);
  }
}

function saveJson(root: string, name: string, value: unknown, made: Made = []): string {
  const file = path.join(root, name);
  writeNew(file, `${JSON.stringify(value, null, 2)}\n`, made);
  return file;
}

// The rest is stored when only the answer file could not be. That file is about
// to go with the scratch directory, so it alone is tried in temporary storage.
function outputFailure(reason: string, outputPath: string, limitBytes: number, made: Made): Omit<CaptureEntry, "record" | "state"> {
  let temporary: string | undefined;
  const copied: Made = [];
  try {
    temporary = mkdtempSync(path.join(tmpdir(), "torture-critic-output-"));
    copied.push({ path: temporary, directory: true });
    const again = saveOutputFile(temporary, outputPath, "output", limitBytes, copied);
    if (again.state === "persisted" || again.state === "truncated") {
      return { detail: `${reason}${again.state === "truncated" ? `; the temporary copy leaves out ${again.omittedBytes} of its ${again.bytes} bytes` : ""}`, temporaryPath: temporary, ...partialFiles(made) };
    }
  } catch { /* reported as not stored */ }
  const left = partialFiles([...made, ...copied]);
  if (partialFiles(copied).partialFiles === undefined) removeMade(copied);
  return { detail: `${reason}; no complete copy of it was kept`, ...left };
}

function saveCritic(root: string, identity: CriticCallIdentity, returned: CriticReturn, limitBytes: number, made: Made, retryOutput: boolean): Omit<CaptureEntry, "record"> {
  const { stdout, stderr, outputPath, ...facts } = returned;
  if (identity.phase !== undefined) {
    root = path.join(root, identity.phase);
    createDirectory(root, made);
  }
  createDirectory(path.join(root, "critic"), made);
  const outputMade: Made = [];
  const streams = {
    stdout: saveBytes(root, stdout, "critic/stdout", made),
    stderr: saveBytes(root, stderr, "critic/stderr", made),
    outputFile: saveOutputFile(root, outputPath, "critic/output", limitBytes, outputMade)
  };
  made.push(...outputMade);
  const file = saveJson(root, "critic.json", { ...identity, ...facts, ...streams }, made);
  if (streams.outputFile.state === "failed") {
    const cut = returned.outputTruncated ? "the reviewer's stdout or stderr passed a size limit; " : "";
    const reason = `${cut}${streams.outputFile.reason}`;
    return { state: "failed", path: file, ...(retryOutput ? outputFailure(reason, outputPath, limitBytes, outputMade) : { detail: reason }) };
  }
  if (returned.outputTruncated || streams.outputFile.state === "truncated") {
    return { state: "truncated", path: file, detail: "the reviewer's output passed a size limit; the rest was not kept" };
  }
  // Not every runtime writes an output file, so having none is only recorded.
  return streams.stdout.state === "missing"
    ? { state: "missing", path: file, detail: streams.stdout.reason }
    : { state: "persisted", path: file };
}

const checkName = (run: CapturedCheckRun): string => `check-${String(run.index).padStart(3, "0")}`;
const checkRecord = (run: CapturedCheckRun): string => `check:${run.index}`;

/** Files a failed attempt created and that are still there, for the entry. */
function partialFiles(made: Made): Pick<CaptureEntry, "partialFiles"> {
  const left = made.filter((item) => !item.directory && existsSync(item.path)).map((item) => item.path);
  return left.length === 0 ? {} : { partialFiles: left };
}

function describeTemporary(file: string, { kept, left = kept?.ranges ?? [], error }: Partial<Trimmed>, present: boolean): TemporaryStream {
  if (kept === undefined) return { state: "unmeasured", error: error ?? "unknown", ...(present ? { file } : {}) };
  const parts = present ? left.map(({ offset, at, bytes }) => ({ file, fileOffset: at, offset, bytes })) : [];
  return {
    state: !present ? "missing" : omitted(kept, left) > 0 ? "truncated" : "whole",
    bytes: kept.bytes, sha256: kept.sha256, omittedBytes: present ? omitted(kept, left) : kept.bytes, parts, ...(error === undefined ? {} : { error })
  };
}

/**
 * One capture directory per cycle, created under the artifact base the kernel
 * has already refused to place inside the review repository. Every file is
 * created exclusively and never rewritten. limitBytes is a parameter for tests.
 */
export function createFsEvidenceCapture({ baseDir, declared, limitBytes = CAPTURE_LIMIT_BYTES }: { baseDir: string; declared: Record<string, unknown>; limitBytes?: number }): EvidenceCapturePort {
  let directory: string | undefined;
  const entries: CaptureEntry[] = [];

  // Nothing is captured without a directory: a cycle that stopped before its
  // first check ran nothing.
  const attempt = (record: string, save: (root: string, made: Made) => Omit<CaptureEntry, "record">, onFailure: (made: Made, detail: string) => Partial<CaptureEntry> = partialFiles): void => {
    if (directory === undefined) return;
    const made: Made = [];
    try {
      entries.push({ record, ...save(directory, made) });
    } catch (error) {
      const detail = firstLine(error);
      entries.push({ record, state: "failed", detail, ...onFailure(made, detail) });
    }
  };

  // One attempt to store a check, from the ranges given. A failed attempt
  // throws what stopped it, with the partial copy it made.
  const storeCheck = (root: string, run: CapturedCheckRun, raw: RawCheckOutput, stdoutKept: Kept, stderrKept: Kept, made: Made): Omit<CaptureEntry, "record"> => {
    const name = checkName(run);
    createDirectory(path.join(root, name), made);
    const stdout = copyStream(root, raw.stdoutFd, `${name}/stdout`, stdoutKept, made);
    const stderr = copyStream(root, raw.stderrFd, `${name}/stderr`, stderrKept, made);
    const file = saveJson(root, `${name}.json`, { ...run, stdout, stderr }, made);
    const cut = omitted(stdoutKept) + omitted(stderrKept) > 0;
    return { state: cut ? "truncated" : "persisted", path: file, ...(cut ? { detail: `output over ${limitBytes} bytes was cut; the record gives its size and hash` } : {}) };
  };

  return {
    open() {
      try {
        mkdirSync(baseDir, { recursive: true, mode: PRIVATE_DIR_MODE });
        directory = mkdtempSync(path.join(path.resolve(baseDir), "capture-"));
        saveJson(directory, "capture.json", {
          recordType: "torture-capture", version: "1", createdAt: new Date().toISOString(), ...declared,
          limitBytesPerStream: limitBytes,
          note: "What this machine observed while the cycle ran. It is not the review packet, and nothing here shows that a critic saw it; admission.json says what was decided about the packet. A declared check without a check-NNN.json did not finish or did not run."
        });
        return { ok: true };
      } catch (error) {
        directory = undefined;
        return { ok: false, detail: firstLine(error) };
      }
    },

    saveCheck(run, raw) {
      if (directory === undefined) return false;
      const made: Made = [];
      try {
        entries.push({ record: checkRecord(run), ...storeCheck(directory, run, raw, survey(raw.stdoutFd, limitBytes), survey(raw.stderrFd, limitBytes), made) });
        return true;
      } catch (error) {
        // The raw files still hold everything, so the partial copy only takes
        // space. retryCheck replaces this entry.
        removeMade(made);
        entries.push({ record: checkRecord(run), state: "failed", detail: firstLine(error), check: run, temporaryPath: raw.rawDirectory });
        return false;
      }
    },

    retryCheck(run, raw) {
      const at = entries.findIndex((entry) => entry.record === checkRecord(run));
      const first = entries[at];
      if (directory === undefined || first === undefined) return [];
      // Each stream by itself, so that trouble with one does not drop what is
      // known of the other.
      const measure = (fd: number): Partial<Trimmed> => {
        try {
          return trimInPlace(fd, survey(fd, limitBytes));
        } catch (error) {
          return { error: firstLine(error) };
        }
      };
      const [stdout, stderr] = [measure(raw.stdoutFd), measure(raw.stderrFd)];
      const made: Made = [];
      try {
        if (stdout.kept === undefined || stderr.kept === undefined) throw new Error("a stream could not be read");
        const saved = storeCheck(directory, run, raw, stdout.kept, stderr.kept, made);
        entries[at] = { record: first.record, ...saved, detail: [saved.detail, `stored on a second attempt; the first failed (${first.detail})`].filter(Boolean).join("; ") };
        return [];
      } catch {
        const [hasStdout, hasStderr] = [isAt(raw.stdoutFd, path.join(raw.rawDirectory, "stdout")), isAt(raw.stderrFd, path.join(raw.rawDirectory, "stderr"))];
        // A partial copy goes only while the raw files hold the same bytes.
        if (hasStdout && hasStderr) removeMade(made);
        const temporaryStreams = { stdout: describeTemporary("stdout", stdout, hasStdout), stderr: describeTemporary("stderr", stderr, hasStderr) };
        const described = [temporaryStreams.stdout, temporaryStreams.stderr];
        const problems = [
          described.some((stream) => stream.state !== "whole") ? "not all of the output is left or could be read" : "",
          described.some((stream) => stream.state !== "unmeasured" && stream.error !== undefined) ? "a file over the limit was not cut" : ""
        ].filter(Boolean);
        entries[at] = {
          record: first.record, state: "failed",
          detail: `${[first.detail, ...problems].join("; ")}${problems.length === 0 ? "" : ": see temporaryStreams"}`,
          check: run,
          ...(hasStdout || hasStderr ? { temporaryPath: raw.rawDirectory } : {}),
          temporaryStreams,
          ...partialFiles(made)
        };
        return [...(hasStdout ? ["stdout"] : []), ...(hasStderr ? ["stderr"] : [])];
      }
    },

    saveAdmission(admission) {
      attempt("admission", (root, made) => ({ state: "persisted", path: saveJson(root, "admission.json", admission, made) }));
    },

    saveCriticStarted(identity: CriticCallIdentity) {
      attempt(identity.phase === undefined ? "critic-started" : `${identity.phase}-started`, (root, made) => ({ state: "persisted", path: saveJson(root, identity.phase === undefined ? "critic-started.json" : `${identity.phase}-started.json`, identity, made) }));
    },

    saveCriticReturn(identity: CriticCallIdentity, returned: CriticReturn) {
      // The scratch directory and these buffers are about to go, so a copy
      // that cannot be stored is tried once more in temporary storage.
      attempt(identity.phase ?? "critic", (root, made) => saveCritic(root, identity, returned, limitBytes, made, true), (made, detail) => {
        const copied: Made = [];
        try {
          const temporary = mkdtempSync(path.join(tmpdir(), "torture-critic-output-"));
          copied.push({ path: temporary, directory: true });
          const copy = saveCritic(temporary, identity, returned, limitBytes, copied, false);
          return { ...(copy.detail === undefined ? {} : { detail: `${detail}; in the temporary copy: ${copy.detail}` }), temporaryPath: temporary, ...partialFiles(made) };
        } catch {
          return partialFiles([...made, ...copied]);
        }
      });
    },

    saveUnpersistedReceipt(receipt) {
      attempt("unpersisted-receipt", (root, made) => ({ state: "persisted", path: saveJson(root, "unpersisted-receipt.json", receipt, made) }));
    },

    summary(): EvidenceCaptureSummary | undefined {
      if (directory === undefined) return undefined;
      return { state: entries.every((entry) => entry.state === "persisted") ? "persisted" : "incomplete", directory, entries: entries.map((entry) => ({ ...entry })) };
    }
  };
}
