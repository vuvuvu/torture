// Focused tests for `torture doctor`, the optional, read-only readiness
// report. They pin doctor's own output contract: its problem codes, exit
// statuses, flag validation, the installed and admitted runtime lists and
// the fixed limits text. The guarantees doctor gives the protocol (it never
// substitutes a reviewer runtime, never reports a version mismatch as
// ready, writes nothing TORTURE owns, and grants a later review no
// authority) are proved in tests/protocol-conformance.ts, not restated
// here.
//
// Every reviewer here is a fake shell script on a temporary PATH that
// answers the bundled adapters' probe commands and logs its arguments. No
// real reviewer CLI is executed and no critic is invoked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { RuntimeProbe } from "../src/core/types.ts";

interface DoctorProblem {
  problem: string;
  detail: string;
}

interface DoctorResult {
  command: string;
  ready: boolean;
  exitCode: number;
  tortureVersion: string;
  expectedVersion: { value: string; matches: boolean } | null;
  node: { version: string; required: string; supported: boolean };
  git: { version: string | null; required: string; supported: boolean };
  locations: {
    artifactRoot: { path: string | null; ok: boolean; exists: boolean; detail?: string };
    tempParent: { path: string | null; ok: boolean; detail?: string };
  };
  reviewerRuntimes: RuntimeProbe[];
  installedReviewerRuntimes: string[];
  admittedReviewerRuntimes: string[];
  problems: DoctorProblem[];
  warnings: string[];
  limits: string[];
}

interface DoctorDependencies {
  env?: NodeJS.ProcessEnv;
  readHome?: () => string;
  nodeVersion?: string;
  tempParent?: string;
}

interface DoctorModule {
  runDoctor(args: { reviewer?: string; expectVersion?: string }, dependencies?: DoctorDependencies): { exitCode: number; result: DoctorResult };
}

interface ResolveModule {
  BUNDLED_REVIEWER_RUNTIMES?: readonly string[];
  createRuntimeFactory(pathEnv?: string): (name: string) => { name: string };
}

// Loaded by name so that, before doctor exists, each case fails with one
// clear message rather than a module-resolution crash.
const doctorUrl = new URL("../src/doctor.ts", import.meta.url).href;
const doctorModule = (await import(doctorUrl).catch(() => null)) as DoctorModule | null;
const resolveModule = (await import(new URL("../src/adapters/reviewer/resolve.ts", import.meta.url).href)) as ResolveModule;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "src", "cli.ts");
const work = mkdtempSync(path.join(tmpdir(), "torture-doctor-"));
const packageVersion = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();

type ReviewerState = "ok" | "logged-out" | "unknown-auth" | "version-fails";

const VERSION_LINES: Record<string, string> = { claude: "1.0.0 (Claude Code)", codex: "codex-cli 0.0.0-fake" };
const AUTH_COMMANDS: Record<string, string> = { claude: "auth", codex: "login" };
const AUTH_OUTPUT: Record<string, Record<Exclude<ReviewerState, "version-fails">, string>> = {
  claude: { ok: "echo '{\"loggedIn\": true}'", "logged-out": "echo '{\"loggedIn\": false}'; exit 1", "unknown-auth": "echo 'auth status output this test cannot parse'" },
  codex: { ok: "echo 'Logged in using ChatGPT'", "logged-out": "echo 'Not logged in'; exit 1", "unknown-auth": "echo 'auth status output this test cannot parse'" }
};

let fixtureCounter = 0;

