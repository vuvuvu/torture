// Parse a duration like "500ms", "1.5s", "5m" or "2h" into milliseconds.
const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

export function parseDuration(text) {
  const match = /^(\d+)(?:\.(\d+))?(ms|s|m|h)$/.exec(String(text).trim());
  if (!match) throw new Error(`invalid duration: ${text}`);
  const factor = UNITS[match[3]];
  const fraction = match[2] ?? "";
  // Scale the fractional digits as an integer so 2.01s is 2000 + 10, not
  // the float product 2.01 * 1000.
  return Number(match[1]) * factor + (Number(fraction || 0) * factor) / 10 ** fraction.length;
}
