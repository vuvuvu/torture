#!/usr/bin/env node
// Installed-consumer regression: pack the real publishable tarball, install
// it into a temporary consumer with install scripts disabled, and execute
// the installed bin outside this checkout. Zero model calls: --help plus a
// --prepare-only cycle against a temporary committed Git repository, proving
// package.json, prompt, and judgment-schema asset resolution from the
// emitted dist/ layout (src/run.ts resolves all three via ../ from its own
// module URL).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface PackReportEntry {
  filename: string;
  files: { path: string }[];
}

function packReportEntries(report: unknown): PackReportEntry[] {
  if (Array.isArray(report)) return report as PackReportEntry[];
  if (report !== null && typeof report === "object") return Object.values(report) as PackReportEntry[];
  return [];
}

function runCommand(command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): CommandResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    timeout: 180000,
    env: options.env ?? process.env
  });
  assert.equal(result.error, undefined, `${command} ${args.join(" ")} failed to spawn: ${String(result.error)}`);
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function suppliedTarball(args: string[]): string | undefined {
  if (args.length === 0) return undefined;
  assert.equal(args.length, 2, "usage: installed-package-check.ts [--tarball /absolute/or/relative/package.tgz]");
  assert.equal(args[0], "--tarball", "only --tarball is supported");
  const tarball = args[1];
  assert.ok(tarball, "--tarball requires a path");
  return path.resolve(tarball);
}

