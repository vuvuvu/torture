// Dispose of one prepared review subject (lifecycle stage 8), and only
// when its preparation result positively establishes ownership. Every check
// runs before anything is removed, and the first failure refuses the
// cleanup. Cleanup reads no review state: it needs no handoff, run result
// or verified receipt, invokes no critic, derives no route and grants no
// authority. When to dispose of the subject is the caller's decision.
//
// The checks guard against accidental deletion and path confusion already
// in place when cleanup is called. They are not atomic: a same-user process
// that swaps paths between the checks and the removal is out of scope, and
// Node's filesystem API offers no openat-style removal that would close
// that window.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmdirSync, rmSync, unlinkSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { resolveDefaultArtifactRoot } from "./adapters/fs-artifact-store.ts";
import { isHex64, isPlainObject } from "./core/helpers.ts";
import type { SuppliedJson } from "./handoff.ts";
import { OWNERSHIP_MARKER } from "./prepare-subject.ts";
import { resolveRealPath } from "./run.ts";

export const CLEANUP_SUBJECT_USAGE = `usage:
  torture cleanup-subject --preparation <prepare-subject-result.json>

Removes one prepared review subject, and only when its ownership is
positively established: the subject root is still the canonical path
preparation recorded and a directory you own; it is not the source or the
default artifact root, and neither contains nor lies inside either; its
torture-ownership.json is a regular file you own whose kind,
preparationId, token, root, source and kernelVersion match the
preparation result; and it holds nothing preparation did not create,
apart from macOS Finder metadata: a .DS_Store that is a regular file you
own and starts with Finder's header. Any failed check refuses the cleanup
and removes nothing. An unmarked directory is never removed, whatever its
name. The marker is removed last, so an interrupted cleanup can be
finished by running it again.

Cleanup needs no handoff, run result or verified receipt: when to dispose
of the subject is the caller's decision. It invokes no critic, derives no
route, grants no authority, and never touches packets, receipts or the
source. The checks guard against accidental deletion and path confusion
present when cleanup is called. They are not atomic: a same-user process
that swaps paths while cleanup runs is out of scope.

Exit 0: removed, or already absent (nothing to remove). Exit 21: refused
(problem names the check). Exit 64: usage. Exit 1: an unexpected internal
failure.`;

/** What preparation creates in a subject root, and nothing else. */
const PREPARED_ENTRIES = new Set([OWNERSHIP_MARKER, "preparation.json", "repo"]);
// macOS Finder can write this into any directory it shows, including a
// subject root under the temporary parent. It is removed with the subject
// only when it is a regular file the current user owns whose first bytes
// are Finder's header (version 1, "Bud1"); anything else by that name is
// unexpected content.
const FINDER_METADATA = ".DS_Store";
const FINDER_METADATA_HEADER = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31]);
const MARKER_FIELDS = ["preparationId", "token", "root", "source", "kernelVersion"] as const;
const DETAIL_LIMIT = 200;
const LISTED_ENTRIES = 5;

export interface CleanupSubjectInput {
  preparation: SuppliedJson;
}

export interface CleanupSubjectDependencies {
  env?: NodeJS.ProcessEnv;
  readHome?: () => string;
  /** The uid owners must match; null where the platform has none. */
  currentUid?: () => number | null;
}

export interface CleanupSubjectOutcome {
  exitCode: 0 | 1 | 21;
  result: Record<string, unknown>;
}

// A check that failed. Nothing has been removed.
class CleanupRefusal extends Error {
  readonly problem: string;
  constructor(problem: string, detail: string) {
    super(detail);
    this.problem = problem;
  }
}

/** Parse cleanup-subject arguments; null is a usage error. */
export function parseCleanupSubjectArgs(argv: string[]): { preparation: string } | null {
  if (argv.length !== 2 || argv[0] !== "--preparation") return null;
  const value = argv[1];
  if (value === undefined || value.length === 0 || value.startsWith("--")) return null;
  return { preparation: value };
}

