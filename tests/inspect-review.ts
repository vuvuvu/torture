// The packaged inspection helper (skills/torture/scripts/inspect-review.mjs)
// end to end: real Git, the real `torture review` CLI, a fake `claude`
// executable that counts critic calls, and one separate process per step,
// as an agent with one-shot shell calls would run it. No live reviewer.
// Pins: one decision per session, forwarded verbatim; zero critic calls on
// every refusal and exactly one for an accepted corrected packet; fail-closed
// on wrong digest, another attempt's challenge, timeout, a lost supervisor,
// an exceeded runtime and duplicate decisions; an identical start never
// returns an older packet and never reaches the critic twice after an
// acceptance unless it names that session; no live process after a
// session ends; private session files without the caller's environment;
// the source repository unchanged.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../skills/torture/scripts/inspect-review.mjs", import.meta.url));
const work = mkdtempSync(path.join(tmpdir(), "torture-inspect-review-"));
const source = path.join(work, "source");
const home = path.join(work, "torture-home");
const fakeBin = path.join(work, "bin");
const callsLog = path.join(fakeBin, "calls.log");
mkdirSync(source);
mkdirSync(home);
mkdirSync(fakeBin);
const SECRET = `canary-${process.pid}-do-not-persist`;

const gitPath = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
assert.ok(gitPath, "git is required");
// Git alone, so no other torture beside it (for example a global install) is on PATH.
const gitBin = path.join(work, "git-bin");
mkdirSync(gitBin);
symlinkSync(gitPath, path.join(gitBin, "git"));
const basePath = [gitBin, "/usr/bin", "/bin"].join(path.delimiter);
const env: NodeJS.ProcessEnv = {
  HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: "C",
  PATH: [fakeBin, basePath].join(path.delimiter),
  TORTURE_HOME: home, TORTURE_TEST_SECRET: SECRET
};

// A Claude stand-in: admitted by doctor, and as a critic it approves the
// packet.json in its working directory and records what it saw.
writeFileSync(path.join(fakeBin, "claude"), `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") { console.log("2.1.317 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
const packet = JSON.parse(fs.readFileSync("packet.json", "utf8"));
fs.appendFileSync(path.join(__dirname, "calls.log"), JSON.stringify({ packetSha256: packet.packetSha256 }) + "\\n");
const judgment = {
  packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: "APPROVED", findings: [],
  evidenceChecked: packet.checkEvidence.map((entry) => ({ label: entry.command, result: entry.exitStatus === 0 ? "PASS" : "FAIL", notes: "exit " + entry.exitStatus })),
  unsupportedOrAmbiguousClaims: [],
  obligationVerdicts: [
    ...packet.acceptanceCriteria.map((_e, index) => ({ obligation: "criterion", index, result: "PASS", evidence: "Fixture." })),
    ...packet.workerClaims.map((_e, index) => ({ obligation: "claim", index, result: "PASS", evidence: "Fixture." }))
  ],
  criticRouting: { returnTo: "Landing", reason: "Fixture route." }
};
process.stdout.write(JSON.stringify({ type: "result", result: JSON.stringify(judgment) }));
`, { mode: 0o755 });

// The helper runs only the torture on PATH; here that is this checkout's CLI.
const cliSource = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const tortureShim = path.join(fakeBin, "torture");
writeFileSync(tortureShim, `#!/bin/sh\nexec "${process.execPath}" "${cliSource}" "$@"\n`, { mode: 0o755 });

