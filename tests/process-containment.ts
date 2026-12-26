// Invariant: when a declared check or a critic call ends, however it ends,
// nothing it started in its process group is still running.
//
// Safety: every process here is a fixture this test starts. Each one carries
// the case's private directory in its command line, so the process table shows
// whether it is running without trusting a recorded pid. No signal 0 is sent.
// The test sends one signal in each cancellation case, to a driver process it
// spawned and has not reaped, whose pid therefore cannot belong to anything
// else. Two of the three kinds go to the driver's process group, and only after
// signalGroup has seen that the driver leads that group and started every
// member of it. Each fixture ends on its own within FIXTURE_SECONDS, so a
// failing run leaves nothing behind for long and nothing has to be killed.
// No real critic is called: "claude" and "codex" here are shell stubs on a
// private PATH.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runDeclaredChecks } from "../src/adapters/check-runner.ts";
import { createClaudeRuntime } from "../src/adapters/reviewer/claude.ts";
import { createCodexRuntime } from "../src/adapters/reviewer/codex.ts";
import type { CriticRequest, ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";
import { review } from "../src/review.ts";

const FIXTURE_SECONDS = 15;
const SELF = fileURLToPath(import.meta.url);

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(repo: string, content: string): string {
  writeFileSync(path.join(repo, "file.txt"), content);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "fixture");
  return git(repo, "rev-parse", "HEAD");
}

interface Fixture { dir: string; repo: string; base: string; candidate: string }

// Driver mode: a stand-in for a TORTURE process that is running one check.
if (process.argv[2] === "--driver") {
  const [mode, fixture, command, secondCommand] = process.argv.slice(3) as [string, string, string, string];
  const { dir, repo, base, candidate } = JSON.parse(fixture) as Fixture;
  if (mode === "review") {
    // The real review and cycle; only doctor and the critic are stand-ins.
    const outcome = await review({
      source: repo, base, reviewer: "claude", outDir: path.join(dir, "artifacts"),
      input: {
        mission: "Change file.txt.", acceptanceCriteria: ["file.txt is changed"], intentSource: "harness",
        workerClaims: ["I changed file.txt"], checks: [{ command, timeoutMs: 60000 }], omittedEvidence: ["Nothing else was looked at."]
      }
    }, { doctor: () => ({ exitCode: 0, result: { ready: true } }), acceptScope: () => true });
    process.stdout.write(JSON.stringify({ exitCode: outcome.exitCode, problem: outcome.result.problem, invocation: outcome.result.invocation }));
  } else {
    // `torture review` installs handlers, so the signal does not end it.
    if (mode === "handled") process.on("SIGINT", () => {});
    const outcome = runDeclaredChecks({ repo, candidate, checks: [{ command, timeoutMs: 60000 }, { command: secondCommand }] });
    process.stdout.write(JSON.stringify({ ok: outcome.ok, problem: outcome.problem }));
  }
  process.exit(0);
}

interface ProcessRow { pid: number; ppid: number; pgid: number; command: string }

function processes(): ProcessRow[] {
  const listed = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,stat=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(listed.status, 0, `this test needs ps, which could not run here: ${listed.error?.message ?? listed.stderr}`);
  return listed.stdout.split("\n").flatMap((line) => {
    const [, pid, ppid, pgid, stat, command] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
    // An exited process nobody has collected yet runs nothing.
    if (stat === undefined || command === undefined || stat.startsWith("Z")) return [];
    return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), command }];
  });
}

// What this case started that is still running, helpers included.
const running = (dir: string): string[] => processes().filter((row) => row.command.includes(dir)).map((row) => row.command.slice(0, 160));

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (condition()) return true;
    await delay(20);
  }
  return condition();
}

