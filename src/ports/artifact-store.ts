import type { ReviewPacket, ReviewReceipt } from "../core/types.ts";

// Port: persists the two durable artifacts. Write-once: an existing packet
// or receipt is never overwritten. `detail`, when a store provides it, is a
// short human-readable failure explanation; the kernel bounds whatever it
// receives before exposing it on an outcome.
export interface WriteOutcome {
  ok: boolean;
  path?: string;
  problem?: string;
  detail?: string;
}

export type ReadOutcome =
  | { ok: true; value: unknown }
  | { ok: false; problem: string; detail?: string };

export interface ArtifactStorePort {
  resolveRunDir(packet: { packetSha256: string; createdAt: string }, baseDir?: string): string;
  writePacket(runDir: string, packet: ReviewPacket): WriteOutcome;
  writeReceipt(runDir: string, receipt: ReviewReceipt): WriteOutcome;
  readPacket(packetPath: string): ReadOutcome;
}
