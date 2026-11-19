// Parse a duration like "500ms", "10s" or "5m" into milliseconds.
const UNITS = { ms: 1, s: 1000, m: 60_000 };

export function parseDuration(text) {
  const match = /^(\d+)(ms|s|m)$/.exec(String(text).trim());
  if (!match) throw new Error(`invalid duration: ${text}`);
  return Number(match[1]) * UNITS[match[2]];
}