function defaultUid(): number | null {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

// Within or equal, after resolving both through realpath where they exist
// and through their nearest existing ancestor where they do not, as run
// resolves artifact placement.
function within(candidate: string, directory: string): boolean {
  return candidate === directory || candidate.startsWith(directory.endsWith(path.sep) ? directory : `${directory}${path.sep}`);
}

function overlaps(left: string, right: string): boolean {
  const a = resolveRealPath(left);
  const b = resolveRealPath(right);
  return within(a, b) || within(b, a);
}

export function cleanupSubject(input: CleanupSubjectInput, dependencies: CleanupSubjectDependencies = {}): CleanupSubjectOutcome {
  const known: Record<string, unknown> = { preparationId: null, root: null, artifactRootCheck: null };
  const state: { marker?: string } = {};
  try {
    return clean(input, dependencies, known, state);
  } catch (error) {
    if (error instanceof CleanupRefusal) {
      return outcome(21, "refused", known, { problem: error.problem, detail: error.message });
    }
    const message = error instanceof Error ? error.message : String(error);
    const detail = (message.split("\n")[0] ?? "").slice(0, DETAIL_LIMIT);
    const extra: Record<string, unknown> = { problem: "internal-error", detail: detail.length > 0 ? detail : undefined };
    if (state.marker !== undefined) {
      let retained: boolean;
      try {
        retained = lstatSync(state.marker, { throwIfNoEntry: false }) !== undefined;
      } catch {
        retained = true;
      }
      extra.markerRetained = retained;
    }
    return outcome(1, "failed", known, extra);
  }
}

function outcome(exitCode: 0 | 1 | 21, cleanup: string, known: Record<string, unknown>, extra: Record<string, unknown> = {}): CleanupSubjectOutcome {
  return { exitCode, result: { command: "cleanup-subject", cleanup, exitCode, ...known, ...extra } };
}

function clean(input: CleanupSubjectInput, dependencies: CleanupSubjectDependencies, known: Record<string, unknown>, state: { marker?: string }): CleanupSubjectOutcome {
  const currentUid = dependencies.currentUid ?? defaultUid;

  // 1. The preparation result describes a prepared subject.
  const supplied = input.preparation;
  if (!supplied.ok) {
    throw new CleanupRefusal("preparation-unreadable", `${supplied.problem}${supplied.detail ? ` (${supplied.detail.slice(0, DETAIL_LIMIT)})` : ""}`);
  }
  const preparation = supplied.value;
  if (!isPlainObject(preparation)) throw new CleanupRefusal("preparation-invalid", "the preparation result is not a JSON object");
  if (typeof preparation.preparationId === "string") known.preparationId = preparation.preparationId;
  const ownership = preparation.ownership;
  if (isPlainObject(ownership) && typeof ownership.root === "string") known.root = ownership.root;
  if (preparation.prepared !== true) throw new CleanupRefusal("preparation-invalid", "the preparation result does not describe a prepared subject");
  if (typeof preparation.preparationId !== "string" || typeof preparation.kernelVersion !== "string") {
    throw new CleanupRefusal("preparation-invalid", "the preparation result has no preparationId or kernelVersion");
  }
  if (typeof preparation.source !== "string" || !path.isAbsolute(preparation.source)) {
    throw new CleanupRefusal("preparation-invalid", "the preparation result's source is not an absolute path");
  }
  if (!isPlainObject(ownership) || typeof ownership.root !== "string" || !path.isAbsolute(ownership.root)) {
    throw new CleanupRefusal("preparation-invalid", "the ownership record has no absolute root");
  }
  const root = ownership.root;
  const marker = path.join(root, OWNERSHIP_MARKER);
  if (preparation.temp !== root || ownership.marker !== marker) {
    throw new CleanupRefusal("preparation-invalid", "the ownership record does not name the prepared subject root and its marker");
  }
  if (!isHex64(ownership.token)) throw new CleanupRefusal("preparation-invalid", "the ownership token is not 64 lowercase hex digits");
  const expected: Record<(typeof MARKER_FIELDS)[number], string> = {
    preparationId: preparation.preparationId,
    token: ownership.token,
    root,
    source: preparation.source,
    kernelVersion: preparation.kernelVersion
  };

  // 2. Nothing there is nothing to remove. A dangling symlink is not absent.
  if (lstatSync(root, { throwIfNoEntry: false }) === undefined) {
    return outcome(0, "already-absent", known);
  }

  // 3. The root is still the canonical path preparation recorded, so a
  // symlink at the root or at any ancestor is refused.
  let real: string;
  try {
    real = realpathSync(root);
  } catch {
    throw new CleanupRefusal("subject-root-not-canonical", "the subject root does not resolve");
  }
  if (real !== root) throw new CleanupRefusal("subject-root-not-canonical", `the subject root resolves to ${real}`);

  // 4. A directory the current user owns.
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory()) throw new CleanupRefusal("subject-not-directory", "the subject root is not a directory");
  if (!ownedByCurrentUser(rootStat, currentUid)) throw new CleanupRefusal("subject-root-not-owned", "the subject root belongs to another user");

  // 5. Not the source, in either direction.
  if (overlaps(root, preparation.source)) {
    throw new CleanupRefusal("target-overlaps-source", "the subject root is, contains or lies inside the source");
  }

  // 6. Not the durable default artifact root, in either direction. Run
  // directories under any other --out are outside the subject unless they
  // are inside it, which check 9 refuses.
  const artifactRoot = resolveDefaultArtifactRoot(dependencies.env ?? process.env, dependencies.readHome ?? homedir);
  if (artifactRoot.ok) {
    if (overlaps(root, artifactRoot.path)) {
      throw new CleanupRefusal("target-overlaps-artifact-root", `the subject root is, contains or lies inside the default artifact root ${artifactRoot.path}`);
    }
    known.artifactRootCheck = "clear";
  } else {
    known.artifactRootCheck = "not-checkable";
  }

  // 7. The marker is a regular file the current user owns. An unmarked
  // directory is never owned, whatever its name or location.
  const markerStat = lstatSync(marker, { throwIfNoEntry: false });
  if (markerStat === undefined) throw new CleanupRefusal("marker-absent", "the subject root has no ownership marker");
  if (!markerStat.isFile()) throw new CleanupRefusal("marker-not-regular-file", "the ownership marker is not a regular file");
  if (!ownedByCurrentUser(markerStat, currentUid)) throw new CleanupRefusal("marker-not-owned", "the ownership marker belongs to another user");

  // 8. The marker matches the preparation result. Values are never echoed,
  // so no token is printed.
  let recorded: unknown;
  try {
    recorded = JSON.parse(readFileSync(marker, "utf8"));
  } catch {
    throw new CleanupRefusal("marker-malformed", "the ownership marker is not JSON");
  }
  if (!isPlainObject(recorded)) throw new CleanupRefusal("marker-malformed", "the ownership marker is not a JSON object");
  const differing: string[] = [];
  if (recorded.kind !== "torture-prepared-subject") differing.push("kind");
  for (const field of MARKER_FIELDS) {
    if (recorded[field] !== expected[field]) differing.push(field);
  }
  if (differing.length > 0) {
    throw new CleanupRefusal("marker-mismatch", `the ownership marker differs from the preparation result in: ${differing.join(", ")}`);
  }

  // 9. Only what preparation created, and Finder metadata. Anything else,
  // such as a run directory written there with --out, means the whole root
  // cannot be asserted disposable. A subset is allowed so an interrupted
  // cleanup can be finished.
  const entries = readdirSync(root);
  const unexpected = entries.filter((entry) => !PREPARED_ENTRIES.has(entry) && !(entry === FINDER_METADATA && isFinderMetadata(path.join(root, entry), currentUid)));
  if (unexpected.length > 0) {
    const listed = unexpected.slice(0, LISTED_ENTRIES).map((entry) => JSON.stringify(entry.slice(0, 80))).join(", ");
    const finderNote = unexpected.includes(FINDER_METADATA) ? `; a ${FINDER_METADATA} is removed only when it is a regular file you own that starts with Finder's header` : "";
    throw new CleanupRefusal("unexpected-subject-content", `the subject root holds entries preparation did not create: ${listed}${unexpected.length > LISTED_ENTRIES ? ", ..." : ""}${finderNote}`);
  }

  // Removal. Recursive removal unlinks symlinks rather than following them.
  // The marker goes last, so a retry can still identify the subject; the
  // final rmdir fails rather than removing anything that appeared.
  state.marker = marker;
  for (const entry of entries) {
    if (entry !== OWNERSHIP_MARKER) rmSync(path.join(root, entry), { recursive: true });
  }
  unlinkSync(marker);
  rmdirSync(root);
  return outcome(0, "removed", known);
}

// Opened without following a symlink and without blocking on a FIFO, then
// checked through the open descriptor, so the bytes read are the file's.
function isFinderMetadata(file: string, currentUid: () => number | null): boolean {
  if (!lstatSync(file).isFile()) return false;
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return false;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !ownedByCurrentUser(stat, currentUid)) return false;
    const header = Buffer.alloc(FINDER_METADATA_HEADER.length);
    return readSync(fd, header, 0, header.length, 0) === header.length && header.equals(FINDER_METADATA_HEADER);
  } finally {
    closeSync(fd);
  }
}

function ownedByCurrentUser(stat: Stats, currentUid: () => number | null): boolean {
  const uid = currentUid();
  return uid === null || stat.uid === uid;
}