// One fixture process that writes a file once it is up and then waits. A
// "stubborn" one ignores SIGTERM and SIGINT, so only SIGKILL stops it early.
const FIXTURE_SOURCE = `import { writeFileSync } from "node:fs";
const [ready, seconds, kind] = process.argv.slice(2);
if (kind === "stubborn") for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => {});
writeFileSync(ready, "up\\n");
setTimeout(() => {}, Number(seconds) * 1000);
`;
const fixtureCommand = (dir: string, ready: string, kind: string, seconds = FIXTURE_SECONDS): string =>
  `'${process.execPath}' '${dir}/fixture.mjs' '${dir}/${ready}' ${seconds} ${kind}`;
const untilReady = (dir: string, ready: string): string => `while [ ! -s '${dir}/${ready}' ]; do sleep 0.05; done`;
// Leaves a stubborn child running, and goes on only once that child is up.
const leaveChild = (dir: string): string => `${fixtureCommand(dir, "child", "stubborn")} >/dev/null 2>&1 & ${untilReady(dir, "child")}`;

function assertChildRanAndIsGone(dir: string): void {
  const left = running(dir);
  assert.ok(existsSync(path.join(dir, "child")), "the fixture child never started, so this case shows nothing");
  assert.deepEqual(left, [], "processes outlived the call");
}

function stub(file: string, body: string): void {
  writeFileSync(`${file}.new`, `#!/bin/sh\n${body}\n`);
  chmodSync(`${file}.new`, 0o755);
  renameSync(`${file}.new`, file);
}

// Answers both adapters' probe commands, then runs `onInvoke`.
const criticBody = (onInvoke: string): string =>
  `case "$1" in --version) echo 1.0.0;; auth) echo '{"loggedIn": true}';; login) echo 'Logged in';; *) ${onInvoke};; esac`;

function criticRequest(dir: string, timeoutMs: number): CriticRequest {
  const schemaPath = path.join(dir, "schema.json");
  writeFileSync(schemaPath, "{}");
  return { scratchDir: dir, packetPath: path.join(dir, "packet.json"), schemaPath, schemaContent: "{}", outputPath: path.join(dir, "out.json"), promptText: "p", timeoutMs };
}

const RUNTIMES: readonly (readonly [string, (pathEnv: string) => ReviewerRuntimePort])[] = [
  ["claude", (pathEnv) => createClaudeRuntime({ pathEnv, effortOverride: "" })],
  ["codex", (pathEnv) => createCodexRuntime({ pathEnv })]
];

type Driver = ChildProcess & { pid: number };

function assertOwnDriver(driver: ChildProcess): asserts driver is Driver {
  assert.ok(driver.pid !== undefined && driver.pid > 1 && driver.exitCode === null && driver.signalCode === null, "the driver must still be running when it is signalled");
}

// Everything is checked against one reading of the process table, and nothing
// is awaited between that and the signal, so the driver cannot have been reaped
// and its number cannot have been reused.
function signalGroup(driver: Driver, dir: string, signal: NodeJS.Signals): void {
  const table = new Map(processes().map((row) => [row.pid, row]));
  const leader = table.get(driver.pid);
  assert.ok(leader?.pgid === driver.pid, "the driver does not lead its own process group");
  assert.ok(leader.ppid === process.pid && leader.command.includes(dir), "the group leader is not the driver this test started");
  const startedByDriver = (row: ProcessRow | undefined): boolean =>
    row !== undefined && row.pid > 1 && (row.pid === driver.pid || startedByDriver(table.get(row.ppid)));
  for (const row of table.values()) {
    if (row.pgid === driver.pid) assert.ok(startedByDriver(row), `process ${row.pid} in the driver's group was not started by the driver`);
  }
  assertOwnDriver(driver);
  process.kill(-driver.pid, signal);
}

