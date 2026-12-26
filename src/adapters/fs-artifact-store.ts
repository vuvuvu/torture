import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isPlainObject, violation } from "../core/helpers.ts";
import type { ReviewPacket, ReviewReceipt, Violation } from "../core/types.ts";
import type { ArtifactStorePort, ReadOutcome, WriteOutcome } from "../ports/artifact-store.ts";

// Packets carry source, diffs, check output and project information, so the
// directories this store creates and the files it writes are owner-only.
// Existing directories, such as a caller's --out, keep their permissions.
// Platforms without POSIX modes ignore these.
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

const ROOT_DETAIL_LIMIT = 120;

export type ArtifactRootResolution = { ok: true; path: string } | { ok: false; detail: string };

// The durable artifact root used when the caller passes no --out:
// $TORTURE_HOME/runs, or ~/.torture/runs. It never depends on the working
// directory, so it cannot land in the source workspace or the prepared
// subject merely because TORTURE was started there. Run directories under
// it are retained; nothing in TORTURE prunes them.
export function resolveDefaultArtifactRoot(
  env: NodeJS.ProcessEnv = process.env,
  readHome: () => string = homedir
): ArtifactRootResolution {
  const configured = env.TORTURE_HOME;
  if (configured !== undefined && configured !== "") {
    if (!path.isAbsolute(configured)) {
      return { ok: false, detail: `TORTURE_HOME must be an absolute path, got ${JSON.stringify(configured.slice(0, ROOT_DETAIL_LIMIT))}` };
    }
    return { ok: true, path: path.join(configured, "runs") };
  }
  let home: string;
  try {
    home = readHome();
  } catch (error) {
    const message = (String((error as Error).message ?? error).split("\n")[0] ?? "").slice(0, ROOT_DETAIL_LIMIT);
    return { ok: false, detail: `the home directory cannot be determined (${message}); set TORTURE_HOME or pass --out` };
  }
  if (!path.isAbsolute(home)) {
    return { ok: false, detail: `the home directory ${JSON.stringify(home.slice(0, ROOT_DETAIL_LIMIT))} is not an absolute path; set TORTURE_HOME or pass --out` };
  }
  return { ok: true, path: path.join(home, ".torture", "runs") };
}

function writeArtifactExclusively(filePath: string, contents: string, problem: string): WriteOutcome {
  try {
    writeFileSync(filePath, contents, { flag: "wx", mode: PRIVATE_FILE_MODE });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return { ok: false, problem, path: filePath };
    }
    throw error;
  }
  return { ok: true, path: filePath };
}

// The names this store gives artifacts repeat facts the artifacts hold, so a
// packet or receipt copied over another run's files shows. Only names of the
// store's own form are compared; a renamed or exported copy has none.
export function locationViolations(paths: { receiptPath: string; packetPath: string }, receipt: unknown, packet: unknown): Violation[] {
  const violations: Violation[] = [];
  const file = /^receipt-([0-9a-f]{16})\.json$/.exec(path.basename(paths.receiptPath))?.[1];
  if (file !== undefined && isPlainObject(receipt) && typeof receipt.receiptId === "string" && receipt.receiptId.slice(0, 16) !== file) {
    violations.push(violation("verify.location.receipt", `the file is named for receipt ${file}, it holds ${receipt.receiptId}`));
  }
  if (!isPlainObject(packet) || typeof packet.packetSha256 !== "string") return violations;
  const packetSha256 = packet.packetSha256;
  for (const directory of new Set([paths.receiptPath, paths.packetPath].map((entry) => path.basename(path.dirname(path.resolve(entry)))))) {
    const run = /^[0-9]{14}-([0-9a-f]{8})$/.exec(directory)?.[1];
    if (run !== undefined && packetSha256.slice(0, 8) !== run) {
      violations.push(violation("verify.location.run", `run directory ${directory} was created for packet ${run}, not ${packetSha256}`));
    }
  }
  return violations;
}

// baseDir is where run directories are created when resolveRunDir gets no
// override; the kernel passes the caller's --out or the default root.
export function createFsArtifactStore({ baseDir }: { baseDir?: string } = {}): ArtifactStorePort {
  return {
    resolveRunDir(packet: { packetSha256: string; createdAt: string }, overrideBaseDir?: string): string {
      const stamp = String(packet.createdAt ?? "")
        .replace(/[^0-9]/g, "")
        .slice(0, 14);
      const dirName = stamp.length > 0 ? `${stamp}-${packet.packetSha256.slice(0, 8)}` : packet.packetSha256.slice(0, 8);
      const base = overrideBaseDir ?? baseDir;
      if (base === undefined) {
        throw new Error("the artifact store has no base directory");
      }
      return path.join(base, dirName);
    },

    writePacket(runDir: string, packet: ReviewPacket): WriteOutcome {
      mkdirSync(runDir, { recursive: true, mode: PRIVATE_DIR_MODE });
      return writeArtifactExclusively(
        path.join(runDir, "packet.json"),
        `${JSON.stringify(packet, null, 2)}\n`,
        "packet-exists"
      );
    },

    writeReceipt(runDir: string, receipt: ReviewReceipt): WriteOutcome {
      mkdirSync(runDir, { recursive: true, mode: PRIVATE_DIR_MODE });
      return writeArtifactExclusively(
        path.join(runDir, `receipt-${receipt.receiptId.slice(0, 16)}.json`),
        `${JSON.stringify(receipt, null, 2)}\n`,
        "receipt-exists"
      );
    },

    readPacket(packetPath: string): ReadOutcome {
      return readJsonFile(packetPath);
    }
  };
}

export function readJsonFile(filePath: string): ReadOutcome {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    return { ok: false, problem: "file-unreadable", detail: String((error as Error).message) };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch (error) {
    return { ok: false, problem: "file-unparseable", detail: String((error as Error).message) };
  }
}
