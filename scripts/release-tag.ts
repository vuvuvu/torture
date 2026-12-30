import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";

export function releaseDistTag(
  tag: string,
  manifest: { name: string; version: string },
  lock: { version: string; packages: Record<string, { version: string }> }
): "latest" | "next" {
  const match = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-rc\.[1-9]\d*)?$/.exec(tag);
  assert.ok(match, "release tag must be vX.Y.Z or vX.Y.Z-rc.N with positive N and no leading zeros");
  assert.equal(manifest.name, "torture", "package name must be torture");
  assert.equal(tag, `v${manifest.version}`, "release tag must match package.json version");
  assert.equal(lock.version, manifest.version, "package-lock.json version must match package.json");
  assert.equal(lock.packages[""]?.version, manifest.version, "lockfile root version must match package.json");
  return match[1] ? "next" : "latest";
}

if (import.meta.main) {
  const { RELEASE_TAG, GITHUB_OUTPUT } = process.env;
  assert.ok(RELEASE_TAG && GITHUB_OUTPUT, "missing release tag or workflow output path");
  const distTag = releaseDistTag(RELEASE_TAG, JSON.parse(readFileSync("package.json", "utf8")),
    JSON.parse(readFileSync("package-lock.json", "utf8")));
  appendFileSync(GITHUB_OUTPUT, `dist_tag=${distTag}\n`);
}
