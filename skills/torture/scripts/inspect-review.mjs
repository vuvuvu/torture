#!/usr/bin/env node
// Packet inspection for agents whose shell calls cannot keep a process's
// stdin open between calls. `start` launches a short-lived supervisor that
// runs `torture review <your args> --inspect-packet --json` and owns that
// child's stdin and stderr. `status`, `accept` and `decline` are separate,
// one-shot calls. The helper adds no review semantics: it forwards exactly
// the challenge and packetSha256 you pass (or "reject") on the child's
// stdin, and the review kernel decides acceptance, mismatch and timeout.
//
// Each session lives in a private directory under $TORTURE_HOME/inspections
// (else ~/.torture/inspections). The supervisor exits when the review
// exits; nothing resumes a session. Inside the TORTURE package it runs that
// package's own CLI; a skill directory copied out of the package uses the
// `torture` executable on PATH.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = 'torture-inspect-review';
const HELPER_VERSION = 1;
const INSPECTION_EVENT = 'torture.packet-inspection';
const SCRIPT = fileURLToPath(import.meta.url);

const EXIT_PENDING = 75;   // the session is still running; read `state`
const EXIT_REFUSED = 69;   // nothing was decided or delivered; read `problem`
const EXIT_USAGE = 64;

const POLL_MS = 100;
const HEARTBEAT_MS = 1_000;
const STALE_MS = 15_000;
const SUPERVISOR_START_MS = 15_000;
const DELIVERY_ACK_MS = 15_000;
const KILL_GRACE_MS = 10_000;
const MAX_WAIT_MS = 600_000;
const DEFAULT_START_WAIT_MS = 60_000;
const DEFAULT_MAX_RUNTIME_MS = 2 * 60 * 60 * 1000;
const MAX_RUNTIME_LIMIT_MS = 24 * 60 * 60 * 1000;
const STDOUT_LIMIT = 64 * 1024 * 1024;
const STDERR_LOG_LIMIT = 1024 * 1024;

const TERMINAL = new Set(['finished']);
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HELPER_FLAGS = new Set(['--inspect-packet', '--json', '--interactive', '--help']);

const USAGE = `usage:
  inspect-review.mjs start [--wait-ms <n>] [--max-runtime-ms <n>] -- <torture review arguments>
  inspect-review.mjs status --session <id> [--wait-ms <n>]
  inspect-review.mjs accept --session <id> --challenge <challenge> --packet-sha256 <sha256> [--wait-ms <n>]
  inspect-review.mjs decline --session <id> [--wait-ms <n>]

Runs \`torture review <arguments> --inspect-packet --json\` under a short-lived
supervisor, so each step is a separate one-shot command. Pass the review
arguments exactly as for torture review, including --input <file> and, on
the accepting call, --accept-scope <token>; the helper adds --inspect-packet
and --json and refuses --interactive.

  start     launch the review and wait up to --wait-ms (default ${DEFAULT_START_WAIT_MS},
            at most ${MAX_WAIT_MS}) for the packet, a finished review or a stop
  status    report the session; --wait-ms waits for the next decision point
            or the finished review (default 0)
  accept    forward "<challenge> <packetSha256>" once; the kernel compares it
            with this attempt's challenge and digest and refuses a mismatch
  decline   forward "reject" once; the critic is not invoked

Every command prints one JSON document. Exit codes: a finished session exits
with the review's own exit code (0 APPROVED, 20 LOOP, 21 BLOCKED, 22 ESCALATE,
23 needs-input, 24 operational failure, 64 usage, 1 internal); ${EXIT_PENDING} means the
session is still running (read state); ${EXIT_REFUSED} means the helper refused or lost
the session and delivered nothing (read problem); ${EXIT_USAGE} is a helper usage error.

A session takes one decision. It never retries, resumes, reruns checks or
changes the packet; after a stop, correct your input and start again from
the scope call.`;

// ------------------------------------------------------------------ helpers

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function usage(message) {
  print({ helper: HELPER, state: null, problem: 'usage', detail: message, usage: USAGE });
  return EXIT_USAGE;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sessionsRoot() {
  const configured = process.env.TORTURE_HOME;
  if (configured !== undefined && configured.length > 0) {
    if (!path.isAbsolute(configured)) throw new Error(`TORTURE_HOME must be an absolute path, got ${JSON.stringify(configured.slice(0, 200))}`);
    return path.join(configured, 'inspections');
  }
  return path.join(homedir(), '.torture', 'inspections');
}

function sessionDir(id) {
  return path.join(sessionsRoot(), id);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Private, atomic replace: readers see the old or the new document, never a part. */
function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function parseWait(value, flag, max = MAX_WAIT_MS) {
  if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(Number(value)) || Number(value) > max) {
    throw new UsageError(`${flag} needs an integer from 0 to ${max}`);
  }
  return Number(value);
}

class UsageError extends Error {}

/** Flags of the form --name <value>; every flag at most once; no positionals. */
function parseOptions(argv, allowed) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!allowed.includes(flag)) throw new UsageError(`unknown or misplaced argument ${JSON.stringify(flag)}`);
    if (flag in options) throw new UsageError(`${flag} was given more than once`);
    const value = argv[index + 1];
    if (value === undefined || value.length === 0) throw new UsageError(`${flag} needs a value`);
    options[flag] = value;
    index += 1;
  }
  return options;
}

