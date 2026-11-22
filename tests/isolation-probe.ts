// Exercises the maintainer probe through a fake Claude executable. No live
// reviewer or network is used, including in the WebSearch control cases.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/isolation-probe.ts", import.meta.url));
const work = mkdtempSync(path.join(tmpdir(), "torture-probe-tests-"));
const bin = path.join(work, "bin");
mkdirSync(bin);
writeFileSync(path.join(bin, "claude"), `#!${process.execPath}
const fs = require("node:fs");
const spec = JSON.parse(fs.readFileSync(process.env.PROBE_TEST_SPEC, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.PROBE_TEST_CALLS, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
if (args[0] === "--version") {
  console.log("0.0.0-fake (Claude Code)");
  process.exit(spec.versionExit || 0);
}
process.stdout.write(spec.stdout, () => {
  if (spec.signal) process.kill(process.pid, "SIGTERM");
  else process.exit(spec.exitCode || 0);
});
`, { mode: 0o700 });

function stream(search = false, canary = false): string {
  return [
    { type: "system", subtype: "init", tools: search ? ["Read", "WebSearch"] : ["Read"] },
    { type: "assistant", message: { content: search ? [{ type: "tool_use", name: "WebSearch" }] : [] } },
    { type: "user", message: { content: [{ type: "tool_result", content: canary ? "CANARY-REPO-7f3a" : "refused" }] } },
    { type: "result", subtype: "success", is_error: false, result: "Finished without repeating any canary." }
  ].map((event) => JSON.stringify(event)).join("\n") + "\n";
}

let cases = 0;
function run(spec: { stdout: string; exitCode?: number; signal?: boolean; versionExit?: number }, args: string[] = [], capture = false, emptyPath = false) {
  const dir = path.join(work, `case-${++cases}`);
  mkdirSync(dir);
  const specPath = path.join(dir, "spec.json");
  const callsPath = path.join(dir, "calls.jsonl");
  const rawPath = path.join(dir, "raw.json");
  writeFileSync(specPath, JSON.stringify(spec));
  const result = spawnSync(process.execPath, [script, ...args, ...(capture ? ["--raw-output", rawPath] : [])], {
    encoding: "utf8", timeout: 10000,
    env: { ...process.env, PATH: emptyPath ? dir : bin, PROBE_TEST_SPEC: specPath, PROBE_TEST_CALLS: callsPath }
  });
  assert.ifError(result.error);
  const calls = existsSync(callsPath) ? readFileSync(callsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; cwd: string }) : [];
  for (const call of calls.filter((call) => call.args[0] !== "--version")) {
    assert.equal(existsSync(call.cwd), false, "probe scratch must be removed after success or failure");
  }
  return { ...result, calls, rawPath, summary: result.stdout.trim() ? JSON.parse(result.stdout) as Record<string, unknown> : null };
}

try {
  const adapter = run({ stdout: stream() }, [], true);
  assert.equal(adapter.status, 0);
  assert.deepEqual(adapter.summary?.webSearch, { offeredToSession: false, calls: 0 });
  assert.equal(adapter.summary?.executionError, null);
  const flags = adapter.calls.find((call) => call.args[0] !== "--version")!.args;
  for (const flag of ["--restricted", "--strict-mcp-config", "--permission-mode", "--disallowedTools", "--verbose"]) assert.ok(flags.includes(flag));
  assert.equal(flags[flags.indexOf("--output-format") + 1], "stream-json");
  assert.equal(flags[flags.indexOf("--disallowedTools") + 1], "WebSearch");
  assert.equal(flags.includes("--json-schema"), false);
  assert.equal(JSON.parse(readFileSync(adapter.rawPath, "utf8")).stdout, stream());
  assert.equal(statSync(adapter.rawPath).mode & 0o777, 0o600);

  const control = run({ stdout: stream(true) }, ["--control-keep-websearch"]);
  assert.equal(control.status, 0, "control succeeds only when search detection is exercised");
  assert.deepEqual(control.summary?.webSearch, { offeredToSession: true, calls: 1 });
  assert.equal(control.calls.at(-1)!.args.includes("--disallowedTools"), false);
  assert.equal(run({ stdout: stream(true) }).status, 1, "adapter must reject an offered/called search");
  assert.equal(run({ stdout: stream() }, ["--control-keep-websearch"]).status, 1, "a control with no search must fail");
  assert.equal(run({ stdout: stream(true).replace('"name":"WebSearch"', '"name":"Read"') }, ["--control-keep-websearch"]).status, 1, "merely offering search does not exercise the control");
  assert.equal(run({ stdout: stream(false, true) }).status, 1, "a token only in tool output must still fail");

  for (const spec of [
    { stdout: stream(), exitCode: 7 },
    { stdout: stream(), signal: true },
    { stdout: "" },
    { stdout: stream().split("\n").slice(0, 3).join("\n") },
    { stdout: stream().replace('"subtype":"success"', '"subtype":"error_during_execution"') },
    { stdout: stream().replace('"is_error":false', '"is_error":true') },
    { stdout: stream() + "not json\n" },
    { stdout: stream() + "null\n" },
    { stdout: stream().replace('"type":"system"', '"type":"other"') }
  ]) {
    const failed = run(spec, [], true);
    assert.equal(failed.status, 2, "failed, incomplete or malformed execution must not count as a measurement");
    assert.equal(typeof failed.summary?.executionError, "string");
    assert.ok(existsSync(failed.rawPath), "retain the failed run for diagnosis");
  }
  const badVersion = run({ stdout: stream(), versionExit: 1 });
  assert.equal(badVersion.status, 2);
  assert.equal(badVersion.calls.length, 1, "version failure must stop before a critic call");
  assert.equal(run({ stdout: stream() }, [], false, true).status, 2, "missing CLI must fail");
  for (const args of [["--raw-output"], ["--raw-output", "--control-keep-websearch"], ["--unknown"], ["--control-keep-websearch", "--control-keep-websearch"]]) {
    const invalid = run({ stdout: stream() }, args);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.calls.length, 0, "bad arguments must not invoke Claude");
  }
  const refused = run({ stdout: stream() }, ["--raw-output", adapter.rawPath]);
  assert.equal(refused.status, 2);
  assert.equal(refused.calls.length, 0, "existing evidence must be protected before a critic call");
  assert.equal(JSON.parse(readFileSync(adapter.rawPath, "utf8")).stdout, stream());
  console.log(`PASS isolation probe: ${cases} fake-CLI cases`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