const git = (...args: string[]) => {
  const result = spawnSync("git", args, { cwd: source, encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const commit = (message: string) => {
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", message);
  return git("rev-parse", "HEAD");
};
git("init", "-q");
writeFileSync(path.join(source, "a.txt"), "base\n");
const base = commit("base");
writeFileSync(path.join(source, "a.txt"), "candidate\n");
const head = commit("candidate");
const sourceBefore = { head, status: git("status", "--porcelain=v1", "--untracked-files=all"), a: readFileSync(path.join(source, "a.txt"), "utf8") };

const inputFile = path.join(work, "input.json");
const slowInputFile = path.join(work, "slow-input.json");
const writeInput = (checks: Array<{ command: string }>, file = inputFile) => writeFileSync(file, JSON.stringify({
  mission: "Update a.txt to the candidate content.", acceptanceCriteria: ["a.txt contains candidate"],
  intentSource: "harness", workerClaims: ["I changed a.txt to candidate"], checks
}));
writeInput([{ command: "test \"$(cat a.txt)\" = candidate" }]);
writeInput([{ command: "sleep 6" }], slowInputFile);
const reviewArgsFor = (file: string, ...extra: string[]) => ["--source", source, "--base", base, "--reviewer", "claude", "--input", file, ...extra];
const reviewArgs = (...extra: string[]) => reviewArgsFor(inputFile, ...extra);

interface Step { code: number | null; out: any; stderr: string }
function step(...args: string[]): Step {
  return stepWith(env, ...args);
}
function stepWith(stepEnv: NodeJS.ProcessEnv, ...args: string[]): Step {
  const result = spawnSync(process.execPath, [helper, ...args], { cwd: work, env: stepEnv, encoding: "utf8", timeout: 180_000 });
  let out: any;
  try { out = JSON.parse(result.stdout); } catch { out = { unparsed: result.stdout }; }
  return { code: result.status, out, stderr: result.stderr };
}
function stepAsync(...args: string[]): Promise<Step> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [helper, ...args], { cwd: work, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => {
      let out: any;
      try { out = JSON.parse(stdout); } catch { out = { unparsed: stdout }; }
      resolve({ code, out, stderr });
    });
  });
}
const show = (s: Step) => JSON.stringify(s.out).slice(0, 2000) + s.stderr.slice(0, 500);

const criticCalls = (): any[] => existsSync(callsLog) ? readFileSync(callsLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
const alive = (pid: unknown): boolean => {
  if (typeof pid !== "number") return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};
async function gone(pid: unknown, ms = 20_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  return !alive(pid);
}
const stateOf = (session: string): any => JSON.parse(readFileSync(path.join(home, "inspections", session, "state.json"), "utf8"));
/** After a session ends neither the supervisor nor the review child may remain. */
async function noOrphans(session: string): Promise<void> {
  const state = stateOf(session);
  assert.ok(await gone(state.supervisorPid), `supervisor ${state.supervisorPid} still running`);
  assert.ok(await gone(state.childPid), `review child ${state.childPid} still running`);
}
const sessions: string[] = [];

/** Prepare-only scope call through the helper (it adds --inspect-packet, which the token binds). */
function scopeToken(file = inputFile, ...extra: string[]): string {
  const scoped = step("start", "--", ...reviewArgsFor(file, ...extra));
  assert.equal(scoped.code, 23, show(scoped));
  assert.equal(scoped.out.state, "finished");
  assert.equal(scoped.out.review.problem, "scope-acceptance-required");
  assert.equal(scoped.out.review.invocation.state, "not-invoked");
  sessions.push(scoped.out.session);
  return scoped.out.review.scope.token as string;
}
/** An accepting call that reaches the pause. */
function awaiting(token: string, ...extra: string[]): Step {
  const started = step("start", ...extra, "--", ...reviewArgs("--accept-scope", token));
  assert.equal(started.code, 75, show(started));
  assert.equal(started.out.state, "awaiting-decision");
  assert.match(started.out.inspection.challenge, /^[0-9a-f-]{36}$/);
  assert.match(started.out.inspection.packetSha256, /^[0-9a-f]{64}$/);
  assert.equal(started.out.cli.path, tortureShim, "the helper runs the torture on PATH and says so");
  sessions.push(started.out.session);
  return started;
}
const sessionDirs = (): string[] => existsSync(path.join(home, "inspections"))
  ? readdirSync(path.join(home, "inspections")).filter((name) => !name.startsWith("active-")) : [];
const runCount = (): number => existsSync(path.join(home, "runs")) ? readdirSync(path.join(home, "runs")).length : 0;

let completed = 0;
async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  await body(); completed += 1; console.log(`ok ${completed} - ${name}`);
}

