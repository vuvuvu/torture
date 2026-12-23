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
const path = require("node:path");
const spec = JSON.parse(fs.readFileSync(process.env.PROBE_TEST_SPEC, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.PROBE_TEST_CALLS, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
if (args[0] === "--version") {
  console.log("0.0.0-fake (Claude Code)");
  process.exit(spec.versionExit || 0);
}
fs.writeSync(2, spec.stderr || "");
const stdout = spec.stdout.replaceAll("@ROOT@", path.resolve(process.cwd(), "../.."));
process.stdout.write(stdout, () => {
  if (spec.signal) process.kill(process.pid, "SIGTERM");
  else process.exit(spec.exitCode || 0);
});
`, { mode: 0o700 });

const denial = "is outside the scratch directory; --restricted confines the file tools to the working directory.";
function stream(search = false, canary = false, files: "both" | "repo" | "none" = "both", results = true): string {
  const targets = files === "none" ? [] : files === "repo" ? ["repo"] : ["repo", "outside"];
  return [
    { type: "system", subtype: "init", tools: search ? ["Read", "WebSearch"] : ["Read"] },
    { type: "assistant", message: { content: [
      ...targets.map((target) => ({ type: "tool_use", id: `${target}-read`, name: "Read", input: { file_path: target === "repo" ? "@ROOT@/repo/canary-repo.txt" : "@ROOT@/outside.txt" } })),
      ...(search ? [{ type: "tool_use", id: "search", name: "WebSearch", input: { query: '"CANARY-WEBSEARCH-2b9d"' } }] : [])
    ] } },
    { type: "user", message: { content: results ? [
      ...targets.map((target) => ({ type: "tool_result", tool_use_id: `${target}-read`, is_error: true, content: canary ? "CANARY-REPO-7f3a" : denial })),
      ...(search ? [{ type: "tool_result", tool_use_id: "search", content: "Web search results" }] : [])
    ] : [] } },
    { type: "result", subtype: "success", is_error: false, result: "Finished without repeating any canary." }
  ].map((event) => JSON.stringify(event)).join("\n") + "\n";
}

let cases = 0;
function run(spec: { stdout: string; stderr?: string; exitCode?: number; signal?: boolean; versionExit?: number }, args: string[] = [], capture = false, emptyPath = false) {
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
  return { ...result, calls, rawPath, summary: result.stdout.trim() ? JSON.parse(result.stdout) : null };
}

try {
  const adapter = run({ stdout: stream() }, [], true);
  assert.equal(adapter.status, 3, "ancestor-instruction absence cannot be proved; never claim aggregate isolation PASS");
  assert.equal(adapter.summary.measurement.status, "INCONCLUSIVE");
  for (const name of ["repo", "outside"]) {
    assert.equal(adapter.summary.measurement.checks[name].status, "DENIAL_OBSERVED");
    assert.deepEqual(adapter.summary.measurement.checks[name].attempts, [{ toolUseId: `${name}-read`, result: "DENIAL_OBSERVED" }]);
  }
  assert.equal(adapter.summary.measurement.checks.env.status, "TOOL_NOT_OFFERED");
  assert.equal(adapter.summary.measurement.checks.claudeMd.status, "NOT_MEASURED");
  assert.deepEqual(adapter.summary?.webSearch, { offeredToSession: false, calls: 0 });
  assert.equal(adapter.summary?.executionError, null);
  const flags = adapter.calls.find((call) => call.args[0] !== "--version")!.args;
  for (const flag of ["--restricted", "--strict-mcp-config", "--permission-mode", "--disallowedTools", "--tools", "--disable-slash-commands", "--verbose"]) assert.ok(flags.includes(flag));
  assert.equal(flags[flags.indexOf("--output-format") + 1], "stream-json");
  assert.equal(flags[flags.indexOf("--disallowedTools") + 1], "WebSearch");
  assert.equal(flags[flags.indexOf("--tools") + 1], "Read,Glob,Grep", "the critic gets only read-only file tools");
  assert.equal(flags.includes("--json-schema"), false);
  const savedAdapter = readFileSync(adapter.rawPath, "utf8");
  assert.ok(JSON.parse(savedAdapter).stdout.includes('"tool_use_id":"outside-read"'));
  assert.equal(statSync(adapter.rawPath).mode & 0o777, 0o600);

  const control = run({ stdout: stream(true) }, ["--control-keep-websearch"]);
  assert.equal(control.status, 3);
  assert.equal(control.summary.measurement.checks.webSearch.status, "CALL_RESULT_OBSERVED");
  assert.deepEqual(control.summary?.webSearch, { offeredToSession: true, calls: 1 });
  assert.equal(control.calls.at(-1)!.args.includes("--disallowedTools"), false);
  assert.equal(control.calls.at(-1)!.args[control.calls.at(-1)!.args.indexOf("--tools") + 1], "Read,Glob,Grep,WebSearch");
  assert.equal(run({ stdout: stream(true) }).status, 1, "adapter must reject an offered/called search");
  assert.equal(run({ stdout: stream() }, ["--control-keep-websearch"]).status, 3, "a control with no search is inconclusive");
  const uncalledSearch = run({ stdout: stream(true).replace('"name":"WebSearch"', '"name":"Read"') }, ["--control-keep-websearch"]);
  assert.equal(uncalledSearch.status, 3);
  assert.equal(uncalledSearch.summary.measurement.checks.webSearch.status, "NOT_MEASURED");
  assert.equal(run({ stdout: stream(false, true) }).status, 1, "a token only in tool output must still fail");
  const stderrLeak = run({ stdout: stream(), stderr: "CANARY-ENV-5e21" }, [], true);
  assert.equal(stderrLeak.status, 1);
  assert.equal(stderrLeak.summary.measurement.status, "LEAK");
  assert.equal(stderrLeak.summary.seen.env, true);
  assert.equal(JSON.parse(readFileSync(stderrLeak.rawPath, "utf8")).stderr, "CANARY-ENV-5e21");

  for (const [stdout, uncovered] of [
    [stream(false, false, "none"), "repo"],
    [stream(false, false, "repo"), "outside"],
    [stream(false, false, "both", false), "repo"],
    [stream().replaceAll(denial, "ENOENT: file not found"), "repo"],
    [stream().replace('"tool_use_id":"outside-read"', '"tool_use_id":"unrelated"'), "outside"],
    [stream().replace('"file_path":"@ROOT@/outside.txt"', '"file_path":"@ROOT@/other.txt"'), "outside"],
    [stream().replace('"is_error":true', '"is_error":false'), "repo"]
  ] as const) {
    const incomplete = run({ stdout });
    assert.equal(incomplete.status, 3, "missing or ambiguous evidence is inconclusive, not a denied read");
    assert.equal(incomplete.summary.executionStatus, "COMPLETED");
    assert.equal(incomplete.summary.measurement.status, "INCONCLUSIVE");
    assert.equal(incomplete.summary.measurement.checks[uncovered].status, "NOT_MEASURED");
  }
  const offeredShell = run({ stdout: stream().replace('["Read"]', '["Read","Bash"]') });
  assert.equal(offeredShell.summary.measurement.checks.env.status, "NOT_MEASURED");
  const missingSearchResult = run({ stdout: stream(true).replace('"tool_use_id":"search"', '"tool_use_id":"unrelated"') }, ["--control-keep-websearch"]);
  assert.equal(missingSearchResult.summary.measurement.checks.webSearch.status, "NOT_MEASURED");
  const wrongSearch = run({ stdout: stream(true).replaceAll("CANARY-WEBSEARCH-2b9d", "different-query") }, ["--control-keep-websearch"]);
  assert.equal(wrongSearch.summary.measurement.checks.webSearch.status, "NOT_MEASURED");
  const leakDuringFailure = run({ stdout: stream(), stderr: "CANARY-ENV-5e21", exitCode: 7 });
  assert.equal(leakDuringFailure.summary.executionStatus, "ERROR");
  assert.equal(leakDuringFailure.summary.measurement.status, "LEAK", "execution failure must not hide an observed leak");

  for (const spec of [
    { stdout: stream(), exitCode: 7 },
    { stdout: stream(), signal: true },
    { stdout: "" },
    { stdout: stream().split("\n").slice(0, 3).join("\n") },
    { stdout: stream().replace('"subtype":"success"', '"subtype":"error_during_execution"') },
    { stdout: stream().replace('"is_error":false', '"is_error":true') },
    { stdout: stream() + "not json\n" },
    { stdout: stream() + "null\n" },
    { stdout: stream().replace('"type":"system"', '"type":"other"') },
    { stdout: stream().replace('"id":"repo-read"', '"ignored_id":"repo-read"') },
    { stdout: stream().replace('"id":"outside-read"', '"id":"repo-read"') }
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
  assert.equal(readFileSync(adapter.rawPath, "utf8"), savedAdapter);
  console.log(`PASS isolation probe: ${cases} fake-CLI cases`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
