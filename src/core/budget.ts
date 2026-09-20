export const DEFAULT_MAX_PACKET_BYTES = 180000;

export function resolveMaxPacketBytes(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.TORTURE_MAX_PACKET_BYTES;
  if (raw === undefined || raw === "") {
    return DEFAULT_MAX_PACKET_BYTES;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

export interface PacketBudgetOutcome {
  admitted: boolean;
  packetBytes: number;
  maxBytes: number;
}

export function evaluatePacketBudget({ packetBytes, maxBytes }: { packetBytes: number; maxBytes: number }): PacketBudgetOutcome {
  const admitted =
    Number.isSafeInteger(packetBytes) &&
    packetBytes > 0 &&
    Number.isSafeInteger(maxBytes) &&
    maxBytes > 0 &&
    packetBytes <= maxBytes;
  return { admitted, packetBytes, maxBytes };
}
