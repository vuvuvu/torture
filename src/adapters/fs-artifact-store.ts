import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ReviewPacket, ReviewReceipt } from "../core/types.ts";
import type { ArtifactStorePort, ReadOutcome, WriteOutcome } from "../ports/artifact-store.ts";

export const DEFAULT_RUNS_DIR = "torture-runs";

function writeArtifactExclusively(filePath: string, contents: string, problem: string): WriteOutcome {
  try {
    writeFileSync(filePath, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return { ok: false, problem, path: filePath };
    }
    throw error;
  }
  return { ok: true, path: filePath };
}

export function createFsArtifactStore({ baseDir = DEFAULT_RUNS_DIR }: { baseDir?: string } = {}): ArtifactStorePort {
  return {
    resolveRunDir(packet: { packetSha256: string; createdAt: string }, overrideBaseDir?: string): string {
      const stamp = String(packet.createdAt ?? "")
        .replace(/[^0-9]/g, "")
        .slice(0, 14);
      const dirName = stamp.length > 0 ? `${stamp}-${packet.packetSha256.slice(0, 8)}` : packet.packetSha256.slice(0, 8);
      return path.join(overrideBaseDir ?? baseDir, dirName);
    },

    writePacket(runDir: string, packet: ReviewPacket): WriteOutcome {
      mkdirSync(runDir, { recursive: true });
      return writeArtifactExclusively(
        path.join(runDir, "packet.json"),
        `${JSON.stringify(packet, null, 2)}\n`,
        "packet-exists"
      );
    },

    writeReceipt(runDir: string, receipt: ReviewReceipt): WriteOutcome {
      mkdirSync(runDir, { recursive: true });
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
