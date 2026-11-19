// Readiness inspection: an optional, read-only report on whether the
// environment it runs in can run a TORTURE review. It is not a lifecycle
// stage and has no review semantics: it reads no intent or repository,
// derives no route, writes no packet or receipt, and invokes no critic.
//
// Doctor enumerates the bundled reviewer runtimes for the caller's own
// discovery, or probes only the one named with --reviewer, and selects
// none. A review cycle never consumes its result: `run` still needs the
// caller's --reviewer and admits that runtime again.
//
// TORTURE-owned side effects: none. Doctor creates or changes no file or
// directory. It runs only the bundled adapters' existing probe commands
// and `git --version`; what those programs do on their own is theirs.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDefaultArtifactRoot } from "./adapters/fs-artifact-store.ts";
import { BUNDLED_REVIEWER_RUNTIMES, resolveReviewer } from "./adapters/reviewer/resolve.ts";
import type { RuntimeProbe } from "./core/types.ts";
import type { ReviewerRuntimePort } from "./ports/reviewer-runtime.ts";
import { readKernelVersion } from "./run.ts";

export const DOCTOR_USAGE = `usage:
  torture doctor [--reviewer <name>] [--expect-version <version>] [--json]

Reports whether this environment can run a TORTURE review: the installed
TORTURE version, Node and Git, the default artifact root and temporary
parent, and the reviewer runtimes. Without --reviewer it probes every
bundled reviewer runtime (${BUNDLED_REVIEWER_RUNTIMES.join(", ")}) and lists which are installed
and which are admitted, sorted by name; with --reviewer it probes only that
runtime and never substitutes another. Doctor selects no reviewer runtime:
a live run still needs --reviewer and admits it again.

--expect-version compares the installed version with the one the caller
expects, exactly. What a mismatch means is the caller's decision; the
bundled skill stops.

Doctor always prints its result as JSON. --json is accepted, as review
accepts it, and changes nothing.

Doctor is read-only and optional. It reads no intent or repository,
invokes no critic, derives no route and writes nothing. It runs only the
reviewer CLIs' probe commands and git --version, whose own behaviour is
theirs. Its output describes this environment at this moment and holds
local paths.

Exit 0: ready (warnings allowed). Exit 21: not ready (problems names
why). Exit 64: usage. Exit 1: an unexpected internal failure.`;

const GIT_REQUIRED = ">=2.42";
const GIT_MINIMUM = [2, 42] as const;
const PROBE_TIMEOUT_MS = 15000;
const DETAIL_LIMIT = 200;
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export const DOCTOR_LIMITS: readonly string[] = Object.freeze([
  "No critic was invoked.",
  "Doctor selects no reviewer runtime; a live run needs --reviewer and admits that runtime again.",
  "Authentication is as the reviewer CLI reports it; live provider access was not tested.",
  "Reviewer invocation features (the flags TORTURE passes when reviewing) are not preflighted; an incompatible reviewer CLI fails at invocation.",
  "Model identity is not attested.",
  "This describes the environment doctor ran in, at this moment."
]);

export interface DoctorArgs {
  reviewer?: string;
  expectVersion?: string;
}

export interface DoctorDependencies {
  env?: NodeJS.ProcessEnv;
  readHome?: () => string;
  nodeVersion?: string;
  tempParent?: string;
  kernelVersionReader?: () => string;
  runtimeFactory?: (name: string) => ReviewerRuntimePort;
}

export interface DoctorProblem {
  problem: string;
  detail: string;
}

export interface DoctorOutcome {
  exitCode: 0 | 1 | 21;
  result: Record<string, unknown>;
}

export type DoctorArgsParse = { ok: true; args: DoctorArgs } | { ok: false; message?: string };

/**
 * Parse doctor arguments. Validation mirrors run's: a flag value that is
 * missing, empty or another option, a malformed --expect-version, a
 * repeated flag and an unknown flag are usage errors, found before any
 * probe runs. A well-formed but unknown runtime name is not: it is probed
 * by name and reported not admitted, as run reports it. --json changes
 * nothing, because the result is always JSON; it is accepted once so the
 * flag a caller passes to review does not make doctor a usage error.
 */
export function parseDoctorArgs(argv: string[]): DoctorArgsParse {
  const args: DoctorArgs = {};
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--json") {
      if (json) return { ok: false, message: "torture doctor: --json may be given once." };
      json = true;
      continue;
    }
    if (flag !== "--reviewer" && flag !== "--expect-version") return { ok: false };
    const key = flag === "--reviewer" ? "reviewer" : "expectVersion";
    if (args[key] !== undefined) return { ok: false, message: `torture doctor: ${flag} may be given once.` };
    const value = argv[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith("-")) {
      return { ok: false, message: `torture doctor: ${flag} needs a value, not a missing, empty or option value.` };
    }
    if (key === "expectVersion" && !VERSION_PATTERN.test(value)) {
      return { ok: false, message: `torture doctor: --expect-version needs a version such as 1.2.3 or 1.2.3-rc.1, got ${JSON.stringify(value.slice(0, 64))}.` };
    }
    args[key] = value;
    index += 1;
  }
  return { ok: true, args };
}