// A PATH directory holding the requested fake reviewers and git, and a log
// outside it that every fake reviewer appends its arguments to.
function fakePath(spec: { claude?: ReviewerState; codex?: ReviewerState; git?: "real" | "old" | "none" }): { dir: string; log: string; logged: () => string[] } {
  fixtureCounter += 1;
  const dir = path.join(work, `bin-${fixtureCounter}`);
  const log = path.join(work, `probe-log-${fixtureCounter}`);
  mkdirSync(dir);
  for (const name of ["claude", "codex"] as const) {
    const state = spec[name];
    if (state === undefined) continue;
    const versionBody = state === "version-fails" ? "exit 1" : `echo '${VERSION_LINES[name]}'`;
    const authBody = AUTH_OUTPUT[name][state === "version-fails" ? "ok" : state];
    const script = [
      "#!/bin/sh",
      `printf '%s\\n' "${name} $*" >> '${log}'`,
      'case "$1" in',
      `  --version) ${versionBody} ;;`,
      `  ${AUTH_COMMANDS[name]}) ${authBody} ;;`,
      "  *) echo 'unexpected arguments' >&2; exit 3 ;;",
      "esac"
    ].join("\n");
    writeFileSync(path.join(dir, name), `${script}\n`, { mode: 0o755 });
  }
  const gitSpec = spec.git ?? "real";
  if (gitSpec === "real") symlinkSync(realGit, path.join(dir, "git"));
  if (gitSpec === "old") writeFileSync(path.join(dir, "git"), "#!/bin/sh\necho 'git version 2.30.0'\n", { mode: 0o755 });
  return { dir, log, logged: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.length > 0) : []) };
}

function home(): string {
  fixtureCounter += 1;
  const dir = path.join(work, `home-${fixtureCounter}`);
  mkdirSync(dir);
  return dir;
}

function doctor(args: { reviewer?: string; expectVersion?: string }, pathDir: string, overrides: DoctorDependencies = {}): { exitCode: number; result: DoctorResult } {
  assert.ok(doctorModule !== null, "src/doctor.ts must export runDoctor");
  const homeDir = home();
  return doctorModule.runDoctor(args, {
    env: { PATH: pathDir, HOME: homeDir },
    readHome: () => homeDir,
    nodeVersion: "v24.0.0",
    tempParent: work,
    ...overrides
  });
}

function problems(result: DoctorResult): string[] {
  return result.problems.map((entry) => entry.problem);
}

function runCli(args: string[], env: NodeJS.ProcessEnv): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cli, "doctor", ...args], { cwd: work, encoding: "utf8", env });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const R4_LIMIT = "Reviewer invocation features (the flags TORTURE passes when reviewing) are not preflighted; an incompatible reviewer CLI fails at invocation.";