try {
  await test("usage errors change nothing (exit 64), unknown session is refused (exit 69)", () => {
    for (const args of [
      [], ["start"], ["start", "--", "--json"], ["start", "--", "--inspect-packet"], ["start", "--", "--interactive"],
      ["start", "--wait-ms", "x", "--", ...reviewArgs()], ["start", "--supersede", "x", "--", ...reviewArgs()],
      ["status"], ["status", "--session", "../x"],
      ["accept", "--session", "00000000-0000-0000-0000-000000000000", "--challenge", "a b", "--packet-sha256", "c"],
      ["accept", "--session", "00000000-0000-0000-0000-000000000000"], ["frobnicate"],
      // A runtime bound at or under the pause would stop the review while it waits for the decision.
      ["start", "--max-runtime-ms", "600000", "--", ...reviewArgs()],
      ["start", "--max-runtime-ms", "5000", "--", ...reviewArgs("--inspect-packet-timeout-ms", "5000")]
    ]) assert.equal(step(...args).code, 64, args.join(" "));
    const noCli = stepWith({ ...env, PATH: basePath }, "start", "--", ...reviewArgs());
    assert.equal(noCli.code, 69, show(noCli));
    assert.equal(noCli.out.problem, "torture-not-on-path");
    const unknown = step("status", "--session", "00000000-0000-0000-0000-000000000000");
    assert.equal(unknown.code, 69);
    assert.equal(unknown.out.problem, "unknown-session");
    assert.equal(step("--help").code, 0);
    assert.equal(existsSync(path.join(home, "inspections")), false, "usage errors create no session");
  });

  let token = "";
  await test("scope call: finished, exit 23, token, no critic, nothing left running", async () => {
    token = scopeToken();
    assert.match(token, /^[0-9a-f]{64}$/);
    await noOrphans(sessions.at(-1)!);
    assert.equal(criticCalls().length, 0);
  });

  await test("cut-off start: recover by id; a repeat returns no old packet; a changed draft is declined and rescoped", async () => {
    const dirsBefore = sessionDirs().length;
    const runsBefore = runCount();
    // A host that kills the shell call before start returns.
    const announced = await new Promise<any>((resolve, reject) => {
      const cut = spawn(process.execPath, [helper, "start", "--", ...reviewArgs("--accept-scope", token)], { cwd: work, env });
      let stderr = "";
      cut.stderr.on("data", (chunk) => {
        stderr += chunk;
        const line = stderr.split("\n").find((entry) => entry.includes("torture.inspect-review.session"));
        if (line !== undefined) { cut.kill("SIGKILL"); resolve(JSON.parse(line)); }
      });
      cut.on("close", () => reject(new Error(`start ended without announcing a session: ${stderr}`)));
    });
    const session = announced.session as string;
    sessions.push(session);
    // Deliberate recovery by id.
    const recovered = step("status", "--session", session, "--wait-ms", "60000");
    assert.equal(recovered.code, 75, show(recovered));
    assert.equal(recovered.out.state, "awaiting-decision");
    // The draft changes after that start captured it.
    const original = readFileSync(inputFile);
    writeInput([{ command: "test \"$(cat a.txt)\" = candidate" }, { command: "true" }]);
    const again = step("start", "--", ...reviewArgs("--accept-scope", token));
    assert.equal(again.code, 69, show(again));
    assert.equal(again.out.problem, "session-in-progress");
    assert.equal(again.out.session, null, "a refused start names no session of its own");
    assert.equal(again.out.previousSession.session, session);
    assert.equal(again.out.previousSession.state, "awaiting-decision");
    assert.equal(again.out.inspection, undefined, "a refused start shows no packet");
    assert.ok(!again.stderr.includes("torture.inspect-review.session"), "a refused start announces nothing");
    assert.equal(sessionDirs().length, dirsBefore + 1, "the repeat created no session");
    assert.equal(runCount(), runsBefore + 1, "the repeat ran no checks");
    const declined = step("decline", "--session", session, "--wait-ms", "60000");
    assert.equal(declined.code, 23, show(declined));
    assert.equal(declined.out.review.packetInspection.state, "declined");
    assert.equal(declined.out.decision.reviewOutcome, "declined");
    // After the decline the same start runs again, and the kernel refuses the changed draft.
    const fresh = step("start", "--", ...reviewArgs("--accept-scope", token));
    sessions.push(fresh.out.session);
    assert.notEqual(fresh.out.session, session);
    assert.equal(fresh.code, 23, show(fresh));
    assert.equal(fresh.out.review.problem, "scope-token-mismatch");
    assert.equal(fresh.out.review.invocation.state, "not-invoked");
    writeFileSync(inputFile, original);
    await noOrphans(session);
    await noOrphans(fresh.out.session);
    assert.equal(criticCalls().length, 0);
  });

  let declinedChallenge = "";
  await test("decline: the actual packet is readable first; review stops declined; no critic; duplicate refused", async () => {
    const humanPause = ["--inspect-packet-timeout-ms", "14400000"];
    const humanToken = scopeToken(inputFile, ...humanPause);
    const started = step("start", "--", ...reviewArgs(...humanPause, "--accept-scope", humanToken));
    assert.equal(started.code, 75, show(started));
    assert.equal(started.out.state, "awaiting-decision");
    assert.equal(started.out.inspection.timeoutMs, 14_400_000);
    sessions.push(started.out.session);
    const session = started.out.session;
    declinedChallenge = started.out.inspection.challenge;
    const packet = JSON.parse(readFileSync(started.out.inspection.packetPath, "utf8"));
    assert.equal(packet.packetSha256, started.out.inspection.packetSha256);
    const pending = step("status", "--session", session);
    assert.equal(pending.code, 75);
    assert.equal(pending.out.state, "awaiting-decision");
    const declined = step("decline", "--session", session);
    assert.equal(declined.out.recorded, "decline", show(declined));
    assert.equal(declined.out.delivered, true);
    const finished = step("status", "--session", session, "--wait-ms", "60000");
    assert.equal(finished.code, 23, show(finished));
    assert.equal(finished.out.state, "finished");
    assert.equal(finished.out.review.problem, "packet-inspection-declined");
    assert.equal(finished.out.review.invocation.state, "not-invoked");
    assert.equal(finished.out.review.packetInspection.state, "declined");
    const again = step("accept", "--session", session, "--challenge", declinedChallenge, "--packet-sha256", packet.packetSha256);
    assert.equal(again.code, 69);
    assert.equal(again.out.problem, "decision-already-recorded");
    assert.equal(again.out.delivered, false);
    assert.equal(criticCalls().length, 0);
    await noOrphans(session);
  });

  await test("wrong digest or another attempt's challenge: refused, nothing recorded, the decision stays open", async () => {
    const started = awaiting(token);
    const session = started.out.session;
    assert.notEqual(started.out.inspection.challenge, declinedChallenge);
    const typo = step("accept", "--session", session, "--packet-sha256", started.out.inspection.packetSha256.slice(0, 63));
    assert.equal(typo.code, 69, show(typo));
    assert.equal(typo.out.problem, "packet-sha256-mismatch");
    assert.equal(typo.out.recorded, false);
    assert.equal(typo.out.delivered, false);
    const stale = step("accept", "--session", session, "--challenge", declinedChallenge, "--packet-sha256", started.out.inspection.packetSha256);
    assert.equal(stale.code, 69, show(stale));
    assert.equal(stale.out.problem, "challenge-mismatch");
    assert.equal(existsSync(path.join(home, "inspections", session, "decision.json")), false, "a refused accept records nothing");
    const still = step("status", "--session", session);
    assert.equal(still.code, 75);
    assert.equal(still.out.state, "awaiting-decision");
    const declined = step("decline", "--session", session, "--wait-ms", "60000");
    assert.equal(declined.code, 23, show(declined));
    assert.equal(declined.out.review.packetInspection.state, "declined");
    assert.equal(criticCalls().length, 0);
    await noOrphans(session);
  });

  await test("timeout: the kernel stops the pause; a late accept is refused and delivers nothing", async () => {
    const started = step("start", "--", ...reviewArgs("--accept-scope", token, "--inspect-packet-timeout-ms", "1500"));
    const session = started.out.session;
    sessions.push(session);
    // The token binds the gate, not its timeout: the same token still applies.
    assert.ok(started.code === 75 || started.code === 23, show(started));
    // Inside the safety margin before the deadline the helper sends nothing.
    const early = step("accept", "--session", session, "--packet-sha256", started.out.inspection?.packetSha256 ?? "0".repeat(64));
    assert.equal(early.code, 69, show(early));
    assert.ok(["inspection-deadline-passed", "not-awaiting-decision"].includes(early.out.problem), show(early));
    assert.equal(early.out.delivered, false);
    const finished = step("status", "--session", session, "--wait-ms", "60000");
    assert.equal(finished.code, 23, show(finished));
    assert.equal(finished.out.review.problem, "packet-inspection-timeout");
    const late = step("accept", "--session", session, "--packet-sha256", finished.out.inspection.packetSha256);
    assert.equal(late.code, 69);
    assert.equal(late.out.problem, "not-awaiting-decision");
    assert.equal(late.out.delivered, false);
    assert.equal(criticCalls().length, 0);
    await noOrphans(session);
  });

  await test("lost supervisor: refused with invocation unknown; the review child exits on its own", async () => {
    const started = awaiting(token);
    const session = started.out.session;
    const state = stateOf(session);
    // A paused supervisor with a stale heartbeat is not lost.
    process.kill(state.supervisorPid, "SIGSTOP");
    const statePath = path.join(home, "inspections", session, "state.json");
    writeFileSync(statePath, JSON.stringify({ ...stateOf(session), heartbeatAt: Date.now() - 60_000 }), { mode: 0o600 });
    const paused = step("status", "--session", session);
    assert.equal(paused.code, 75, show(paused));
    assert.equal(paused.out.state, "awaiting-decision");
    assert.equal(paused.out.heartbeatStale, true);
    process.kill(state.supervisorPid, "SIGCONT");
    process.kill(state.supervisorPid, "SIGKILL");
    assert.ok(await gone(state.supervisorPid));
    const lost = step("status", "--session", session);
    assert.equal(lost.code, 69, show(lost));
    assert.equal(lost.out.state, "supervisor-lost");
    assert.equal(lost.out.invocation.state, "unknown");
    const accept = step("accept", "--session", session, "--packet-sha256", started.out.inspection.packetSha256);
    assert.equal(accept.code, 69);
    assert.equal(accept.out.delivered, false);
    assert.ok(await gone(state.childPid), "the review child must not outlive its supervisor at the pause");
    assert.equal(criticCalls().length, 0);
  });

  await test("runtime bound: the supervisor stops the review, exit 69, no critic, nothing left running", async () => {
    const slowToken = scopeToken(slowInputFile);
    // Stopped mid-check: TORTURE finishes the running check, then cleans up.
    const started = step("start", "--max-runtime-ms", "2000", "--wait-ms", "0", "--", ...reviewArgsFor(slowInputFile, "--accept-scope", slowToken, "--inspect-packet-timeout-ms", "1500"));
    assert.equal(started.code, 75, show(started));
    const session = started.out.session;
    sessions.push(session);
    const stopped = step("status", "--session", session, "--wait-ms", "60000");
    assert.equal(stopped.code, 69, show(stopped));
    assert.equal(stopped.out.state, "finished");
    assert.equal(stopped.out.problem, "helper-runtime-exceeded");
    assert.equal(stopped.out.review.invocation.state, "not-invoked");
    // The review stopped at a safe point: its own result, with guarded cleanup done.
    assert.equal(typeof stopped.out.review.status, "string", show(stopped));
    assert.equal(stopped.out.review.cleanup.cleanup, "removed", show(stopped));
    assert.equal(criticCalls().length, 0);
    await noOrphans(session);
  });

  await test("a pause that arrives after the stop signal offers no decision and gets no answer", async () => {
    // A stand-in torture that emits its pause only once SIGTERM arrives, the
    // order a busy review can produce, then reports what its stdin received.
    const raceBin = path.join(work, "race-bin");
    mkdirSync(raceBin);
    writeFileSync(path.join(raceBin, "torture"), `#!${process.execPath}
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => finish("ended"));
const finish = (how) => { console.log(JSON.stringify({ status: "STOPPED", stdin: how, input, invocation: { state: "not-invoked" } })); process.exit(1); };
process.on("SIGTERM", () => {
  console.error(JSON.stringify({ event: "torture.packet-inspection", packetPath: "/nonexistent/packet.json", packetSha256: "0".repeat(64), challenge: "late", timeoutMs: 1500 }));
  setTimeout(() => finish("open"), 5000);
});
`, { mode: 0o755 });
    const raceEnv = { ...env, PATH: [raceBin, env.PATH].join(path.delimiter) };
    const started = stepWith(raceEnv, "start", "--max-runtime-ms", "2000", "--wait-ms", "0", "--", ...reviewArgs("--accept-scope", "race", "--inspect-packet-timeout-ms", "1500"));
    assert.equal(started.code, 75, show(started));
    const session = started.out.session;
    sessions.push(session);
    const stopped = stepWith(raceEnv, "status", "--session", session, "--wait-ms", "60000");
    assert.equal(stopped.code, 69, show(stopped));
    assert.equal(stopped.out.state, "finished");
    assert.equal(stopped.out.problem, "helper-runtime-exceeded");
    assert.equal(stopped.out.review.stdin, "ended", show(stopped));
    assert.equal(stopped.out.review.input, "", show(stopped));
    assert.equal(stateOf(session).decision, null);
    await noOrphans(session);
  });

  await test("corrected input: new scope, the corrected packet, concurrent accepts deliver once, one critic call", async () => {
    writeInput([{ command: "test \"$(cat a.txt)\" = candidate" }, { command: "test -f a.txt" }]);
    const stale = step("start", "--", ...reviewArgs("--accept-scope", token));
    sessions.push(stale.out.session);
    assert.equal(stale.code, 23, show(stale));
    assert.equal(stale.out.review.problem, "scope-token-mismatch");
    const corrected = scopeToken();
    assert.notEqual(corrected, token);
    const started = awaiting(corrected);
    const session = started.out.session;
    const packet = JSON.parse(readFileSync(started.out.inspection.packetPath, "utf8"));
    assert.deepEqual(packet.checkEvidence.map((entry: any) => entry.command), ["test \"$(cat a.txt)\" = candidate", "test -f a.txt"]);
    const { challenge, packetSha256 } = started.out.inspection;
    const both = await Promise.all([
      stepAsync("accept", "--session", session, "--packet-sha256", packetSha256),
      stepAsync("accept", "--session", session, "--challenge", challenge, "--packet-sha256", packetSha256)
    ]);
    const winners = both.filter((s) => s.out.recorded === "accept");
    const losers = both.filter((s) => s.out.problem === "decision-already-recorded");
    assert.equal(winners.length, 1, both.map(show).join("\n"));
    assert.equal(losers.length, 1, both.map(show).join("\n"));
    assert.equal(losers[0]!.code, 69);
    const finished = step("status", "--session", session, "--wait-ms", "120000");
    assert.equal(finished.code, 0, show(finished));
    assert.equal(finished.out.review.status, "review-completed");
    assert.equal(finished.out.review.route, "APPROVED");
    assert.equal(finished.out.review.invocation.state, "invoked");
    assert.equal(finished.out.review.packetInspection.state, "accepted");
    assert.equal(finished.out.decision.delivered, true);
    assert.equal(finished.out.decision.reviewOutcome, "accepted");
    assert.deepEqual(criticCalls(), [{ packetSha256 }], "exactly one critic call, on the inspected packet");
    const after = step("accept", "--session", session, "--packet-sha256", packetSha256);
    assert.equal(after.code, 69);
    assert.equal(after.out.delivered, false);
    assert.equal(criticCalls().length, 1);
    await noOrphans(session);
    assert.ok(existsSync(finished.out.review.resultPath));

    // The start's output was lost: repeating it starts nothing and names the accepted session.
    const dirsBefore = sessionDirs().length;
    const runsBefore = runCount();
    const repeat = step("start", "--", ...reviewArgs("--accept-scope", corrected));
    assert.equal(repeat.code, 69, show(repeat));
    assert.equal(repeat.out.problem, "accepted-session-exists");
    assert.equal(repeat.out.previousSession.session, session);
    assert.equal(repeat.out.previousSession.decision.delivered, true);
    assert.equal(sessionDirs().length, dirsBefore);
    assert.equal(runCount(), runsBefore);
    const recovered = step("status", "--session", session);
    assert.equal(recovered.code, 0, show(recovered));
    assert.equal(recovered.out.review.route, "APPROVED");
    // Only the named session can be superseded; a wrong id still names the right one.
    for (const wrong of [sessions[0]!, "00000000-0000-0000-0000-000000000000"]) {
      const mismatch = step("start", "--supersede", wrong, "--", ...reviewArgs("--accept-scope", corrected));
      assert.equal(mismatch.code, 69, show(mismatch));
      assert.equal(mismatch.out.problem, "accepted-session-exists");
      assert.equal(mismatch.out.previousSession.session, session);
    }
    assert.equal(sessionDirs().length, dirsBefore);
    // A deliberate new cycle is not blocked; here it is declined.
    const next = step("start", "--supersede", session, "--", ...reviewArgs("--accept-scope", corrected));
    assert.equal(next.code, 75, show(next));
    assert.equal(next.out.state, "awaiting-decision");
    assert.equal(next.out.supersedes, session);
    assert.notEqual(next.out.session, session);
    sessions.push(next.out.session);
    const nextDeclined = step("decline", "--session", next.out.session, "--wait-ms", "60000");
    assert.equal(nextDeclined.code, 23, show(nextDeclined));
    assert.equal(criticCalls().length, 1, "no second critic call");
    await noOrphans(next.out.session);
    // A superseded id is stale: reusing it starts nothing.
    const superseded = step("start", "--supersede", session, "--", ...reviewArgs("--accept-scope", corrected));
    assert.equal(superseded.code, 69, show(superseded));
    assert.equal(superseded.out.problem, "supersede-mismatch");
    assert.equal(sessionDirs().length, dirsBefore + 1);
  });

  await test("sessions are private, keep no environment, and leave nothing running; source unchanged", async () => {
    const root = path.join(home, "inspections");
    const locks = readdirSync(root).filter((name) => name.startsWith("active-"));
    for (const lock of locks) {
      const holder = stateOf(readFileSync(path.join(root, lock), "utf8").trim());
      const accepted = holder.decision?.kind === "accept" && holder.decision.delivered === true;
      assert.ok(accepted || holder.state === "awaiting-decision", `only an accepted session or a lost supervisor keeps its start lock (${lock})`);
    }
    assert.ok(locks.length <= 1, `sessions without an acceptance release their start locks: ${locks.join(", ")}`);
    for (const session of sessionDirs()) {
      const dir = path.join(root, session);
      assert.equal(statSync(dir).mode & 0o777, 0o700, dir);
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        assert.equal(statSync(file).mode & 0o077, 0, `${file} is private`);
        assert.equal(readFileSync(file, "utf8").includes(SECRET), false, `${file} must not contain the caller's environment`);
      }
      const state = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8"));
      assert.ok(await gone(state.supervisorPid, 5000), `${session} supervisor`);
      assert.ok(await gone(state.childPid, 5000), `${session} child`);
    }
    assert.equal(git("rev-parse", "HEAD"), sourceBefore.head);
    assert.equal(git("status", "--porcelain=v1", "--untracked-files=all"), sourceBefore.status);
    assert.equal(readFileSync(path.join(source, "a.txt"), "utf8"), sourceBefore.a);
  });

  console.log(`# inspect-review helper: ${completed} passed`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
