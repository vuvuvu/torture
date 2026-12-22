#!/usr/bin/env node
// Packet inspection for agents whose shell calls cannot keep a process's
// stdin open between calls. `start` launches a short-lived supervisor that
// runs `torture review <your args> --inspect-packet --json` and owns that
// child's stdin and stderr. `status`, `accept` and `decline` are separate,
// one-shot calls. The helper adds no review semantics: `accept` forwards
// this attempt's challenge with the packetSha256 you attest (or "reject")
// on the child's stdin, and the review kernel still decides acceptance,
// mismatch and timeout. The helper refuses, without using the decision, an
// attestation that differs from the shown packet or arrives after the
// pause's deadline.
//
// It always runs the `torture` executable found on PATH, the one the skill
// checked, and reports which file that is. A `start` never returns an older
// session: an identical start (same directory, torture and review arguments)
// is refused, naming the earlier session, while that session runs or after
// it delivered an acceptance. Recovery is explicit, by `status --session`;
// a deliberate new cycle after an acceptance names it with --supersede. Each
// session lives in a private directory under $TORTURE_HOME/inspections (else
// ~/.torture/inspections) and is kept after it finishes; nothing resumes or
// prunes a session.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync, appendFileSync, constants, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync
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
const STALE_MS = 15_000;          // a stale heartbeat is reported, not treated as loss
const LOST_GRACE_MS = 60_000;     // past its runtime bound plus this, a session is lost
const DEADLINE_MARGIN_MS = 2_000; // the kernel's timer starts just before the helper sees the pause
const KERNEL_INSPECT_TIMEOUT_MS = 600_000;
const SUPERVISOR_START_MS = 15_000;
const DELIVERY_ACK_MS = 15_000;
// After SIGTERM, torture review finishes a running check or critic call and
// runs guarded cleanup before it exits; SIGKILL would skip that cleanup. The
// supervisor escalates only after this long last-resort grace.
const KILL_GRACE_MS = 30 * 60 * 1000;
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
  inspect-review.mjs start [--wait-ms <n>] [--max-runtime-ms <n>] [--supersede <id>] -- <torture review arguments>
  inspect-review.mjs status --session <id> [--wait-ms <n>]
  inspect-review.mjs accept --session <id> --packet-sha256 <sha256> [--challenge <challenge>] [--wait-ms <n>]
  inspect-review.mjs decline --session <id> [--wait-ms <n>]

Runs \`torture review <arguments> --inspect-packet --json\` with the torture
on PATH under a short-lived supervisor, so each step is a separate one-shot
command. Pass the review arguments exactly as for torture review, including
--input <file> and, on the accepting call, --accept-scope <token>; the helper
adds --inspect-packet and --json and refuses --interactive. To give a human
longer than the default ${KERNEL_INSPECT_TIMEOUT_MS} ms to decide, pass --inspect-packet-timeout-ms
among the review arguments; the default --max-runtime-ms (${DEFAULT_MAX_RUNTIME_MS} ms) grows by
that timeout.

  start     launch the review and wait up to --wait-ms (default ${DEFAULT_START_WAIT_MS},
            at most ${MAX_WAIT_MS}) for the packet, a finished review or a stop.
            It writes the session id to stderr at once; if the call is cut
            off, recover with status --session <id>. An identical start is
            refused, starting nothing and naming the earlier session, while
            that session runs (session-in-progress) or after it delivered an
            acceptance (accepted-session-exists). --supersede <that id> starts
            a deliberate new cycle after an acceptance; it never replaces a
            running session (decline that one first)
  status    report the session; --wait-ms waits for the next decision point
            or the finished review (default 0)
  accept    attest the packet you read with its packetSha256. The helper
            refuses, without using the decision, a digest or --challenge that
            differs from the shown pause, or a decision after its deadline;
            otherwise it forwards "<challenge> <packetSha256>" once and the
            review checks it again
  decline   forward "reject" once; the critic is not invoked

Every command prints one JSON document. Exit codes: a finished session exits
with the review's own exit code (0 APPROVED, 20 LOOP, 21 BLOCKED, 22 ESCALATE,
23 needs-input, 24 operational failure, 64 usage, 1 internal); ${EXIT_PENDING} means the
session is still running (read state); ${EXIT_REFUSED} means the helper refused or lost
the session and delivered nothing (read problem); ${EXIT_USAGE} is a helper usage error.

A session takes one decision. "delivered" means the answer was written to
the review's stdin; only review.packetInspection in the finished result says
what the review did with it. The helper never retries, resumes, reruns checks
or changes the packet; after a stop, correct your input and start again from
the scope call. Finished sessions stay on disk until you delete them.`;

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