const cases: Record<string, () => void> = {
  "U1 no reviewer binaries: no-admitted-reviewer, exit 21": () => {
    const bins = fakePath({});
    const { exitCode, result } = doctor({}, bins.dir);
    assert.equal(exitCode, 21);
    assert.equal(result.ready, false);
    assert.equal(result.exitCode, 21);
    assert.deepEqual(problems(result), ["no-admitted-reviewer"]);
    assert.deepEqual(result.installedReviewerRuntimes, []);
    assert.deepEqual(result.admittedReviewerRuntimes, []);
    assert.deepEqual(result.reviewerRuntimes.map((probe) => probe.runtime), ["claude", "codex"], "every bundled runtime is probed and reported");
  },

  "U2 a logged-out reviewer is installed but not admitted, exit 21": () => {
    const bins = fakePath({ claude: "logged-out" });
    const { exitCode, result } = doctor({}, bins.dir);
    assert.equal(exitCode, 21);
    assert.deepEqual(problems(result), ["no-admitted-reviewer"]);
    assert.deepEqual(result.installedReviewerRuntimes, ["claude"]);
    assert.deepEqual(result.admittedReviewerRuntimes, []);
    const claude = result.reviewerRuntimes.find((probe) => probe.runtime === "claude");
    assert.equal(claude?.authenticated, false);
  },

  "U3 unparseable auth output is admitted with a warning, exit 0": () => {
    const bins = fakePath({ claude: "unknown-auth" });
    const { exitCode, result } = doctor({}, bins.dir);
    assert.equal(exitCode, 0, JSON.stringify(result.problems));
    assert.equal(result.ready, true);
    assert.deepEqual(result.admittedReviewerRuntimes, ["claude"]);
    assert.ok(result.warnings.some((warning) => warning.startsWith("claude:") && /authentication state is unknown/.test(warning)), `unknown auth is a warning: ${JSON.stringify(result.warnings)}`);
    assert.deepEqual(problems(result), [], "unknown auth is never a problem");
  },

  "U4 several admitted runtimes are listed sorted by name and none is selected": () => {
    const bins = fakePath({ codex: "ok", claude: "ok" });
    const { exitCode, result } = doctor({}, bins.dir);
    assert.equal(exitCode, 0, JSON.stringify(result.problems));
    assert.deepEqual(result.reviewerRuntimes.map((probe) => probe.runtime), ["claude", "codex"]);
    assert.deepEqual(result.installedReviewerRuntimes, ["claude", "codex"]);
    assert.deepEqual(result.admittedReviewerRuntimes, ["claude", "codex"]);
    for (const key of Object.keys(result)) {
      assert.ok(!/select|chosen|choice|prefer|default|auto/i.test(key), `doctor reports no selection field: ${key}`);
    }
    const named = fakePath({ codex: "ok", claude: "ok" });
    const only = doctor({ reviewer: "claude" }, named.dir);
    assert.equal(only.exitCode, 0);
    assert.deepEqual(only.result.reviewerRuntimes.map((probe) => probe.runtime), ["claude"]);
    assert.ok(named.logged().every((line) => line.startsWith("claude ")), `only claude is probed: ${named.logged().join(" | ")}`);
  },

  "U5 shape: an unadmitted named runtime is selected-reviewer-not-admitted, exit 21": () => {
    const bins = fakePath({ claude: "logged-out", codex: "ok" });
    const { exitCode, result } = doctor({ reviewer: "claude" }, bins.dir);
    assert.equal(exitCode, 21);
    assert.deepEqual(problems(result), ["selected-reviewer-not-admitted"]);
  },

  "U6 --expect-version equal, older and newer": () => {
    const bins = fakePath({ claude: "ok" });
    const equal = doctor({ expectVersion: packageVersion }, bins.dir);
    assert.equal(equal.exitCode, 0, JSON.stringify(equal.result.problems));
    assert.deepEqual(equal.result.expectedVersion, { value: packageVersion, matches: true });
    for (const other of ["0.1.3", "99.0.0"]) {
      const mismatch = doctor({ expectVersion: other }, bins.dir);
      assert.equal(mismatch.exitCode, 21, other);
      assert.deepEqual(problems(mismatch.result), ["version-mismatch"], other);
      assert.deepEqual(mismatch.result.expectedVersion, { value: other, matches: false });
    }
    const unstated = doctor({}, bins.dir);
    assert.equal(unstated.result.expectedVersion, null, "no expected version is required");
    assert.equal(unstated.result.tortureVersion, packageVersion, "tortureVersion is the package version");
  },

  "U7 node and git versions": () => {
    const old = doctor({}, fakePath({ claude: "ok", git: "old" }).dir);
    assert.deepEqual(problems(old.result), ["git-unsupported"]);
    assert.equal(old.result.git.version, "2.30.0");
    assert.equal(old.result.git.required, ">=2.42");
    const missing = doctor({}, fakePath({ claude: "ok", git: "none" }).dir);
    assert.deepEqual(problems(missing.result), ["git-unavailable"]);
    assert.equal(missing.result.git.version, null);
    const bins = fakePath({ claude: "ok" });
    for (const [version, supported] of [["v24.0.0", true], ["v24.21.0", true], ["v26.1.0", true], ["v22.19.0", true], ["v22.24.0", true], ["v22.18.0", false], ["v22.17.1", false], ["v20.20.0", false], ["v23.11.0", false], ["v25.0.0", false], ["v27.0.0", false]] as const) {
      const outcome = doctor({}, bins.dir, { nodeVersion: version });
      assert.equal(outcome.result.node.supported, supported, version);
      assert.equal(outcome.result.node.version, version);
      assert.deepEqual(problems(outcome.result), supported ? [] : ["node-unsupported"], version);
    }
    const engines = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { engines: { node: string } }).engines.node;
    assert.equal(doctor({}, bins.dir).result.node.required, engines, "the Node requirement is package.json's engines field");
  },

  "U8 invalid artifact root and temp parent": () => {
    const bins = fakePath({ claude: "ok" });
    const homeDir = home();
    const relative = doctor({}, bins.dir, { env: { PATH: bins.dir, HOME: homeDir, TORTURE_HOME: "relative/home" }, readHome: () => homeDir });
    assert.deepEqual(problems(relative.result), ["artifact-root-invalid"]);
    assert.equal(relative.result.locations.artifactRoot.ok, false);
    const configured = doctor({}, bins.dir, { env: { PATH: bins.dir, HOME: homeDir, TORTURE_HOME: path.join(work, "configured-home") }, readHome: () => homeDir });
    assert.equal(configured.result.locations.artifactRoot.path, path.join(work, "configured-home", "runs"));
    assert.equal(configured.result.locations.artifactRoot.ok, true, "a missing root under a writable ancestor is ok");
    assert.equal(configured.result.locations.artifactRoot.exists, false);
    const temp = doctor({}, bins.dir, { tempParent: path.join(work, "no-such-temp-parent") });
    assert.deepEqual(problems(temp.result), ["temp-parent-invalid"]);
    assert.equal(temp.result.locations.tempParent.ok, false);
  },

  "U10 the limits text is present on ready and not-ready results": () => {
    const ready = doctor({}, fakePath({ claude: "ok" }).dir);
    const notReady = doctor({}, fakePath({}).dir);
    assert.equal(ready.result.ready, true);
    assert.equal(notReady.result.ready, false);
    for (const outcome of [ready, notReady]) {
      assert.ok(outcome.result.limits.includes(R4_LIMIT), "invocation features are stated as not preflighted");
      assert.ok(outcome.result.limits.includes("No critic was invoked."));
      assert.ok(outcome.result.limits.includes("Model identity is not attested."));
    }
    assert.deepEqual(ready.result.limits, notReady.result.limits, "the limits are fixed text");
  },

  "U12 flag validation mirrors run: malformed values exit 64 before any probe": () => {
    const bins = fakePath({ claude: "ok", codex: "ok" });
    const env = { ...process.env, PATH: bins.dir };
    for (const args of [
      ["--reviewer"],
      ["--reviewer", ""],
      ["--reviewer", "--expect-version"],
      ["--reviewer", "-x"],
      ["--expect-version"],
      ["--expect-version", ""],
      ["--expect-version", "--reviewer"],
      ["--expect-version", "not-a-version"],
      ["--expect-version", "1.2"],
      ["--reviewer", "claude", "--reviewer", "codex"],
      ["--prepare-only"],
      ["--unknown"]
    ]) {
      const result = runCli(args, env);
      assert.equal(result.status, 64, `${JSON.stringify(args)} is a usage error: ${result.stdout}${result.stderr}`);
      assert.equal(result.stdout, "", `${JSON.stringify(args)}: a usage error prints no result`);
      assert.deepEqual(bins.logged(), [], `${JSON.stringify(args)}: no probe ran`);
    }
    const unknown = runCli(["--reviewer", "no-such-runtime"], env);
    assert.equal(unknown.status, 21, `a well-formed unknown name is probed, not a usage error: ${unknown.stderr}`);
    const json = JSON.parse(unknown.stdout) as DoctorResult;
    assert.ok(problems(json).includes("selected-reviewer-not-admitted"), JSON.stringify(json.problems));
    assert.deepEqual(json.reviewerRuntimes.map((probe) => probe.runtime), ["no-such-runtime"]);
    assert.deepEqual(bins.logged(), [], "no other runtime is probed");
    assert.match(JSON.stringify(json.problems), /unknown reviewer runtime: no-such-runtime; the bundled runtimes are claude, codex/);
    const help = runCli(["--help"], env);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /torture doctor/);
    assert.match(help.stdout, /\[--json\]/);
  },

  "U12b --json is accepted once and changes nothing": () => {
    const bins = fakePath({ claude: "ok", codex: "ok" });
    const env = { ...process.env, PATH: bins.dir };
    const plain = runCli(["--reviewer", "claude"], env);
    for (const args of [["--json", "--reviewer", "claude"], ["--reviewer", "claude", "--json"]]) {
      const flagged = runCli(args, env);
      assert.equal(flagged.status, plain.status, JSON.stringify(args));
      assert.deepEqual(JSON.parse(flagged.stdout), JSON.parse(plain.stdout), `${JSON.stringify(args)} gives the same result`);
    }
    const repeated = runCli(["--json", "--json"], env);
    assert.equal(repeated.status, 64);
    assert.equal(repeated.stdout, "");
    assert.match(repeated.stderr, /--json may be given once/);
  },

  "U13 installed and admitted are explicit, sorted and distinct": () => {
    const scenarios: Array<{ label: string; spec: { claude?: ReviewerState; codex?: ReviewerState }; reviewer?: string; installed: string[]; admitted: string[] }> = [
      { label: "logged out", spec: { claude: "logged-out", codex: "ok" }, installed: ["claude", "codex"], admitted: ["codex"] },
      { label: "version fails", spec: { claude: "ok", codex: "version-fails" }, installed: ["claude", "codex"], admitted: ["claude"] },
      { label: "auth unknown", spec: { codex: "unknown-auth" }, installed: ["codex"], admitted: ["codex"] },
      { label: "absent", spec: { codex: "ok" }, installed: ["codex"], admitted: ["codex"] },
      { label: "unknown name", spec: { claude: "ok", codex: "ok" }, reviewer: "no-such-runtime", installed: [], admitted: [] }
    ];
    for (const scenario of scenarios) {
      const bins = fakePath(scenario.spec);
      const { result } = doctor(scenario.reviewer === undefined ? {} : { reviewer: scenario.reviewer }, bins.dir);
      assert.deepEqual(result.installedReviewerRuntimes, scenario.installed, `${scenario.label}: installed`);
      assert.deepEqual(result.admittedReviewerRuntimes, scenario.admitted, `${scenario.label}: admitted`);
      for (const name of result.admittedReviewerRuntimes) {
        assert.ok(result.installedReviewerRuntimes.includes(name), `${scenario.label}: admitted ${name} is installed`);
      }
      // The explicit lists are the stated derivation from each probe: a
      // binary was found, and the probe admitted the runtime.
      assert.deepEqual(result.installedReviewerRuntimes, result.reviewerRuntimes.filter((probe) => probe.binaryPath !== null).map((probe) => probe.runtime).sort(), `${scenario.label}: installed means a binary was found`);
      assert.deepEqual(result.admittedReviewerRuntimes, result.reviewerRuntimes.filter((probe) => probe.admitted).map((probe) => probe.runtime).sort(), `${scenario.label}: admitted means the probe admitted it`);
    }
  },

  "U15 the bundled runtime list is the factory's single registry, sorted": () => {
    const names = resolveModule.BUNDLED_REVIEWER_RUNTIMES;
    assert.ok(Array.isArray(names), "resolve.ts exports BUNDLED_REVIEWER_RUNTIMES");
    assert.deepEqual([...names], [...names].sort(), "the list is sorted by name and carries no preference");
    const factory = resolveModule.createRuntimeFactory("");
    for (const name of names) assert.equal(factory(name).name, name, `${name} is constructible`);
    assert.throws(() => factory("no-such-runtime"), /unknown reviewer runtime/);
    const bins = fakePath({});
    assert.deepEqual(doctor({}, bins.dir).result.reviewerRuntimes.map((probe) => probe.runtime), [...names], "doctor probes exactly the registered runtimes");
  },

  "the result names the command and its exit code": () => {
    const bins = fakePath({ claude: "ok" });
    const env = { ...process.env, PATH: bins.dir, HOME: home(), TORTURE_HOME: path.join(work, "cli-home") };
    const ran = runCli([], env);
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    const json = JSON.parse(ran.stdout) as DoctorResult;
    assert.equal(json.command, "doctor");
    assert.equal(json.exitCode, 0);
    assert.equal(json.ready, true);
    assert.equal(json.tortureVersion, packageVersion);
  }
};

let failures = 0;
try {
  for (const [name, body] of Object.entries(cases)) {
    try {
      body();
      console.log(`ok   ${name}`);
    } catch (error) {
      failures += 1;
      const message = (error as Error).message.split("\n").slice(0, 6).map((line) => line.slice(0, 160));
      console.log(`FAIL ${name}\n     ${message.join("\n     ")}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`doctor: ${failures} FAILED`);
  process.exitCode = 1;
} else {
  console.log("doctor: PASS");
}