function sessionOption(options) {
  const id = options['--session'];
  if (id === undefined) throw new UsageError('--session <id> is required');
  if (!SESSION_ID.test(id)) throw new UsageError('--session must be the session id that start printed');
  return id;
}

function packagedCli() {
  const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
  try {
    if (JSON.parse(readFileSync(`${packageRoot}package.json`, 'utf8')).name !== 'torture') return null;
  } catch {
    return null;
  }
  for (const relative of ['src/cli.ts', 'dist/cli.js']) {
    if (existsSync(`${packageRoot}${relative}`)) return `${packageRoot}${relative}`;
  }
  return null;
}

// ------------------------------------------------------------------ report

function stripStages(result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return result;
  const { stages: _stages, ...rest } = result;
  return rest;
}

/** The session as seen now, with liveness judged from the supervisor's heartbeat. */
function observe(id) {
  const dir = sessionDir(id);
  if (!existsSync(dir)) return { missing: true };
  const state = readJson(path.join(dir, 'state.json'));
  if (state === undefined) return { dir, state: undefined };
  if (!TERMINAL.has(state.state)) {
    const stale = typeof state.heartbeatAt !== 'number' || Date.now() - state.heartbeatAt > STALE_MS;
    if (stale || !alive(state.supervisorPid)) return { dir, state, lost: true };
  }
  return { dir, state };
}

function report(id, seen, extra = {}) {
  if (seen.missing) {
    return { exitCode: EXIT_REFUSED, output: { helper: HELPER, session: id, state: null, problem: 'unknown-session', detail: 'No session with this id exists under this TORTURE_HOME.', ...extra } };
  }
  const state = seen.state;
  if (state === undefined) {
    return {
      exitCode: EXIT_REFUSED,
      output: { helper: HELPER, session: id, sessionDir: seen.dir, state: 'supervisor-lost', problem: 'supervisor-not-started',
        detail: 'The supervisor never recorded its state. Nothing was delivered; whether the review started is unknown.',
        invocation: { state: 'unknown' }, nextAction: 'Do not retry automatically. Inspect the session directory and any run under the artifact root before starting a new review.', ...extra }
    };
  }
  const base = {
    helper: HELPER, helperVersion: HELPER_VERSION, session: id, sessionDir: seen.dir,
    state: seen.lost ? 'supervisor-lost' : state.state,
    inspection: state.inspection ?? null,
    decision: state.decision ?? null
  };
  if (seen.lost) {
    return {
      exitCode: EXIT_REFUSED,
      output: { ...base, problem: 'supervisor-lost', lastState: state.state,
        detail: 'The supervisor stopped before the review finished. No further decision can be delivered.',
        invocation: { state: 'unknown' },
        nextAction: 'Do not retry automatically. If an acceptance was delivered the critic may have run: treat the invocation as unknown. Inspect the retained run under the artifact root, and recover a left-behind subject only with torture cleanup-subject.', ...extra }
    };
  }
  if (state.state === 'finished') {
    const review = state.review ?? null;
    const exitCode = review !== null && Number.isSafeInteger(review.exitCode) && state.problem === undefined ? review.exitCode : EXIT_REFUSED;
    return {
      exitCode,
      output: { ...base, ...(state.problem === undefined ? {} : { problem: state.problem, detail: state.detail }),
        review, nextAction: 'The session is closed. Report from review (the torture review result; the full document is at review.resultPath). Nothing resumes this session; after a not-invoked stop, correct your input and start again from the scope call.', ...extra }
    };
  }
  const next = {
    starting: `Starting. Run status --session ${id} --wait-ms 60000.`,
    preparing: `Preparation and declared checks are running. Run status --session ${id} --wait-ms 60000.`,
    'awaiting-decision': `Read the packet at inspection.packetPath before deciding. If it is acceptable, run accept --session ${id} --challenge <inspection.challenge> --packet-sha256 <inspection.packetSha256>; otherwise run decline --session ${id}. Decide before inspection.deadline; one decision only.`,
    'decision-delivered': `The decision reached the review. Run status --session ${id} --wait-ms 60000 until the state is finished. Do not decide again.`,
    stopping: `The supervisor is stopping the review. Run status --session ${id} --wait-ms 60000.`
  }[state.state] ?? `Run status --session ${id}.`;
  return { exitCode: EXIT_PENDING, output: { ...base, nextAction: next, ...extra } };
}