async function withDriver(
  mode: "default" | "handled" | "review",
  fixture: Fixture,
  signal: (driver: Driver) => void
): Promise<{ left: string[]; secondRan: boolean; criticRan: boolean; output: string; elapsedMs: number }> {
  const { dir } = fixture;
  const command = `${leaveChild(dir)}; ${fixtureCommand(dir, "foreground", "plain")}; true`;
  const driver = spawn(process.execPath, ["--no-warnings", SELF, "--driver", mode, JSON.stringify(fixture), command, `echo ran > '${dir}/second'`], {
    detached: true,
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}` }
  });
  let output = "";
  driver.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
  const exited = new Promise<void>((resolve) => driver.once("close", () => resolve()));
  assert.ok(await waitFor(() => existsSync(path.join(dir, "foreground")), 30000), "the driver's check did not start");
  assertOwnDriver(driver);
  const signalledAt = Date.now();
  signal(driver);
  await exited;
  const elapsedMs = Date.now() - signalledAt;
  await waitFor(() => running(dir).length === 0, 4000);
  return { left: running(dir), secondRan: existsSync(path.join(dir, "second")), criticRan: existsSync(path.join(dir, "critic")), output, elapsedMs };
}

const cases: [string, (fixture: Fixture) => void | Promise<void>][] = [
  ["ordinary checks still complete: background work they wait for, output, exit status, and the next check", ({ dir, repo, candidate }) => {
    const outcome = runDeclaredChecks({ repo, candidate, checks: [
      { command: "(sleep 1; echo child) & echo parent; wait; echo end >&2" }, { command: "cat file.txt; exit 4" }
    ] });
    assert.equal(outcome.ok, true);
    assert.deepEqual(outcome.checkEvidence.map(({ exitStatus, timedOut, stdout, stderr }) => ({ exitStatus, timedOut, stdout, stderr })), [
      { exitStatus: 0, timedOut: false, stdout: "parent\nchild\n", stderr: "end\n" },
      { exitStatus: 4, timedOut: false, stdout: "candidate\n", stderr: "" }
    ]);
    assert.deepEqual(running(dir), []);
  }],
  ["a check that exits leaving a background child: the child is gone when the call returns", ({ dir, repo, candidate }) => {
    const outcome = runDeclaredChecks({ repo, candidate, checks: [{ command: `${leaveChild(dir)}; echo done; exit 3` }] });
    assertChildRanAndIsGone(dir);
    assert.equal(outcome.checkEvidence[0]?.exitStatus, 3);
    assert.equal(outcome.checkEvidence[0]?.timedOut, false);
    assert.equal(outcome.checkEvidence[0]?.stdout, "done\n");
  }],
  ["a check that times out: its child is gone when the call returns", ({ dir, repo, candidate }) => {
    const outcome = runDeclaredChecks({ repo, candidate, checks: [{ command: `${leaveChild(dir)}; ${fixtureCommand(dir, "foreground", "plain")}`, timeoutMs: 1500 }] });
    assertChildRanAndIsGone(dir);
    assert.equal(outcome.checkEvidence[0]?.exitStatus, 124);
    assert.equal(outcome.checkEvidence[0]?.timedOut, true);
  }],
  ["cancelled: SIGTERM to TORTURE alone stops the running check", async (fixture) => {
    const seen = await withDriver("default", fixture, (driver) => { driver.kill("SIGTERM"); });
    assert.deepEqual(seen.left, []);
  }],
  ["cancelled: SIGKILL to TORTURE's whole process group stops the running check", async (fixture) => {
    const seen = await withDriver("default", fixture, (driver) => { signalGroup(driver, fixture.dir, "SIGKILL"); });
    assert.deepEqual(seen.left, []);
  }],
  ["cancelled: Ctrl-C while TORTURE handles the signal stops the check and runs no further check", async (fixture) => {
    const seen = await withDriver("handled", fixture, (driver) => { signalGroup(driver, fixture.dir, "SIGINT"); });
    assert.deepEqual({ left: seen.left, secondRan: seen.secondRan }, { left: [], secondRan: false });
    assert.deepEqual(JSON.parse(seen.output), { ok: false, problem: "check-cancelled" });
    assert.ok(seen.elapsedMs < 10000, "the call waited for the check instead of stopping it");
  }],
  ["cancelled: Ctrl-C during a check of `torture review` never launches the critic", async (fixture) => {
    stub(path.join(fixture.dir, "claude"), criticBody(`echo ran > '${fixture.dir}/critic'`));
    const seen = await withDriver("review", fixture, (driver) => { signalGroup(driver, fixture.dir, "SIGINT"); });
    assert.deepEqual({ criticRan: seen.criticRan, left: seen.left }, { criticRan: false, left: [] });
    assert.deepEqual(JSON.parse(seen.output), { exitCode: 24, problem: "aborted", invocation: { state: "not-invoked" } });
  }],
  ["a helper that does not lead a group of its own starts nothing and signals nothing", ({ dir }) => {
    const helper = path.join(path.dirname(SELF), "../src/adapters/contained-process-helper.ts");
    // Started without a group of its own, so it stays in this test's group.
    const ran = spawnSync(process.execPath, ["--no-warnings", helper, "leader", String(process.pid), "5000", "/usr/bin/touch", path.join(dir, "started")], { encoding: "utf8" });
    assert.deepEqual([ran.status, ran.signal, ran.stderr], [1, null, ""]);
    assert.equal(existsSync(path.join(dir, "started")), false);
  }],
  ["known limit: a process that moved to a group of its own is not stopped", async ({ dir, repo, candidate }) => {
    writeFileSync(path.join(dir, "detach.mjs"), `import { spawn } from "node:child_process";
spawn(process.execPath, process.argv.slice(2), { detached: true, stdio: "ignore" }).unref();
`);
    const detach = `'${process.execPath}' '${dir}/detach.mjs' '${dir}/fixture.mjs' '${dir}/child' 5 plain; ${untilReady(dir, "child")}`;
    const outcome = runDeclaredChecks({ repo, candidate, checks: [{ command: detach }] });
    const left = running(dir);
    assert.equal(outcome.checkEvidence[0]?.exitStatus, 0);
    assert.equal(left.length, 1, "the detached fixture was expected to outlive the check");
    assert.ok(await waitFor(() => running(dir).length === 0, 10000), "the detached fixture did not end on its own");
  }]
];

for (const [name, create] of RUNTIMES) {
  cases.push([`${name}: a critic that exits leaving a child: the child is gone when the call returns`, ({ dir }) => {
    stub(path.join(dir, name), criticBody(`${leaveChild(dir)}; echo out`));
    const runtime = create(`${dir}:/usr/bin:/bin`);
    assert.equal(runtime.probe().admitted, true);
    const request = criticRequest(dir, 10000);
    const result = runtime.invoke(request, runtime.buildInvocation(request));
    assertChildRanAndIsGone(dir);
    assert.deepEqual([result.status, result.stdout], ["completed", "out\n"]);
  }]);
  cases.push([`${name}: a critic that times out: its child is gone when the call returns`, ({ dir }) => {
    stub(path.join(dir, name), criticBody(`${leaveChild(dir)}; ${fixtureCommand(dir, "foreground", "plain")} >/dev/null 2>&1`));
    const runtime = create(`${dir}:/usr/bin:/bin`);
    assert.equal(runtime.probe().admitted, true);
    const request = criticRequest(dir, 1500);
    const result = runtime.invoke(request, runtime.buildInvocation(request));
    assertChildRanAndIsGone(dir);
    assert.deepEqual([result.failureReason, result.errorCode], ["timed-out", "ETIMEDOUT"]);
  }]);
}

const failures: string[] = [];
for (const [name, run] of cases) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "torture-containment-")));
  const repo = path.join(dir, "repo");
  try {
    writeFileSync(path.join(dir, "fixture.mjs"), FIXTURE_SOURCE);
    mkdirSync(repo);
    git(repo, "init", "-q");
    const base = commit(repo, "base\n");
    await run({ dir, repo, base, candidate: commit(repo, "candidate\n") });
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n    ${error instanceof Error ? error.message.split("\n").slice(0, 14).join("\n    ") : String(error)}`);
  } finally {
    // Fixtures end on their own; a failed case waits for its own to do so.
    if (!await waitFor(() => running(dir).length === 0, (FIXTURE_SECONDS + 10) * 1000)) console.log(`    still running: ${running(dir).join(" | ")}`);
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(`${cases.length - failures.length}/${cases.length} process containment cases passed`);
if (failures.length > 0) process.exit(1);
