import assert from "node:assert/strict";
import { releaseDistTag } from "../scripts/release-tag.ts";

function metadata(version: string) {
  return { manifest: { name: "torture", version }, lock: { version, packages: { "": { version } } } };
}

for (const [version, expected] of [["0.0.0", "latest"], ["12.3.40", "latest"],
  ["0.4.0-rc.1", "next"], ["0.4.0-rc.2", "next"], ["1.2.3-rc.10", "next"]] as const) {
  const { manifest, lock } = metadata(version);
  const tag = `v${version}`;
  assert.equal(releaseDistTag(tag, manifest, lock), expected);
  assert.throws(() => releaseDistTag(tag, { ...manifest, name: "other" }, lock), /package name/);
  assert.throws(() => releaseDistTag(tag, { ...manifest, version: "9.9.9" }, lock), /release tag must match/);
  assert.throws(() => releaseDistTag(tag, manifest, { ...lock, version: "9.9.9" }), /package-lock.json/);
  assert.throws(() => releaseDistTag(tag, manifest, { ...lock, packages: {} }), /lockfile root/);
}

for (const tag of ["1.2.3", "v1.2", "v01.2.3", "v1.02.3", "v1.2.03-rc.1", "v1.2.3+build",
  "v1.2.3-beta.1", "v1.2.3-RC.1", "v1.2.3-rc", "v1.2.3-rc.", "v1.2.3-rc.0", "v1.2.3-rc.01",
  "v1.2.3-rc.-1", "v1.2.3-rc.1.2", "v1.2.3-rc.1+build", "v1.2.3-rc.1x", "v1.2.3\n"]) {
  const { manifest, lock } = metadata(tag.slice(1));
  assert.throws(() => releaseDistTag(tag, manifest, lock), /release tag must be/);
}