/** The `torture` a shell would run from PATH: the one the skill checked with --help and doctor. */
function torturePath() {
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    if (entry.length === 0 || !path.isAbsolute(entry)) continue;
    const candidate = path.join(entry, 'torture');
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return { path: candidate, realpath: realpathSync(candidate) };
    } catch {
      // not here
    }
  }
  return null;
}

/** An identical start is recognised by directory, torture and review arguments, never by source content. */
function requestKey(cwd, cli, args) {
  return createHash('sha256').update(JSON.stringify([cwd, cli.realpath, args])).digest('hex');
}

function reviewTimeoutMs(args) {
  const index = args.indexOf('--inspect-packet-timeout-ms');
  const value = index === -1 ? undefined : args[index + 1];
  return /^\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value)) ? Number(value) : KERNEL_INSPECT_TIMEOUT_MS;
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
  if (state === undefined) {
    // The supervisor writes its first state shortly after start creates the session.
    const created = Date.parse(readJson(path.join(dir, 'request.json'))?.createdAt ?? '');
    const young = Number.isFinite(created) && Date.now() - created < SUPERVISOR_START_MS;
    return { dir, state: undefined, starting: young };
  }
  if (!TERMINAL.has(state.state)) {
    // A paused or overloaded supervisor is not lost; a dead one, or one far
    // past its own runtime bound (a reused pid), is.
    const started = Date.parse(state.startedAt ?? '');
    const overdue = Number.isFinite(started) && Number.isSafeInteger(state.maxRuntimeMs) &&
      Date.now() > started + state.maxRuntimeMs + KILL_GRACE_MS + LOST_GRACE_MS;
    if (!alive(state.supervisorPid) || overdue) return { dir, state, lost: true };
    const stale = typeof state.heartbeatAt !== 'number' || Date.now() - state.heartbeatAt > STALE_MS;
    if (stale) return { dir, state, heartbeatStale: true };
  }
  return { dir, state };
}

