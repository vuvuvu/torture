export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const HEX64_PATTERN = /^[0-9a-f]{64}$/;

export function isHex64(value: unknown): value is string {
  return typeof value === "string" && HEX64_PATTERN.test(value);
}

const GIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/;

export function isGitSha(value: unknown): value is string {
  return typeof value === "string" && GIT_SHA_PATTERN.test(value);
}

export function violation(rule: string, detail: string): { rule: string; detail: string } {
  return { rule, detail };
}