export function runDoctor(args: DoctorArgs, dependencies: DoctorDependencies = {}): DoctorOutcome {
  try {
    return inspect(args, dependencies);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const detail = (message.split("\n")[0] ?? "").slice(0, DETAIL_LIMIT);
    return { exitCode: 1, result: { command: "doctor", ready: false, exitCode: 1, problem: "internal-error", detail: detail.length > 0 ? detail : undefined } };
  }
}

function inspect(args: DoctorArgs, dependencies: DoctorDependencies): DoctorOutcome {
  const env = dependencies.env ?? process.env;
  const pathEnv = env.PATH ?? "";
  const problems: DoctorProblem[] = [];
  const warnings: string[] = [];

  const tortureVersion = (dependencies.kernelVersionReader ?? readKernelVersion)();
  const expectedVersion = args.expectVersion === undefined
    ? null
    : { value: args.expectVersion, matches: args.expectVersion === tortureVersion };

  const nodeVersion = dependencies.nodeVersion ?? process.version;
  const nodeRequired = readNodeRequirement();
  const node = { version: nodeVersion, required: nodeRequired, supported: satisfies(nodeVersion, nodeRequired) };
  if (!node.supported) problems.push({ problem: "node-unsupported", detail: `Node ${nodeVersion} does not satisfy ${nodeRequired}` });

  const git = inspectGit(env);
  if (git.problem !== null) problems.push(git.problem);

  const artifactRoot = inspectArtifactRoot(env, dependencies.readHome ?? homedir);
  if (!artifactRoot.ok) problems.push({ problem: "artifact-root-invalid", detail: artifactRoot.detail ?? "the default artifact root is not usable" });
  const tempParent = inspectTempParent(dependencies.tempParent ?? tmpdir());
  if (!tempParent.ok) problems.push({ problem: "temp-parent-invalid", detail: tempParent.detail ?? "the temporary parent is not usable" });

  if (expectedVersion !== null && !expectedVersion.matches) {
    problems.push({ problem: "version-mismatch", detail: `installed TORTURE is ${tortureVersion}; the caller expects ${expectedVersion.value}` });
  }

  // The same by-name resolution run uses, for each runtime probed. With
  // --reviewer, only that runtime; otherwise every bundled runtime.
  const names = args.reviewer === undefined ? [...BUNDLED_REVIEWER_RUNTIMES] : [args.reviewer];
  const probes: RuntimeProbe[] = names
    .map((name) => {
      const resolution = resolveReviewer({ name, pathEnv, runtimeFactory: dependencies.runtimeFactory });
      return resolution.probes.find((probe) => probe.runtime === name) ?? notProbed(name);
    })
    .sort((left, right) => compareNames(left.runtime, right.runtime));
  // Installed: the adapter's binary discovery found an executable
  // (RuntimeProbe.binaryPath). It says nothing about version, auth or
  // admission. Admitted: the probe admitted the runtime.
  const installedReviewerRuntimes = probes.filter((probe) => probe.binaryPath !== null).map((probe) => probe.runtime);
  const admittedReviewerRuntimes = probes.filter((probe) => probe.admitted).map((probe) => probe.runtime);
  for (const probe of probes) {
    for (const warning of probe.warnings) warnings.push(`${probe.runtime}: ${warning}`);
  }
  if (args.reviewer !== undefined) {
    if (!admittedReviewerRuntimes.includes(args.reviewer)) {
      const probe = probes[0];
      const reasons = probe === undefined || probe.errors.length === 0 ? "not admitted" : probe.errors.join("; ");
      problems.push({ problem: "selected-reviewer-not-admitted", detail: `${args.reviewer}: ${reasons}` });
    }
  } else if (admittedReviewerRuntimes.length === 0) {
    problems.push({ problem: "no-admitted-reviewer", detail: `no bundled reviewer runtime is admitted (${BUNDLED_REVIEWER_RUNTIMES.join(", ")})` });
  }

  const ready = problems.length === 0;
  const exitCode = ready ? 0 : 21;
  return {
    exitCode,
    result: {
      command: "doctor",
      ready,
      exitCode,
      tortureVersion,
      expectedVersion,
      node,
      git: { version: git.version, required: GIT_REQUIRED, supported: git.supported },
      locations: { artifactRoot, tempParent },
      reviewerRuntimes: probes,
      installedReviewerRuntimes,
      admittedReviewerRuntimes,
      problems,
      warnings,
      limits: [...DOCTOR_LIMITS]
    }
  };
}

