// Invariant: the critic TORTURE launches is the file its probe admitted. An
// executable swapped between admission and launch is refused, never run.
//
// No real critic is called: "claude" and "codex" here are shell stubs on a
// private PATH that exit at once. This test sends no signals.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClaudeRuntime } from "../src/adapters/reviewer/claude.ts";
import { createCodexRuntime } from "../src/adapters/reviewer/codex.ts";
import type { CriticRequest, ReviewerRuntimePort, RuntimeInvocationResult } from "../src/ports/reviewer-runtime.ts";

const RUNTIMES: readonly (readonly [string, (pathEnv: string) => ReviewerRuntimePort])[] = [
  ["claude", (pathEnv) => createClaudeRuntime({ pathEnv, effortOverride: "" })],
  ["codex", (pathEnv) => createCodexRuntime({ pathEnv })]
];

function stub(file: string, body: string): void {
  writeFileSync(`${file}.new`, `#!/bin/sh\n${body}\n`);
  chmodSync(`${file}.new`, 0o755);
  renameSync(`${file}.new`, file);
}

// Answers both adapters' probe commands, then runs `onInvoke`.
const criticBody = (onInvoke: string, onVersion = "echo 1.0.0"): string =>
  `case "$1" in --version) ${onVersion};; auth) echo '{"loggedIn": true}';; login) echo 'Logged in';; *) ${onInvoke};; esac`;

function invoke(runtime: ReviewerRuntimePort, dir: string): RuntimeInvocationResult {
  const schemaPath = path.join(dir, "schema.json");
  writeFileSync(schemaPath, "{}");
  const request: CriticRequest = { scratchDir: dir, packetPath: path.join(dir, "packet.json"), schemaPath, schemaContent: "{}", outputPath: path.join(dir, "out.json"), promptText: "p", timeoutMs: 10000 };
  return runtime.invoke(request, runtime.buildInvocation(request));
}

function assertRefused(result: RuntimeInvocationResult): void {
  assert.deepEqual([result.status, result.failureReason, result.errorCode], ["failed", "spawn-failed", "ERR_TORTURE_REVIEWER_NOT_ADMITTED_FILE"]);
}

interface Setup { dir: string; name: string; target: string; launched: string; runtime: ReviewerRuntimePort }

// PATH is early:late; late/<name> is a symlink to the admitted file, `real`.
const swaps: [string, (setup: Setup) => void][] = [
  ["replaced", ({ target, launched }) => stub(target, criticBody(`echo swapped > '${launched}'`))],
  ["rewritten in place", ({ target, launched }) => writeFileSync(target, `#!/bin/sh\necho swapped > '${launched}'\n`)],
  ["re-pointed through its symlink", ({ dir, name, launched }) => {
    const other = path.join(dir, "other");
    stub(other, criticBody(`echo swapped > '${launched}'`));
    symlinkSync(other, path.join(dir, "late", `${name}.new`));
    renameSync(path.join(dir, "late", `${name}.new`), path.join(dir, "late", name));
  }],
  ["removed", ({ target }) => rmSync(target)]
];

const cases: [string, (setup: Setup) => void][] = [
  ["the admitted executable is launched", ({ dir, runtime }) => {
    assert.equal(runtime.probe().admitted, true);
    const result = invoke(runtime, dir);
    assert.deepEqual([result.status, result.stdout], ["completed", "admitted\n"]);
  }],
  ["a new file earlier on PATH does not replace the admitted one", ({ dir, name, launched, runtime }) => {
    assert.equal(runtime.probe().admitted, true);
    stub(path.join(dir, "early", name), criticBody(`echo swapped > '${launched}'`));
    const result = invoke(runtime, dir);
    assert.equal(existsSync(launched), false, "the swapped executable ran");
    assert.deepEqual([result.status, result.stdout], ["completed", "admitted\n"]);
  }],
  ...swaps.map(([how, swap]): [string, (setup: Setup) => void] => [`an executable ${how} after admission is refused`, (setup) => {
    assert.equal(setup.runtime.probe().admitted, true);
    swap(setup);
    const result = invoke(setup.runtime, setup.dir);
    assert.equal(existsSync(setup.launched), false, "the swapped executable ran");
    assertRefused(result);
  }]),
  ["an executable that changes during its own probe is not admitted", ({ dir, target, runtime }) => {
    stub(target, criticBody("echo admitted", `echo 1.0.0; echo '# changed' >> '${target}'`));
    assert.equal(runtime.probe().admitted, false);
    assertRefused(invoke(runtime, dir));
  }],
  ["a runtime that was never probed launches nothing", ({ dir, runtime }) => assertRefused(invoke(runtime, dir))]
];

let failed = 0;
for (const [name, create] of RUNTIMES) {
  for (const [title, run] of cases) {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "torture-pin-")));
    try {
      for (const sub of ["early", "late"]) mkdirSync(path.join(dir, sub));
      const target = path.join(dir, "real");
      stub(target, criticBody("echo admitted"));
      symlinkSync(target, path.join(dir, "late", name));
      const runtime = create([path.join(dir, "early"), path.join(dir, "late"), "/usr/bin", "/bin"].join(":"));
      run({ dir, name, target, launched: path.join(dir, "launched"), runtime });
      console.log(`ok - ${name}: ${title}`);
    } catch (error) {
      failed += 1;
      console.log(`not ok - ${name}: ${title}\n    ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
const total = RUNTIMES.length * cases.length;
console.log(`${total - failed}/${total} reviewer executable pin cases passed`);
if (failed > 0) process.exit(1);