/** Wait until the state leaves `from` (or reaches a decision point), the session is lost or the bound passes. */
async function waitFor(id, waitMs, settled) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const seen = observe(id);
    if (seen.missing || seen.lost || (seen.state !== undefined && settled(seen.state))) return seen;
    if (Date.now() >= deadline) return seen;
    await sleep(POLL_MS);
  }
}

const atDecisionPoint = (state) => state.state === 'awaiting-decision' || TERMINAL.has(state.state);

// ------------------------------------------------------------------ commands

async function start(argv) {
  const separator = argv.indexOf('--');
  if (separator === -1) throw new UsageError('start needs -- followed by the torture review arguments');
  const options = parseOptions(argv.slice(0, separator), ['--wait-ms', '--max-runtime-ms']);
  const reviewArgs = argv.slice(separator + 1);
  if (reviewArgs.length === 0) throw new UsageError('start needs the torture review arguments after --');
  for (const arg of reviewArgs) {
    if (HELPER_FLAGS.has(arg)) throw new UsageError(`${arg} is not accepted after --: the helper adds --inspect-packet and --json itself and never uses --interactive`);
  }
  const waitMs = options['--wait-ms'] === undefined ? DEFAULT_START_WAIT_MS : parseWait(options['--wait-ms'], '--wait-ms');
  const maxRuntimeMs = options['--max-runtime-ms'] === undefined ? DEFAULT_MAX_RUNTIME_MS : parseWait(options['--max-runtime-ms'], '--max-runtime-ms', MAX_RUNTIME_LIMIT_MS);
  if (maxRuntimeMs === 0) throw new UsageError('--max-runtime-ms must be positive');

  const root = sessionsRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const dir = path.join(root, id);
  mkdirSync(dir, { mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error(`session directory ${dir} is not a directory`);
  const cli = packagedCli();
  writeJsonAtomic(path.join(dir, 'request.json'), {
    helper: HELPER, helperVersion: HELPER_VERSION, session: id, createdAt: new Date().toISOString(),
    cwd: process.cwd(),
    command: cli === null ? 'torture' : process.execPath,
    args: [...(cli === null ? [] : [cli]), 'review', ...reviewArgs, '--inspect-packet', '--json'],
    maxRuntimeMs
  });
  const supervisor = spawn(process.execPath, [SCRIPT, '__supervise', dir], { detached: true, stdio: 'ignore', cwd: dir });
  supervisor.unref();

  // The supervisor's first state write may lag the spawn slightly.
  const firstDeadline = Date.now() + SUPERVISOR_START_MS;
  while (readJson(path.join(dir, 'state.json')) === undefined && Date.now() < firstDeadline) await sleep(POLL_MS);
  const seen = await waitFor(id, waitMs, atDecisionPoint);
  return report(id, seen);
}

async function status(argv) {
  const options = parseOptions(argv, ['--session', '--wait-ms']);
  const id = sessionOption(options);
  const waitMs = options['--wait-ms'] === undefined ? 0 : parseWait(options['--wait-ms'], '--wait-ms');
  const first = observe(id);
  if (first.missing || first.lost || first.state === undefined) return report(id, first);
  const from = first.state.state;
  // Wait for a change: the next decision point, or the end.
  const seen = await waitFor(id, waitMs, (state) => TERMINAL.has(state.state) || (state.state !== from && atDecisionPoint(state)));
  return report(id, seen);
}

async function decide(argv, kind) {
  const allowed = kind === 'accept' ? ['--session', '--challenge', '--packet-sha256', '--wait-ms'] : ['--session', '--wait-ms'];
  const options = parseOptions(argv, allowed);
  const id = sessionOption(options);
  const waitMs = options['--wait-ms'] === undefined ? 0 : parseWait(options['--wait-ms'], '--wait-ms');
  let line = 'reject';
  if (kind === 'accept') {
    const challenge = options['--challenge'];
    const digest = options['--packet-sha256'];
    if (challenge === undefined || digest === undefined) throw new UsageError('accept needs --challenge and --packet-sha256 copied from inspection');
    // The answer is one line of two fields; whitespace cannot be forwarded faithfully.
    if (/\s/.test(challenge) || /\s/.test(digest)) throw new UsageError('--challenge and --packet-sha256 cannot contain whitespace');
    line = `${challenge} ${digest}`;
  }
  const seen = observe(id);
  if (seen.missing || seen.lost || seen.state === undefined) return report(id, seen, { refused: kind, delivered: false });
  if (seen.state.decision != null || existsSync(path.join(seen.dir, 'decision.json'))) {
    const out = report(id, seen, { refused: kind, delivered: false });
    return { exitCode: EXIT_REFUSED, output: { ...out.output, problem: 'decision-already-recorded', detail: 'This session already took its one decision; nothing was forwarded.' } };
  }
  if (seen.state.state !== 'awaiting-decision') {
    const out = report(id, seen, { refused: kind, delivered: false });
    return { exitCode: EXIT_REFUSED, output: { ...out.output, problem: 'not-awaiting-decision', detail: `The session is ${seen.state.state}, not awaiting a decision; nothing was forwarded.` } };
  }
  // Exclusive creation: of two concurrent deciders exactly one records.
  const decisionFile = path.join(seen.dir, 'decision.json');
  const temp = `${decisionFile}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ kind, line, challenge: seen.state.inspection?.challenge, recordedAt: new Date().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temp, decisionFile);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const out = report(id, observe(id), { refused: kind, delivered: false });
    return { exitCode: EXIT_REFUSED, output: { ...out.output, problem: 'decision-already-recorded', detail: 'Another decision was recorded first; nothing was forwarded.' } };
  } finally {
    unlinkSync(temp);
  }
  const acked = await waitFor(id, DELIVERY_ACK_MS, (state) => state.decision != null || TERMINAL.has(state.state));
  const after = waitMs > 0 && !acked.lost && !acked.missing ? await waitFor(id, waitMs, (state) => TERMINAL.has(state.state)) : acked;
  const delivered = after.state?.decision?.delivered === true;
  return report(id, after, { recorded: kind, delivered });
}

// ------------------------------------------------------------------ supervisor

async function supervise(dir) {
  const request = readJson(path.join(dir, 'request.json'));
  const statePath = path.join(dir, 'state.json');
  const decisionPath = path.join(dir, 'decision.json');
  const stderrLog = path.join(dir, 'review-stderr.log');
  const stdoutPath = path.join(dir, 'review-stdout.json');
  const state = {
    helper: HELPER, helperVersion: HELPER_VERSION, session: request.session, state: 'starting',
    supervisorPid: process.pid, childPid: null, startedAt: new Date().toISOString(), heartbeatAt: Date.now(),
    inspection: null, decision: null, review: null
  };
  const save = () => {
    state.heartbeatAt = Date.now();
    writeJsonAtomic(statePath, state);
  };
  save();

  let stderrBytes = 0;
  const logStderr = (text) => {
    if (stderrBytes >= STDERR_LOG_LIMIT) return;
    const chunk = text.slice(0, STDERR_LOG_LIMIT - stderrBytes);
    stderrBytes += Buffer.byteLength(chunk);
    appendFileSync(stderrLog, chunk, { mode: 0o600 });
  };

  let child;
  try {
    child = spawn(request.command, request.args, { cwd: request.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (error) {
    Object.assign(state, { state: 'finished', problem: 'torture-executable-unavailable', detail: String(error?.message ?? error).slice(0, 300) });
    save();
    return;
  }
  state.childPid = child.pid ?? null;
  state.state = 'preparing';
  save();
  // A supervisor fault stops the review rather than leaving it unattended;
  // status then reports the session lost and the invocation unknown.
  process.on('uncaughtException', (error) => {
    try { appendFileSync(path.join(dir, 'supervisor.log'), `${String(error?.stack ?? error).slice(0, 2000)}\n`, { mode: 0o600 }); } catch {}
    try { child.kill('SIGTERM'); } catch {}
    process.exit(70);
  });

  const stdout = [];
  let stdoutBytes = 0;
  let stdoutTruncated = false;
  child.stdout.on('data', (chunk) => {
    if (stdoutBytes + chunk.length > STDOUT_LIMIT) { stdoutTruncated = true; return; }
    stdoutBytes += chunk.length;
    stdout.push(chunk);
  });
  // A write to a child that already exited must not crash the supervisor.
  child.stdin.on('error', (error) => logStderr(`[${HELPER}] stdin: ${error.message}\n`));

  let pending = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => {
    pending += text;
    let newline;
    while ((newline = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      let event;
      if (line.startsWith('{')) {
        try { event = JSON.parse(line); } catch { event = undefined; }
      }
      if (event?.event !== INSPECTION_EVENT) { logStderr(`${line}\n`); continue; }
      if (state.inspection !== null) {
        // One pause per review. A second request is never answered.
        logStderr(`[${HELPER}] unexpected second inspection request; ending stdin\n`);
        child.stdin.end();
        continue;
      }
      const timeoutMs = Number.isSafeInteger(event.timeoutMs) ? event.timeoutMs : null;
      state.inspection = {
        packetPath: event.packetPath, packetSha256: event.packetSha256, challenge: event.challenge, timeoutMs,
        shownAt: new Date().toISOString(), deadline: timeoutMs === null ? null : new Date(Date.now() + timeoutMs).toISOString()
      };
      state.state = 'awaiting-decision';
      save();
    }
  });

  const poll = setInterval(() => {
    if (state.state !== 'awaiting-decision' || state.decision !== null || !existsSync(decisionPath)) return;
    // The review already stopped (for example its own timeout): deliver nothing.
    if (child.exitCode !== null || child.signalCode !== null) return;
    const decision = readJson(decisionPath);
    const valid = decision !== undefined && (decision.kind === 'accept' || decision.kind === 'decline') &&
      typeof decision.line === 'string' && !/[\r\n]/.test(decision.line) && decision.line.length > 0;
    if (!valid) {
      // Fail closed: no answer is invented; end of input stops before the critic.
      state.decision = { kind: 'invalid', delivered: false, at: new Date().toISOString() };
      child.stdin.end();
    } else {
      child.stdin.end(`${decision.line}\n`);
      state.decision = { kind: decision.kind, delivered: true, at: new Date().toISOString() };
    }
    state.state = 'decision-delivered';
    save();
  }, POLL_MS);
  const heartbeat = setInterval(save, HEARTBEAT_MS);

  let killTimer;
  const stopChild = (problem, detail) => {
    if (state.state === 'stopping' || state.state === 'finished') return;
    Object.assign(state, { state: 'stopping', problem, detail });
    save();
    child.kill('SIGTERM');
    killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
  };
  const runtime = setTimeout(() => stopChild('helper-runtime-exceeded', `The review did not finish within ${request.maxRuntimeMs} ms; the supervisor stopped it.`), request.maxRuntimeMs);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => stopChild('helper-stopped', `The supervisor received ${signal} and stopped the review.`));
  }

  const [code, signal] = await new Promise((resolve) => {
    child.once('error', (error) => {
      Object.assign(state, { problem: 'torture-executable-unavailable', detail: String(error?.message ?? error).slice(0, 300) });
      resolve([null, null]);
    });
    child.once('close', (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
  });
  clearInterval(poll);
  clearInterval(heartbeat);
  clearTimeout(runtime);
  clearTimeout(killTimer);
  if (pending.length > 0) logStderr(pending);

  const bytes = Buffer.concat(stdout);
  if (bytes.length > 0) writeFileSync(stdoutPath, bytes, { flag: 'wx', mode: 0o600 });
  let result;
  try { result = stdoutTruncated ? undefined : JSON.parse(bytes.toString('utf8')); } catch { result = undefined; }
  if (result !== undefined && result !== null && typeof result === 'object') {
    state.review = { ...stripStages(result), exitCode: Number.isSafeInteger(result.exitCode) ? result.exitCode : code, resultPath: stdoutPath };
  } else {
    state.review = { exitCode: code, signal, resultPath: bytes.length > 0 ? stdoutPath : null, invocation: { state: 'unknown' } };
    if (state.problem === undefined) {
      Object.assign(state, { problem: 'review-output-unreadable', detail: `torture review exited with ${signal ?? code} without a readable JSON result; whether the critic ran is unknown.` });
    }
  }
  state.state = 'finished';
  state.finishedAt = new Date().toISOString();
  save();
}

// ------------------------------------------------------------------ main

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === '__supervise') {
    await supervise(rest[0]);
    return 0;
  }
  if (command === undefined || command === '--help' || command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return command === undefined ? EXIT_USAGE : 0;
  }
  try {
    let outcome;
    if (command === 'start') outcome = await start(rest);
    else if (command === 'status') outcome = await status(rest);
    else if (command === 'accept') outcome = await decide(rest, 'accept');
    else if (command === 'decline') outcome = await decide(rest, 'decline');
    else return usage(`unknown command ${JSON.stringify(command)}`);
    print(outcome.output);
    return outcome.exitCode;
  } catch (error) {
    if (error instanceof UsageError) return usage(error.message);
    print({ helper: HELPER, state: null, problem: 'helper-internal-error', detail: String(error?.message ?? error).slice(0, 300), delivered: false });
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
