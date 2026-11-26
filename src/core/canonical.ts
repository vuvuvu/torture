import { createHash } from "node:crypto";

export function canonicalize(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortValue);
  }
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map((key) => [key, sortValue(object[key])]));
  }
  return value;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// The hash and the canonical byte size both exclude the self-referential
// header fields packetSha256 and packetBytes, so they stay stable regardless
// of when they are assigned.
export function packetHeaderFields(object: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...object };
  delete rest.packetSha256;
  delete rest.packetBytes;
  return rest;
}

export function computePacketSha256(packet: Record<string, unknown>): string {
  return sha256Hex(canonicalize(packetHeaderFields(packet)));
}

export function canonicalPacketBytes(packet: Record<string, unknown>): number {
  return Buffer.byteLength(canonicalize(packetHeaderFields(packet)), "utf8");
}

export function computeContentSha256(content: string): string {
  return sha256Hex(content);
}
