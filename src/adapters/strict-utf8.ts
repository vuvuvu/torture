// Fatal: invalid sequences are reported rather than becoming U+FFFD.
// ignoreBOM: a leading BOM is kept as U+FEFF rather than stripped. Together
// they mean a decoded string re-encodes to exactly the bytes it came from.
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// For bytes that become packet text. The packet is JSON text, so it can only
// carry valid UTF-8; a lossy decode would put U+FFFD where the source has
// other bytes and then hash that substitute as if it were the source. Null
// means the bytes are not valid UTF-8: the caller must refuse the evidence,
// never fall back to a lossy copy.
// Reference: docs/trust-model.md "Evidence identity"; tests/utf8-evidence.ts.
export function decodeStrictUtf8(bytes: Uint8Array): string | null {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    return null;
  }
}