function tarballEntries(tarballPath: string): string[] {
  const listing = runCommand("tar", ["-tzf", tarballPath], { cwd: root });
  assert.equal(listing.status, 0, `could not inspect ${tarballPath}: ${listing.stderr}`);
  return listing.stdout
    .split("\n")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.replace(/^\.\//, "").replace(/^package\//, "").replace(/\/$/, ""));
}

function buildCommittedRepo(dir: string): { base: string; candidate: string } {
  const git = (args: string[]): string => {
    const result = runCommand("git", args, { cwd: dir });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(["init", "-q"]);
  writeFileSync(path.join(dir, "a.txt"), "line1\nline2\nline3\n");
  git(["add", "a.txt"]);
  git(["-c", "user.email=torture@installed", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base"]);
  const base = git(["rev-parse", "HEAD"]);
  writeFileSync(path.join(dir, "a.txt"), "line1\nline2 changed\nline3\n");
  writeFileSync(path.join(dir, "b.txt"), "new file\n");
  git(["add", "a.txt", "b.txt"]);
  git(["-c", "user.email=torture@installed", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "candidate"]);
  const candidate = git(["rev-parse", "HEAD"]);
  return { base, candidate };
}

const work = mkdtempSync(path.join(tmpdir(), "torture-installed-"));
try {
  const rootPackage = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    name?: string;
    bin?: Record<string, string>;
  };
  assert.equal(rootPackage.name, "torture", "package name must be torture");
  assert.equal(rootPackage.bin?.torture, "dist/cli.js", "bin must map torture to dist/cli.js");

  // The consumer gate must not depend on the caller's npm cache ownership or
  // configuration. The local tarball installs offline into this private cache.
  const npmEnv = { ...process.env, npm_config_cache: path.join(work, "npm-cache") };

  // 1. By default, pack through the real packaging path. A release workflow
  // can instead supply the exact retained tarball that it intends to publish.
  const supplied = suppliedTarball(process.argv.slice(2));
  let tarballPath: string;
  let entries: string[];
  if (supplied) {
    assert.ok(existsSync(supplied), `supplied tarball does not exist: ${supplied}`);
    assert.ok(path.basename(supplied).startsWith("torture-"), `tarball filename must carry the package name: ${supplied}`);
    assert.ok(supplied.endsWith(".tgz"), `supplied package must be a .tgz: ${supplied}`);
    tarballPath = supplied;
    entries = tarballEntries(supplied);
  } else {
    const pack = runCommand("npm", ["pack", "--json", "--pack-destination", work], { cwd: root, env: npmEnv });
    assert.equal(pack.status, 0, `npm pack failed: ${pack.stderr}`);
    const packReport = packReportEntries(JSON.parse(pack.stdout));
    assert.equal(packReport.length, 1, "npm pack must report one tarball");
    const packed = packReport[0];
    assert.ok(packed, "npm pack must report one tarball");
    assert.ok(packed.filename.startsWith("torture-"), `tarball filename must carry the package name: ${packed.filename}`);
    tarballPath = path.join(work, packed.filename);
    entries = packed.files.map((file) => file.path);
  }

  // 2. The tarball must carry the bin target, the runtime assets that
  // dist/run.ts resolves relative to itself (../package.json, ../prompts,
  // ../schemas), and the public metadata files. package/package.json is
  // always included by npm; README.md and LICENSE are asserted so a future
  // files-array regression cannot silently drop them.
  for (const required of ["dist/cli.js", "prompts/critic.md", "schemas/judgment.schema.json", "skills/torture/SKILL.md", "skills/torture/scripts/prepare-review.mjs", "skills/torture/references/intent-preparation.md", "skills/torture/references/results-and-follow-up.md", "package.json", "README.md", "LICENSE"]) {
    assert.ok(entries.includes(required), `tarball must include ${required}`);
  }

  // The npm package ships the consumer skill and runtime assets. Maintainer
  // files, source, fixtures, tests, and governance documents stay out.
  const forbiddenFiles = new Set(["check.ts", "AGENTS.md"]);
  const forbiddenPrefixes = ["src/", "fixtures/", "tests/", "scripts/", "docs/adr/", "docs/proposals/", "docs/maintainer/"];
  for (const entry of entries) {
    assert.ok(!forbiddenFiles.has(entry), `tarball must not include ${entry}`);
    for (const prefix of forbiddenPrefixes) {
      assert.ok(!entry.startsWith(prefix), `tarball must not include ${prefix}* (found ${entry})`);
    }
  }

  // 3. Install into a temporary consumer with install scripts disabled.
  const consumerDir = path.join(work, "consumer");
  mkdirSync(consumerDir);
  writeFileSync(
    path.join(consumerDir, "package.json"),
    `${JSON.stringify({ name: "torture-consumer", version: "0.0.0", private: true }, null, 2)}\n`
  );
  const install = runCommand(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--offline", tarballPath],
    { cwd: consumerDir, env: npmEnv }
  );
  assert.equal(install.status, 0, `consumer install failed: ${install.stderr}`);

  const installedBin = path.join(consumerDir, "node_modules", ".bin", "torture");
  const installedPackage = path.join(consumerDir, "node_modules", "torture");
  assert.ok(existsSync(installedBin), "installed consumer must expose the torture bin");

  // 4. The installed bin executes outside the checkout. This proves the
  // emitted JavaScript loads (rewritten imports) and the shebang wiring
  // works; a raw .ts bin dies here with
  // ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING.
  const help = runCommand(installedBin, ["--help"], { cwd: consumerDir });
  assert.equal(help.status, 0, `installed --help failed: ${help.stderr}`);
  assert.ok(help.stderr.includes("one bounded review cycle"), "installed --help must print usage");
  assert.ok(help.stderr.includes("torture run"), "installed --help must use the torture command name");

  const expectedVersion = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
  const skillText = readFileSync(path.join(installedPackage, "skills", "torture", "SKILL.md"), "utf8");
  const skillVersion = /^skillVersion:\s*["']?([^"'\s]+)["']?\s*$/m.exec(skillText)?.[1];
  assert.equal(skillVersion, expectedVersion, "installed skillVersion must match package version");
  const version = runCommand(installedBin, ["--version"], { cwd: consumerDir });
  assert.equal(version.status, 0, `installed --version failed: ${version.stderr}`);
  assert.equal(version.stdout.trim(), expectedVersion, "installed --version must print the package version");

  // 5. Runtime assets must be reachable at exactly the paths dist/run.js
  // derives: ../prompts/critic.md and ../schemas/judgment.schema.json.
  const prompt = readFileSync(path.join(installedPackage, "prompts", "critic.md"), "utf8");
  assert.ok(prompt.length > 0, "installed critic prompt must be non-empty");
  const schema = JSON.parse(readFileSync(path.join(installedPackage, "schemas", "judgment.schema.json"), "utf8")) as {
    properties?: { packetSha256?: unknown };
  };
  assert.ok(schema.properties?.packetSha256 !== undefined, "installed judgment schema must bind packetSha256");

  // 6. Zero-model prepare-only cycle from the installed artifact against a
  // temporary committed Git repository. Exit 0 with prepared=true requires
  // the emitted layout to resolve ../package.json (receipt provenance reads
  // the version before any artifact is written) and the packet to be
  // assembled, written, and re-validated on disk.
  const subjectDir = path.join(work, "subject");
  mkdirSync(subjectDir);
  const { base, candidate } = buildCommittedRepo(subjectDir);
  const intentPath = path.join(work, "intent.json");
  writeFileSync(
    intentPath,
    `${JSON.stringify(
      {
        intentVersion: "2",
        repo: subjectDir,
        base,
        candidate,
        mission: "Change line 2 and add b.txt.",
        acceptanceCriteria: ["a.txt line 2 changed", "b.txt exists"],
        intentSource: "harness",
        workerClaims: ["Changed a.txt line 2", "Added b.txt"],
        checks: [{ command: "cat a.txt" }],
        supportingFiles: [{ path: "b.txt" }],
        knownRisks: [],
        omittedEvidence: []
      },
      null,
      2
    )}\n`
  );
  const runsDir = path.join(work, "runs");
  const prepare = runCommand(
    installedBin,
    ["run", "--intent", intentPath, "--prepare-only", "--out", runsDir],
    { cwd: consumerDir }
  );
  assert.equal(prepare.status, 0, `installed prepare-only failed: ${prepare.stdout}${prepare.stderr}`);
  const outcome = JSON.parse(prepare.stdout) as { prepared?: boolean; packetPath?: string };
  assert.equal(outcome.prepared, true, "installed prepare-only must report prepared");
  assert.ok(typeof outcome.packetPath === "string" && outcome.packetPath.length > 0, "packetPath must be reported");
  const packet = JSON.parse(readFileSync(outcome.packetPath as string, "utf8")) as { packetSha256?: string; packageType?: string };
  assert.equal(typeof packet.packetSha256, "string", "written packet must be readable and bound");
  assert.equal(packet.packageType, "torture-packet", "serialized packet identity must be torture-packet");

  // 7. Without --out the installed bin resolves the durable default root
  // ($TORTURE_HOME/runs, else ~/.torture/runs), not the consumer's working
  // directory.
  const consumerEntries = readdirSync(consumerDir).sort();
  const tortureHome = path.join(work, "torture-home");
  const fakeHome = path.join(work, "home");
  mkdirSync(fakeHome);
  const defaultRoots: Array<[NodeJS.ProcessEnv, string]> = [
    [{ ...process.env, TORTURE_HOME: tortureHome }, path.join(tortureHome, "runs")],
    [{ ...process.env, TORTURE_HOME: "", HOME: fakeHome, USERPROFILE: fakeHome }, path.join(fakeHome, ".torture", "runs")]
  ];
  let prepareOnlyResult = "";
  for (const [env, expectedRoot] of defaultRoots) {
    const defaulted = runCommand(installedBin, ["run", "--intent", intentPath, "--prepare-only"], { cwd: consumerDir, env });
    assert.equal(defaulted.status, 0, `installed default-root prepare-only failed: ${defaulted.stdout}${defaulted.stderr}`);
    const defaultedOutcome = JSON.parse(defaulted.stdout) as { packetPath?: string };
    assert.equal(path.dirname(path.dirname(defaultedOutcome.packetPath as string)), expectedRoot, "installed default artifact root must not depend on the working directory");
    assert.ok(existsSync(defaultedOutcome.packetPath as string), "installed default-root packet must exist");
    prepareOnlyResult = defaulted.stdout;
  }
  assert.deepEqual(readdirSync(consumerDir).sort(), consumerEntries, "installed run without --out must not write to the working directory");

  // 8. Subject preparation through the installed public command, through
  // the bundled skill script inside the installed package, and through a
  // skill directory copied out of the package (the documented install),
  // which reaches the installed executable on PATH.
  const prepareParent = path.join(work, "prepare-parent");
  mkdirSync(prepareParent);
  const prepareArgs = ["--source", subjectDir, "--base", base, "--candidate", candidate, "--temp-parent", prepareParent];
  const copiedSkill = path.join(work, "agent-skills", "torture");
  mkdirSync(path.dirname(copiedSkill));
  cpSync(path.join(installedPackage, "skills", "torture"), copiedSkill, { recursive: true });
  const binPath = { ...process.env, PATH: `${path.dirname(installedBin)}${path.delimiter}${process.env.PATH ?? ""}` };
  const preparations: Array<[string, CommandResult]> = [
    ["installed prepare-subject", runCommand(installedBin, ["prepare-subject", ...prepareArgs], { cwd: consumerDir })],
    ["installed skill script", runCommand(process.execPath, [path.join(installedPackage, "skills", "torture", "scripts", "prepare-review.mjs"), ...prepareArgs], { cwd: consumerDir })],
    ["copied-out skill script", runCommand(process.execPath, [path.join(copiedSkill, "scripts", "prepare-review.mjs"), ...prepareArgs], { cwd: consumerDir, env: binPath })]
  ];
  const sourceStatus = (): string => {
    const status = runCommand("git", ["status", "--porcelain", "--untracked-files=all", "--ignored"], { cwd: subjectDir });
    const head = runCommand("git", ["rev-parse", "HEAD"], { cwd: subjectDir });
    return `${head.stdout}${status.stdout}`;
  };
  const sourceBefore = sourceStatus();
  for (const [label, prepared] of preparations) {
    assert.equal(prepared.status, 0, `${label} failed: ${prepared.stdout}${prepared.stderr}`);
    const preparation = JSON.parse(prepared.stdout) as { prepared?: boolean; candidate?: string; kernelVersion?: string; ownership?: { marker?: string } };
    assert.equal(preparation.prepared, true, `${label} must prepare the subject`);
    assert.equal(preparation.candidate, candidate, `${label} must check out the candidate`);
    assert.equal(preparation.kernelVersion, expectedVersion, `${label} must name the installed kernel`);
    assert.ok(existsSync(preparation.ownership?.marker ?? ""), `${label} must write the ownership marker`);
  }
  const usage = runCommand(installedBin, ["prepare-subject"], { cwd: consumerDir });
  assert.equal(usage.status, 64, "installed prepare-subject usage error must exit 64");

  // 9. The lifecycle handoff through the installed command, on a
  // critic-free path: a prepare-only run hands off as packet-only, no
  // review occurred, incomplete.
  const runResultPath = path.join(work, "prepare-only-result.json");
  writeFileSync(runResultPath, prepareOnlyResult);
  const handedOff = runCommand(installedBin, ["handoff", "--scope", "accepted", "--run-result", runResultPath], { cwd: consumerDir });
  assert.equal(handedOff.status, 21, `installed handoff of a prepare-only run must be incomplete: ${handedOff.stdout}${handedOff.stderr}`);
  const handoffResult = JSON.parse(handedOff.stdout) as { verification?: { state?: string }; review?: { occurred?: unknown }; kernelVersion?: string };
  assert.equal(handoffResult.verification?.state, "packet-only", "installed handoff must report packet-only");
  assert.equal(handoffResult.review?.occurred, false, "installed handoff must say no review occurred");
  assert.equal(handoffResult.kernelVersion, expectedVersion, "installed handoff must name the installed kernel");
  assert.equal(runCommand(installedBin, ["handoff"], { cwd: consumerDir }).status, 64, "installed handoff usage error must exit 64");

  // 10. A real cleanup through the installed command: the installed
  // prepare-subject result from step 8, written to a file, removes exactly
  // that subject and leaves the source unchanged.
  const installedPreparation = preparations[0]?.[1].stdout ?? "";
  const preparedRoot = (JSON.parse(installedPreparation) as { ownership?: { root?: string } }).ownership?.root ?? "";
  assert.ok(existsSync(preparedRoot), "the installed preparation's subject must exist before cleanup");
  const preparationPath = path.join(work, "installed-preparation.json");
  writeFileSync(preparationPath, installedPreparation);
  const cleaned = runCommand(installedBin, ["cleanup-subject", "--preparation", preparationPath], { cwd: consumerDir, env: { ...process.env, TORTURE_HOME: tortureHome } });
  assert.equal(cleaned.status, 0, `installed cleanup-subject failed: ${cleaned.stdout}${cleaned.stderr}`);
  assert.equal((JSON.parse(cleaned.stdout) as { cleanup?: string }).cleanup, "removed", "installed cleanup-subject must report removed");
  assert.equal(existsSync(preparedRoot), false, "installed cleanup-subject must remove the subject root");
  assert.equal(sourceStatus(), sourceBefore, "installed cleanup-subject must leave the source unchanged");
  assert.equal(runCommand(installedBin, ["cleanup-subject"], { cwd: consumerDir }).status, 64, "installed cleanup-subject usage error must exit 64");
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log("installed-package scenario: PASS (pack, offline install --ignore-scripts, installed --help/--version, prepare-only asset resolution, default artifact root, prepare-subject via bin, packaged and copied-out skill script, handoff via bin, cleanup-subject via bin)");