// Code-unit order, so the result does not depend on the platform locale.
function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function notProbed(name: string): RuntimeProbe {
  return { runtime: name, binaryPath: null, version: null, authenticated: "unknown", admitted: false, warnings: [], errors: ["no probe was recorded"] };
}

function readNodeRequirement(): string {
  const raw = readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8");
  const engines = (JSON.parse(raw) as { engines?: { node?: unknown } }).engines;
  if (typeof engines?.node !== "string" || engines.node.length === 0) throw new Error("package.json declares no Node engine requirement");
  return engines.node;
}

function versionParts(version: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareParts(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// The engines grammar package.json uses: alternatives joined by `||`, each
// a space-separated list of comparators such as `>=24.0.0` or `<25.0.0`.
// An unrecognised comparator fails the alternative rather than passing it.
function satisfies(version: string, range: string): boolean {
  const parts = versionParts(version);
  if (parts === null) return false;
  return range.split("||").some((alternative) => {
    const comparators = alternative.trim().split(/\s+/).filter((entry) => entry.length > 0);
    return comparators.length > 0 && comparators.every((comparator) => {
      const match = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(comparator);
      const bound = match === null ? null : versionParts(match[2] as string);
      if (match === null || bound === null) return false;
      const order = compareParts(parts, bound);
      switch (match[1]) {
        case ">=": return order >= 0;
        case "<=": return order <= 0;
        case ">": return order > 0;
        case "<": return order < 0;
        default: return order === 0;
      }
    });
  });
}

function inspectGit(env: NodeJS.ProcessEnv): { version: string | null; supported: boolean; problem: DoctorProblem | null } {
  const ran = spawnSync("git", ["--version"], { env, encoding: "utf8", timeout: PROBE_TIMEOUT_MS });
  if (ran.error !== undefined || ran.status !== 0) {
    const cause = ran.error !== undefined ? ran.error.message : `exit ${String(ran.status)}`;
    return { version: null, supported: false, problem: { problem: "git-unavailable", detail: `git --version did not run: ${cause.slice(0, DETAIL_LIMIT)}` } };
  }
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(ran.stdout);
  if (match === null) {
    return { version: null, supported: false, problem: { problem: "git-unsupported", detail: "git --version printed no recognisable version" } };
  }
  const version = match[3] === undefined ? `${match[1]}.${match[2]}` : `${match[1]}.${match[2]}.${match[3]}`;
  const supported = compareParts([Number(match[1]), Number(match[2])], GIT_MINIMUM) >= 0;
  return {
    version,
    supported,
    problem: supported ? null : { problem: "git-unsupported", detail: `git ${version} does not satisfy ${GIT_REQUIRED} (TORTURE needs --attr-source)` }
  };
}

// Indicative only: the path resolves and its nearest existing ancestor is a
// writable directory. Whether a write succeeds is known only when run writes.
function writableAncestor(target: string): string | null {
  let current = target;
  for (;;) {
    if (existsSync(current)) {
      try {
        if (!statSync(current).isDirectory()) return `${current} exists and is not a directory`;
        accessSync(current, constants.W_OK);
        return null;
      } catch {
        return `${current} is not writable`;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return `no existing ancestor of ${target}`;
    current = parent;
  }
}

function inspectArtifactRoot(env: NodeJS.ProcessEnv, readHome: () => string): { path: string | null; ok: boolean; exists: boolean; detail?: string } {
  const resolution = resolveDefaultArtifactRoot(env, readHome);
  if (!resolution.ok) return { path: null, ok: false, exists: false, detail: resolution.detail };
  const exists = existsSync(resolution.path);
  const problem = writableAncestor(resolution.path);
  return problem === null ? { path: resolution.path, ok: true, exists } : { path: resolution.path, ok: false, exists, detail: problem };
}

function inspectTempParent(candidate: string): { path: string | null; ok: boolean; detail?: string } {
  let resolved: string;
  try {
    resolved = realpathSync(path.resolve(candidate));
  } catch {
    return { path: candidate, ok: false, detail: `the temporary parent ${candidate} cannot be resolved` };
  }
  try {
    if (!statSync(resolved).isDirectory()) return { path: resolved, ok: false, detail: `${resolved} is not a directory` };
    accessSync(resolved, constants.W_OK);
  } catch {
    return { path: resolved, ok: false, detail: `${resolved} is not writable` };
  }
  return { path: resolved, ok: true };
}