function report(id, seen, extra = {}) {
  if (seen.missing) {
    return { exitCode: EXIT_REFUSED, output: { helper: HELPER, session: id, state: null, problem: 'unknown-session', detail: 'No session with this id exists under this TORTURE_HOME.', ...extra } };
  }
  const state = seen.state;
  if (state === undefined && seen.starting) {
    return { exitCode: EXIT_PENDING, output: { helper: HELPER, helperVersion: HELPER_VERSION, session: id, sessionDir: seen.dir, state: 'starting', cli: null, inspection: null, decision: null,
      nextAction: `Starting. Run status --session ${id} --wait-ms 60000.`, ...extra } };
  }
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
    cli: state.cli ?? null,
    inspection: state.inspection ?? null,
    decision: state.decision ?? null,
    ...(seen.heartbeatStale ? { heartbeatStale: true } : {})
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
    'awaiting-decision': `Read the packet at inspection.packetPath before deciding. If it is acceptable, run accept --session ${id} --packet-sha256 <the packetSha256 of the packet you read>; otherwise run decline --session ${id}. Decide before inspection.deadline; one decision only.`,
    'decision-recorded': `The decision is recorded${state.decision?.delivered === true ? ' and was written to the review\'s stdin' : ' and was not delivered'}. Run status --session ${id} --wait-ms 60000 until the state is finished; review.packetInspection then says what the review did with it. Do not decide again.`,
    stopping: `The supervisor sent the review SIGTERM. It finishes any running check or critic call, then cleans up and exits. Run status --session ${id} --wait-ms 60000.`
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
  const options = parseOptions(argv.slice(0, separator), ['--wait-ms', '--max-runtime-ms', '--supersede']);
  const supersede = options['--supersede'];
  if (supersede !== undefined && !SESSION_ID.test(supersede)) throw new UsageError('--supersede must be the session id that the refusal named');
  const reviewArgs = argv.slice(separator + 1);
  if (reviewArgs.length === 0) throw new UsageError('start needs the torture review arguments after --');
  for (const arg of reviewArgs) {
    if (HELPER_FLAGS.has(arg)) throw new UsageError(`${arg} is not accepted after --: the helper adds --inspect-packet and --json itself and never uses --interactive`);
  }
  const waitMs = options['--wait-ms'] === undefined ? DEFAULT_START_WAIT_MS : parseWait(options['--wait-ms'], '--wait-ms');
  const pauseMs = reviewTimeoutMs(reviewArgs);
  const maxRuntimeMs = options['--max-runtime-ms'] === undefined
    ? Math.min(DEFAULT_MAX_RUNTIME_MS + pauseMs, MAX_RUNTIME_LIMIT_MS)
    : parseWait(options['--max-runtime-ms'], '--max-runtime-ms', MAX_RUNTIME_LIMIT_MS);
  if (maxRuntimeMs === 0) throw new UsageError('--max-runtime-ms must be positive');
  if (maxRuntimeMs <= pauseMs) {
    throw new UsageError(`--max-runtime-ms (${maxRuntimeMs}) must exceed the inspection timeout (${pauseMs}), or the helper would stop the review while it waits for the decision`);
  }
  const cli = torturePath();
  if (cli === null) {
    return { exitCode: EXIT_REFUSED, output: { helper: HELPER, state: null, problem: 'torture-not-on-path', detail: 'No executable torture on PATH. The helper runs only the torture that PATH resolves, the one the skill checked; nothing was started.' } };
  }
  const cwd = process.cwd();
  const args = ['review', ...reviewArgs, '--inspect-packet', '--json'];
  const root = sessionsRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = path.join(root, `active-${requestKey(cwd, cli, args)}`);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const holder = readLock(lock);
    if (holder !== undefined) {
      const seen = await settledStart(holder);
      if (running(seen)) {
        return refuseStart('session-in-progress', holder, seen,
          `An identical start is still running as session ${holder}. This call started nothing. That session's packet was captured when it started and does not reflect later edits to the input or source.`,
          `To recover it, run status --session ${holder}. If the input or source changed since it started, or you cannot tell which packet it shows, run decline --session ${holder}, wait for it to finish, then start again from the scope call.`);
      }
      if (acceptSent(seen) && supersede !== holder) {
        return refuseStart('accepted-session-exists', holder, seen,
          `An identical start already delivered an acceptance in session ${holder}, so its critic call has run or may still run. This call started nothing, so one acceptance never leads to a second critic call.`,
          `Read that result with status --session ${holder}. A new review of the same request is a new cycle that needs its own authorization; only then repeat this start with --supersede ${holder}.`);
      }
      if (supersede !== undefined && supersede !== holder) return refuseSupersede(supersede, holder);
      // The earlier identical review ended without an acceptance, its supervisor is gone, or it is superseded.
      try { if (readLock(lock) === holder) unlinkSync(lock); } catch {}
    } else if (supersede !== undefined) {
      return refuseSupersede(supersede, null);
    }
    const id = randomUUID();
    try {
      writeFileSync(lock, `${id}\n`, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error?.code === 'EEXIST') continue; // a concurrent identical start won; the next pass refuses
      throw error;
    }
    const dir = path.join(root, id);
    mkdirSync(dir, { mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error(`session directory ${dir} is not a directory`);
    writeJsonAtomic(path.join(dir, 'request.json'), {
      helper: HELPER, helperVersion: HELPER_VERSION, session: id, createdAt: new Date().toISOString(),
      cwd, cli, command: cli.path, args, maxRuntimeMs, lock, ...(supersede === undefined ? {} : { supersedes: supersede })
    });
    const supervisor = spawn(process.execPath, [SCRIPT, '__supervise', dir], { detached: true, stdio: 'ignore', cwd: dir });
    supervisor.unref();
    announce(id);
    await settledStart(id);
    return report(id, await waitFor(id, waitMs, atDecisionPoint), supersede === undefined ? {} : { supersedes: supersede });
  }
  return { exitCode: EXIT_REFUSED, output: { helper: HELPER, state: null, problem: 'start-contended', detail: 'Identical starts kept replacing each other; nothing was started by this call.' } };
}

/** The earlier session is still running: its supervisor lives and it has not finished. */
function running(seen) {
  return !seen.missing && !seen.lost && seen.state !== undefined && !TERMINAL.has(seen.state.state);
}

/** An accepting answer reached, or may have reached, the review's stdin. */
function acceptSent(seen) {
  if (seen.missing) return false;
  const decision = seen.state?.decision;
  if (decision != null) return decision.kind === 'accept' && decision.delivered === true;
  // A supervisor lost between recording and saving: the answer may have been written.
  return readJson(path.join(seen.dir, 'decision.json'))?.kind === 'accept';
}

function refuseStart(problem, holder, seen, detail, nextAction) {
  return {
    exitCode: EXIT_REFUSED,
    output: {
      helper: HELPER, session: null, state: null, problem, detail,
      previousSession: { session: holder, sessionDir: sessionDir(holder), state: seen.lost ? 'supervisor-lost' : seen.state?.state ?? null, decision: seen.state?.decision ?? null },
      nextAction
    }
  };
}

function refuseSupersede(supersede, holder) {
  return {
    exitCode: EXIT_REFUSED,
    output: {
      helper: HELPER, session: null, state: null, problem: 'supersede-mismatch',
      detail: `--supersede ${supersede} does not name the latest session of this identical start (${holder ?? 'none'}). Nothing was started.`,
      nextAction: holder === null ? 'Run the start without --supersede.' : `Read status --session ${holder}; pass --supersede only with the session a refusal named.`
    }
  };
}

function readLock(lock) {
  try {
    const id = readFileSync(lock, 'utf8').trim();
    return SESSION_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The session id goes to stderr before any wait, so a cut-off start still names it. */
function announce(id) {
  process.stderr.write(`${JSON.stringify({ event: 'torture.inspect-review.session', session: id, sessionDir: sessionDir(id) })}\n`);
}

/** The supervisor's first state write may lag its spawn slightly. */
async function settledStart(id) {
  const deadline = Date.now() + SUPERVISOR_START_MS;
  for (;;) {
    const seen = observe(id);
    if (seen.missing && !existsSync(sessionDir(id))) {
      if (Date.now() >= deadline) return seen;
    } else if (seen.state !== undefined || Date.now() >= deadline) {
      return seen;
    }
    await sleep(POLL_MS);
  }
}

async function status(argv) {
  const options = parseOptions(argv, ['--session', '--wait-ms']);
  const id = sessionOption(options);
  const waitMs = options['--wait-ms'] === undefined ? 0 : parseWait(options['--wait-ms'], '--wait-ms');
  const first = observe(id);
  if (first.missing || first.lost || (first.state === undefined && !first.starting)) return report(id, first);
  const from = first.state?.state ?? 'starting';
  // Wait for a change: the next decision point, or the end.
  const seen = await waitFor(id, waitMs, (state) => TERMINAL.has(state.state) || (state.state !== from && atDecisionPoint(state)));
  return report(id, seen);
}

async function decide(argv, kind) {
  const allowed = kind === 'accept' ? ['--session', '--challenge', '--packet-sha256', '--wait-ms'] : ['--session', '--wait-ms'];
  const options = parseOptions(argv, allowed);
  const id = sessionOption(options);
  const waitMs = options['--wait-ms'] === undefined ? 0 : parseWait(options['--wait-ms'], '--wait-ms');
  const challenge = options['--challenge'];
  const digest = options['--packet-sha256'];
  if (kind === 'accept') {
    if (digest === undefined) throw new UsageError('accept needs --packet-sha256: the packetSha256 of the packet you read');
    // The answer is one line of two fields; whitespace cannot be forwarded faithfully.
    if (/\s/.test(digest) || (challenge !== undefined && /\s/.test(challenge))) throw new UsageError('--challenge and --packet-sha256 cannot contain whitespace');
  }
  const seen = observe(id);
  const refuse = (problem, detail) => {
    const out = report(id, seen, { refused: kind, recorded: false, delivered: false });
    return { exitCode: EXIT_REFUSED, output: { ...out.output, problem, detail } };
  };
  if (seen.state === undefined && seen.starting) return refuse('not-awaiting-decision', 'The session is starting, not awaiting a decision; nothing was forwarded.');
  if (seen.missing || seen.lost || seen.state === undefined) return report(id, seen, { refused: kind, recorded: false, delivered: false });
  if (seen.state.decision != null || existsSync(path.join(seen.dir, 'decision.json'))) {
    return refuse('decision-already-recorded', 'This session already took its one decision; nothing was forwarded.');
  }
  if (seen.state.state !== 'awaiting-decision') {
    return refuse('not-awaiting-decision', `The session is ${seen.state.state}, not awaiting a decision; nothing was forwarded.`);
  }
  const inspection = seen.state.inspection ?? {};
  const deadline = Date.parse(inspection.deadline ?? '');
  if (Number.isFinite(deadline) && Date.now() > deadline - DEADLINE_MARGIN_MS) {
    return refuse('inspection-deadline-passed', 'The pause is at or past its deadline, so the review may already have timed out; nothing was recorded or forwarded.');
  }
  let line = 'reject';
  if (kind === 'accept') {
    // Refused here without using the decision; the review compares both again.
    if (typeof inspection.packetSha256 !== 'string' || typeof inspection.challenge !== 'string') {
      return refuse('inspection-incomplete', 'The pause did not name a packet digest and challenge; nothing was recorded or forwarded. Decline instead.');
    }
    if (digest !== inspection.packetSha256) {
      return refuse('packet-sha256-mismatch', 'The --packet-sha256 you gave is not the digest of the packet this pause shows. Nothing was recorded or forwarded; the decision is still open. Check the packet you read.');
    }
    if (challenge !== undefined && challenge !== inspection.challenge) {
      return refuse('challenge-mismatch', 'The --challenge you gave is not this pause\'s challenge (another attempt?). Nothing was recorded or forwarded; the decision is still open.');
    }
    line = `${inspection.challenge} ${digest}`;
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
    maxRuntimeMs: request.maxRuntimeMs, cli: request.cli, ...(request.supersedes === undefined ? {} : { supersedes: request.supersedes }),
    inspection: null, decision: null, review: null
  };
  // After a delivered acceptance the lock stays, so an identical start cannot
  // reach the critic a second time without --supersede.
  const releaseLock = () => {
    if (state.decision?.kind === 'accept' && state.decision.delivered === true) return;
    try { if (readLock(request.lock) === request.session) unlinkSync(request.lock); } catch {}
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
    releaseLock();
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
    releaseLock();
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
      if (state.state === 'stopping') {
        // The pause raced the stop signal. Offer no decision on a review that
        // is being stopped; end of input also stops it before the critic.
        logStderr(`[${HELPER}] inspection request after the stop signal; ending stdin\n`);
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
    const deadline = Date.parse(state.inspection?.deadline ?? '');
    const late = Number.isFinite(deadline) && Date.now() > deadline - DEADLINE_MARGIN_MS;
    if (!valid || late) {
      // Fail closed: no answer is invented or sent late; end of input stops before the critic.
      state.decision = { kind: valid ? decision.kind : 'invalid', delivered: false, reason: valid ? 'deadline-passed' : 'invalid-decision', at: new Date().toISOString() };
      child.stdin.end();
    } else {
      child.stdin.end(`${decision.line}\n`);
      state.decision = { kind: decision.kind, delivered: true, at: new Date().toISOString() };
    }
    state.state = 'decision-recorded';
    save();
  }, POLL_MS);
  const heartbeat = setInterval(save, HEARTBEAT_MS);

  let killTimer;
  const stopChild = (problem, detail) => {
    if (state.state === 'stopping' || state.state === 'finished') return;
    Object.assign(state, { state: 'stopping', problem, detail });
    save();
    child.kill('SIGTERM');
    killTimer = setTimeout(() => {
      Object.assign(state, { detail: `${detail} It did not stop within ${KILL_GRACE_MS} ms of SIGTERM, so the supervisor sent SIGKILL: guarded cleanup did not run.` });
      child.kill('SIGKILL');
    }, KILL_GRACE_MS);
  };
  const runtime = setTimeout(() => stopChild('helper-runtime-exceeded', `The review did not finish within ${request.maxRuntimeMs} ms; the supervisor sent SIGTERM, and the review stopped at its next safe point.`), request.maxRuntimeMs);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => stopChild('helper-stopped', `The supervisor received ${signal} and sent the review SIGTERM; it stopped at its next safe point.`));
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
    // With --inspect-packet the critic runs only after an accepting answer
    // reaches the review's stdin, and this supervisor wrote every byte of it.
    const acceptSent = state.decision?.kind === 'accept' && state.decision.delivered === true;
    const invocation = acceptSent
      ? { state: 'unknown', basis: 'An accepting answer was delivered, then the review ended without a readable result.' }
      : { state: 'not-invoked', basis: 'No accepting answer was delivered at the inspection pause, so the review could not reach the critic.' };
    state.review = { exitCode: code, signal, resultPath: bytes.length > 0 ? stdoutPath : null, invocation };
    if (state.problem === undefined) {
      Object.assign(state, { problem: 'review-output-unreadable', detail: `torture review exited with ${signal ?? code} without a readable JSON result; invocation is ${invocation.state}.` });
    }
  }
  // What the review did with the decision, from its own record.
  if (state.decision !== null) state.decision.reviewOutcome = state.review?.packetInspection?.state ?? 'unknown';
  state.state = 'finished';
  state.finishedAt = new Date().toISOString();
  save();
  releaseLock();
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
