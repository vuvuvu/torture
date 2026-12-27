#!/usr/bin/env node
// Installed-consumer regression: pack the real publishable tarball, install
// it into a temporary consumer with install scripts disabled, and execute
// the installed bin outside this checkout. Zero model calls: installed
// commands exercise readiness, packet preparation, verification, handoff and
// cleanup. A --prepare-only cycle proves the emitted modules and package
// version load and packet preparation works. Prompt and judgment-schema
// assets are inspected separately below; prepare-only skips their admission.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

// Only literal doctor/review command templates in shipped Markdown. Versioned
// prose, schema examples and compatibility tests elsewhere are not instructions.
function assertSkillVersionCommands(text: string, label: string): number {
  let count = 0;
  const commands = text.replace(/\\\r?\n[ \t]*/g, " ").matchAll(/\btorture[ \t]+(?:doctor|review)\b[^`\r\n]*/g);
  for (const [command] of commands) {
    if (!command.includes("--expect-version")) continue;
    const values = [...command.matchAll(/--expect-version(?:[ \t]+|=)(\S+)/g)];
    assert.ok(values.length > 0, `${label}: --expect-version needs <skillVersion>`);
    for (const value of values) {
      assert.equal(value[1], "<skillVersion>", `${label}: operational --expect-version must use <skillVersion>, not a version literal or another source`);
      count += 1;
    }
  }
  return count;
}

// Links a consumer follows from installed Markdown. Fenced code is skipped,
// external URLs are allowed, and the mutable main branch is not an
// onboarding dependency: every relative link and heading anchor must
// resolve inside `confineTo` in the installed package.
const MUTABLE_MAIN = /github\.com\/vuvuvu\/torture\/(?:blob|tree|raw)\/main\//;

function withoutFences(text: string): string {
  return text.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, "");
}

function headingSlugs(text: string): Set<string> {
  const slugs = new Set<string>();
  for (const match of withoutFences(text).matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)) {
    slugs.add((match[1] ?? "").trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-"));
  }
  return slugs;
}

function assertPackagedLinks(packageRoot: string, relativeFile: string, text: string, confineTo: string): number {
  const file = path.join(packageRoot, relativeFile);
  assert.ok(!MUTABLE_MAIN.test(text), `${relativeFile}: onboarding text must not depend on the mutable main branch`);
  let count = 0;
  for (const match of withoutFences(text).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = match[1] ?? "";
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const hash = target.indexOf("#");
    const linkPath = hash === -1 ? target : target.slice(0, hash);
    const anchor = hash === -1 ? "" : target.slice(hash + 1);
    const resolved = linkPath === "" ? file : path.resolve(path.dirname(file), decodeURIComponent(linkPath));
    const inside = path.relative(confineTo, resolved);
    assert.ok(!inside.startsWith("..") && !path.isAbsolute(inside), `${relativeFile}: link ${target} leaves ${path.relative(packageRoot, confineTo) || "the package"}`);
    assert.ok(existsSync(resolved), `${relativeFile}: link ${target} does not resolve in the installed package`);
    if (anchor.length > 0) {
      assert.ok(headingSlugs(readFileSync(resolved, "utf8")).has(anchor), `${relativeFile}: link ${target} names a missing heading`);
    }
    count += 1;
  }
  return count;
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

// Every path under dir with its symlink target or base64 contents, so two
// directories compare equal only when their structure and bytes match.
function tree(dir: string): string[] {
  const entries: string[] = [];
  const walk = (current: string, relative: string): void => {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) entries.push(`${relative} -> ${readlinkSync(current)}`);
    else if (stat.isDirectory()) {
      entries.push(`${relative}/`);
      for (const name of readdirSync(current).sort()) walk(path.join(current, name), relative === "" ? name : `${relative}/${name}`);
    } else entries.push(`${relative} ${readFileSync(current).toString("base64")}`);
  };
  walk(dir, "");
  return entries;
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
  const environmentReference = "skills/torture/references/environment-and-diagnostics.md";
  for (const required of ["dist/cli.js", "prompts/critic.md", "schemas/judgment.schema.json", "cloud/setup.sh", "docs/glossary.md", "skills/torture/SKILL.md", "skills/torture/scripts/prepare-review.mjs", "skills/torture/scripts/inspect-review.mjs", "skills/torture/references/intent-preparation.md", "skills/torture/references/results-and-follow-up.md", "skills/torture/references/evidence-guide.md", environmentReference, "package.json", "README.md", "LICENSE"]) {
    assert.ok(entries.includes(required), `tarball must include ${required}`);
  }

  // The npm package ships the consumer skill and runtime assets. Maintainer
  // files, source, fixtures, tests, and governance documents stay out. The
  // glossary is the one page under docs/ that ships.
  const forbiddenFiles = new Set(["check.ts", "AGENTS.md"]);
  const forbiddenPrefixes = ["src/", "fixtures/", "tests/", "scripts/", "docs/adr/", "docs/proposals/", "docs/maintainer/"];
  assert.deepEqual(entries.filter((entry) => entry.startsWith("docs/")), ["docs/glossary.md"], "only the glossary ships from docs/");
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
  assert.deepEqual(
    readFileSync(path.join(installedPackage, environmentReference)),
    readFileSync(path.join(root, environmentReference)),
    "installed environment and diagnostics reference must preserve the candidate bytes"
  );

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
  assert.ok(skillVersion, "installed skill must declare its expected version");

  // The packaged cloud setup, run from the install with its own HOME and bin
  // directory: a working launcher, an exact skill copy, safe to repeat, and
  // no replacement of a launcher it did not write.
  const cloudHome = path.join(work, "cloud-home");
  const cloudBin = path.join(work, "cloud-bin");
  mkdirSync(cloudHome);
  mkdirSync(cloudBin);
  const cloudEnv = { ...process.env, HOME: cloudHome, TORTURE_BIN_DIR: cloudBin, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}` };
  const cloudSetup = () => runCommand("bash", [path.join(installedPackage, "cloud", "setup.sh")], { cwd: work, env: cloudEnv });
  const cloudLauncher = path.join(cloudBin, "torture");
  for (const attempt of ["first", "repeated"]) {
    const setup = cloudSetup();
    assert.equal(setup.status, 0, `${attempt} cloud setup failed: ${setup.stderr}`);
    const launched = runCommand(cloudLauncher, ["--version"], { cwd: work, env: cloudEnv });
    assert.equal(launched.stdout.trim(), expectedVersion, `${attempt} cloud launcher must run the installed CLI: ${launched.stderr}`);
    assert.equal(readFileSync(path.join(cloudHome, ".claude", "skills", "torture", "SKILL.md"), "utf8"), skillText, "cloud setup must copy the packaged skill");
  }
  writeFileSync(cloudLauncher, "someone else's torture\n");
  assert.notEqual(cloudSetup().status, 0, "cloud setup must refuse a launcher it did not write");
  assert.equal(readFileSync(cloudLauncher, "utf8"), "someone else's torture\n", "a foreign launcher must be left alone");

  // Setup and doctor each state the Node policy, and must agree on it. A
  // stand-in `node` reports a version and otherwise runs this Node. A host may
  // hold a supported Node in /opt, which setup may use instead of a refused one.
  const { runDoctor } = await import(pathToFileURL(path.join(installedPackage, "dist", "doctor.js")).href) as typeof import("../src/doctor.ts");
  const standIn = (dir: string, version: string): string => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "node"), `#!/bin/sh\n[ "$*" = --version ] && { echo ${version}; exit 0; }\nexec '${process.execPath}' "$@"\n`);
    chmodSync(path.join(dir, "node"), 0o755);
    return dir;
  };
  const selectNode = (label: string, onPath: string, nvm: string[] = []): { chosen: string | undefined; pathDir: string; stderr: string } => {
    const home = path.join(work, `node-policy-${label}`);
    const pathDir = standIn(path.join(home, "path"), onPath);
    for (const version of nvm) standIn(path.join(home, ".nvm", "versions", "node", version, "bin"), version);
    const bin = path.join(home, "bin");
    mkdirSync(bin);
    const setup = runCommand("bash", [path.join(installedPackage, "cloud", "setup.sh")], { cwd: work, env: { HOME: home, TORTURE_BIN_DIR: bin, PATH: `${pathDir}:/usr/bin:/bin` } });
    const chosen = setup.status === 0 ? /^exec (\S+)\/node /m.exec(readFileSync(path.join(bin, "torture"), "utf8"))?.[1] : undefined;
    return { chosen, pathDir, stderr: setup.stderr };
  };
  const usesOpt = (chosen: string | undefined): boolean => /^\/opt\/node(22|24|26)\/bin$/.test(chosen ?? "");
  for (const [version, supported] of [["v20.20.0", false], ["v22.17.1", false], ["v22.18.0", false], ["v22.19.0", true], ["v22.24.0", true], ["v23.11.0", false], ["v24.0.0", true], ["v25.0.0", false], ["v26.0.0", true], ["v27.0.0", false]] as const) {
    const readiness = runDoctor({}, { env: { PATH: "/usr/bin:/bin", HOME: work }, readHome: () => work, tempParent: work, nodeVersion: version });
    assert.equal((readiness.result.node as { supported: boolean }).supported, supported, `doctor on Node ${version}`);
    const setup = selectNode(version, version);
    if (supported) assert.equal(setup.chosen, setup.pathDir, `cloud setup must use Node ${version} from PATH: ${setup.stderr}`);
    else assert.ok(setup.chosen === undefined ? setup.stderr.includes("needs Node 22 (22.19 or newer), 24 or 26") : usesOpt(setup.chosen), `cloud setup must not use Node ${version}: ${setup.chosen} ${setup.stderr}`);
  }
  // A refused Node on PATH falls back, to 24 or 26 before 22.
  for (const [nvm, expected] of [[["v22.19.0", "v24.0.0"], "v24.0.0"], [["v22.18.0", "v22.19.0"], "v22.19.0"]] as const) {
    const { chosen, stderr } = selectNode(`fallback-${expected}`, "v22.18.0", [...nvm]);
    assert.ok(chosen?.endsWith(`/.nvm/versions/node/${expected}/bin`) || usesOpt(chosen), `cloud setup must fall back to Node ${expected}: ${chosen} ${stderr}`);
  }

  const installedSkillDir = path.join(installedPackage, "skills", "torture");
  for (const relative of readdirSync(installedSkillDir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".md"))) {
    const text = readFileSync(path.join(installedSkillDir, relative), "utf8");
    assertSkillVersionCommands(text, relative);
  }
  assert.ok(assertSkillVersionCommands(readFileSync(path.join(installedPackage, environmentReference), "utf8"), environmentReference) > 0,
    "the diagnostics reference must include its skill-version readiness command");

  // Onboarding works from the tarball alone: every link in the shipped skill
  // stays inside the skill directory (so a copied-out skill keeps working),
  // and the README's setup sections link only to shipped files. The README's
  // "Further reading" section names source-repository guides by design.
  let skillLinks = 0;
  for (const relative of readdirSync(installedSkillDir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".md"))) {
    const shipped = path.join("skills", "torture", relative);
    skillLinks += assertPackagedLinks(installedPackage, shipped, readFileSync(path.join(installedPackage, shipped), "utf8"), installedSkillDir);
  }
  assert.ok(skillLinks > 0, "the shipped skill links its references");
  const readmeSetup = readFileSync(path.join(installedPackage, "README.md"), "utf8").split(/^## Further reading[ \t]*$/m)[0] ?? "";
  assert.ok(assertPackagedLinks(installedPackage, "README.md", readmeSetup, installedPackage) > 0, "the README setup links the shipped skill");
  assert.ok(readmeSetup.includes(`npm install --prefix "$TOOLING_DIR"`) && readmeSetup.includes(`cp -R "$TOOLING_DIR/node_modules/torture/skills/torture/." "$AGENT_SKILLS_DIR/torture/"`),
    "the shipped README carries the install and skill-copy commands");

  // The glossary ships for the README and for an agent reading the skill. Its
  // text links only to shipped files; its last section names the guides in the
  // source repository, and there every link must resolve too. A copied-out
  // skill cannot link out of its directory, so it gives the package path.
  const glossary = readFileSync(path.join(installedPackage, "docs", "glossary.md"), "utf8");
  assert.equal(glossary, readFileSync(path.join(root, "docs", "glossary.md"), "utf8"), "the installed glossary is the repository's");
  const glossaryParts = glossary.split(/^## Where the rules are written[ \t]*$/m);
  assert.equal(glossaryParts.length, 2, "the glossary keeps its source-repository links in one last section");
  // Anchors resolve against the whole page, so only the links are cut here.
  assert.ok(assertPackagedLinks(installedPackage, "docs/glossary.md", glossaryParts[0] ?? "", installedPackage) > 0, "the glossary links its own sections");
  assert.ok(assertPackagedLinks(root, "docs/glossary.md", glossary, root) > 0, "every glossary link resolves in the repository");
  assert.match(readmeSetup, /\]\(docs\/glossary\.md#reading-a-result\)/, "the README links the glossary where it explains results");
  assert.ok(readFileSync(path.join(installedSkillDir, "references", "results-and-follow-up.md"), "utf8").includes("`docs/glossary.md` in the installed `torture` package"),
    "the skill names the glossary by its package path");

  // The same link assertion on temporary files rejects each failure kind.
  const linkFixture = path.join(work, "link-fixture");
  mkdirSync(path.join(linkFixture, "skill", "references"), { recursive: true });
  writeFileSync(path.join(linkFixture, "skill", "references", "target.md"), "# Target\n\n## Doctor problems\n");
  writeFileSync(path.join(linkFixture, "outside.md"), "# Outside\n");
  const linkCase = (body: string): number => assertPackagedLinks(linkFixture, path.join("skill", "SKILL.md"), body, path.join(linkFixture, "skill"));
  assert.equal(linkCase("See [it](references/target.md#doctor-problems) and [web](https://nodejs.org).\n```sh\n[skip](missing.md)\n```\n"), 1);
  for (const [body, pattern] of [
    ["[gone](references/missing.md)", /does not resolve/],
    ["[anchor](references/target.md#no-such-heading)", /missing heading/],
    ["[escape](../outside.md)", /leaves/],
    ["[main](https://github.com/vuvuvu/torture/blob/main/docs/troubleshooting.md)", /mutable main/]
  ] as const) {
    assert.throws(() => linkCase(body), pattern);
  }

  // Exercise the same assertion on temporary instructions, including the
  // inline reference form that previously escaped the main-skill checks.
  const versionFixture = path.join(work, "version-command-fixture.md");
  for (const command of [
    "torture doctor --expect-version <skillVersion>",
    "torture review --current --reviewer <name> --input <file> --expect-version <skillVersion> --json",
    "torture doctor \\\n      --expect-version <skillVersion>"
  ]) {
    const text = `Historical release: 0.1.3. Compatibility schema: {"intentVersion":"2"}.\nRun \`${command}\` after substitution.\n`;
    writeFileSync(versionFixture, text);
    assert.equal(assertSkillVersionCommands(readFileSync(versionFixture, "utf8"), "valid fixture"), 1);
    writeFileSync(versionFixture, text.replace("<skillVersion>", expectedVersion));
    assert.throws(() => assertSkillVersionCommands(readFileSync(versionFixture, "utf8"), "drift fixture"), /operational --expect-version must use <skillVersion>/);
  }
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
  // The documented install, run as written: the same two shell commands,
  // with TOOLING_DIR the directory holding node_modules/torture.
  const copySkill = (skillsDir: string, toolingDir: string): void => {
    const copied = runCommand(
      "sh",
      ["-c", 'mkdir -p "$AGENT_SKILLS_DIR/torture" && cp -R "$TOOLING_DIR/node_modules/torture/skills/torture/." "$AGENT_SKILLS_DIR/torture/"'],
      { cwd: work, env: { ...process.env, AGENT_SKILLS_DIR: skillsDir, TOOLING_DIR: toolingDir } }
    );
    assert.equal(copied.status, 0, `skill copy failed: ${copied.stdout}${copied.stderr}`);
  };
  const shippedSkill = tree(path.join(installedPackage, "skills", "torture"));
  const agentSkills = path.join(work, "agent-skills");
  const copiedSkill = path.join(agentSkills, "torture");
  mkdirSync(agentSkills);
  copySkill(agentSkills, consumerDir);
  assert.deepEqual(tree(copiedSkill), shippedSkill, "a fresh skill copy must equal the shipped skill directory");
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

  // 11-17. One composed lifecycle through the installed public CLI, on
  // critic-free paths only. Route-bearing installed runs need a real critic
  // and are the live smoke test's job, never a fake reviewer's. A
  // marker-writing claude and codex sit first on PATH for every step except
  // step 13, so any reviewer execution is observable; the source has dirty
  // current work and is compared after every step.
  const fakeBin = path.join(work, "fake-reviewers");
  const criticMarker = path.join(work, "critic-ran");
  mkdirSync(fakeBin);
  for (const name of ["claude", "codex"]) {
    writeFileSync(path.join(fakeBin, name), `#!/bin/sh\nprintf ran >> '${criticMarker}'\n`, { mode: 0o755 });
  }
  const lifecycleHome = path.join(work, "lifecycle-home");
  const lifecycleEnv = { ...process.env, TORTURE_HOME: lifecycleHome, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` };
  const sourceGit = (dir: string, args: string[]): string => {
    const result = runCommand("git", args, { cwd: dir });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout;
  };
  const fingerprint = (dir: string): string => JSON.stringify({
    head: sourceGit(dir, ["rev-parse", "HEAD"]),
    branch: sourceGit(dir, ["symbolic-ref", "-q", "HEAD"]),
    refs: sourceGit(dir, ["for-each-ref"]),
    stash: sourceGit(dir, ["stash", "list"]),
    status: sourceGit(dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"]),
    index: readFileSync(path.join(dir, ".git", "index")).toString("base64"),
    files: tree(dir).filter((entry) => !entry.startsWith(".git/"))
  });
  const json = (result: CommandResult, label: string): Record<string, any> => {
    try {
      return JSON.parse(result.stdout) as Record<string, any>;
    } catch {
      assert.fail(`${label} must print a structured result (status ${result.status}): ${result.stdout}${result.stderr}`);
    }
  };
  const lifecycleSource = path.join(work, "lifecycle-source");
  mkdirSync(lifecycleSource);
  const lifecycleBase = buildCommittedRepo(lifecycleSource).candidate;
  writeFileSync(path.join(lifecycleSource, "a.txt"), "line1\nline2 changed again\nline3\n");
  writeFileSync(path.join(lifecycleSource, "c.txt"), "untracked current work\n");
  const lifecycleBefore = fingerprint(lifecycleSource);
  const installed = (args: string[], label: string, env: NodeJS.ProcessEnv = lifecycleEnv): { status: number | null; result: Record<string, any> } => {
    const ran = runCommand(installedBin, args, { cwd: consumerDir, env });
    const result = json(ran, label);
    assert.equal(fingerprint(lifecycleSource), lifecycleBefore, `${label} must leave the source unchanged`);
    assert.equal(existsSync(criticMarker), false, `${label} must invoke no reviewer`);
    return { status: ran.status, result };
  };

  // 11. Installed prepare-subject of current work; the complete result is
  // kept in a file outside the subject. The caller's scope gate, then
  // intent outside the subject whose only declared check needs node, the
  // one program step 13's reviewer-free PATH provides besides git.
  const lifecycleParent = path.join(work, "lifecycle-parent");
  mkdirSync(lifecycleParent);
  const prepared = installed(["prepare-subject", "--source", lifecycleSource, "--base", lifecycleBase, "--current", "--temp-parent", lifecycleParent], "installed lifecycle prepare-subject");
  assert.equal(prepared.status, 0, JSON.stringify(prepared.result));
  const lifecyclePreparation = prepared.result;
  assert.equal(lifecyclePreparation.prepared, true, "scope gate: the subject is prepared");
  assert.equal(lifecyclePreparation.base, lifecycleBase, "scope gate: the prepared base is the requested base");
  assert.equal(lifecyclePreparation.kernelVersion, expectedVersion);
  assert.equal(fingerprint(lifecycleSource), lifecycleBefore, "the scope gate must leave the source unchanged");
  const lifecyclePreparationPath = path.join(work, "lifecycle-preparation.json");
  writeFileSync(lifecyclePreparationPath, JSON.stringify(lifecyclePreparation));
  const lifecycleIntentPath = path.join(work, "lifecycle-intent.json");
  writeFileSync(lifecycleIntentPath, `${JSON.stringify({
    intentVersion: "2",
    repo: lifecyclePreparation.repo,
    base: lifecyclePreparation.base,
    candidate: lifecyclePreparation.candidate,
    mission: "Change line 2 again and add c.txt.",
    acceptanceCriteria: ["a.txt line 2 changed again", "c.txt exists"],
    intentSource: "verbatim-request",
    callerRequest: "Change line 2 again and add c.txt.",
    workerClaims: ["Changed a.txt line 2", "Added c.txt"],
    checks: [{ command: "node -e \"process.exit(0)\"" }],
    supportingFiles: [],
    knownRisks: [],
    omittedEvidence: [...(lifecyclePreparation.omittedEvidence as string[])]
  }, null, 2)}\n`);
  assert.equal(fingerprint(lifecycleSource), lifecycleBefore, "establishing intent must leave the source unchanged");

  // 12. Installed prepare-only on the prepared subject, handed off with the
  // preparation result: packet-only, no review occurred.
  const prepareOnlyRun = installed(["run", "--intent", lifecycleIntentPath, "--prepare-only"], "installed lifecycle prepare-only");
  assert.equal(prepareOnlyRun.status, 0, JSON.stringify(prepareOnlyRun.result));
  assert.equal(prepareOnlyRun.result.reviewerInvocation, "not-invoked");
  const lifecyclePacket = prepareOnlyRun.result.packetPath as string;
  assert.equal(path.dirname(path.dirname(lifecyclePacket)), path.join(lifecycleHome, "runs"), "the packet is in the lifecycle's default root");
  const prepareOnlyRunPath = path.join(work, "lifecycle-prepare-only-run.json");
  writeFileSync(prepareOnlyRunPath, JSON.stringify(prepareOnlyRun.result));
  const prepareOnlyHandoff = installed(["handoff", "--scope", "accepted", "--preparation", lifecyclePreparationPath, "--run-result", prepareOnlyRunPath], "installed lifecycle prepare-only handoff");
  assert.equal(prepareOnlyHandoff.status, 21);
  assert.equal(prepareOnlyHandoff.result.verification.state, "packet-only");
  assert.equal(prepareOnlyHandoff.result.review.occurred, false);
  assert.equal(prepareOnlyHandoff.result.review.route, null);
  assert.equal(prepareOnlyHandoff.result.preparation.continuity, "verified");
  assert.equal(prepareOnlyHandoff.result.lifecycle.state, "incomplete");

  // 13. Installed run, stopped before the critic: on a PATH holding only node
  // and git, the selected reviewer cannot be admitted, and TORTURE does not
  // fall back to another. A live run without --reviewer is a usage error:
  // TORTURE never chooses a reviewer. No packet, no receipt, no run
  // directory; the handoff reports no review, with the stop as its
  // blocker, and is incomplete.
  const reviewerFree = path.join(work, "reviewer-free-bin");
  mkdirSync(reviewerFree);
  symlinkSync(process.execPath, path.join(reviewerFree, "node"));
  const gitPath = runCommand("sh", ["-c", "command -v git"], { cwd: work }).stdout.trim();
  assert.ok(path.isAbsolute(gitPath), "git must be on PATH");
  symlinkSync(gitPath, path.join(reviewerFree, "git"));
  const runsBefore = readdirSync(path.join(lifecycleHome, "runs")).sort();
  let blockedRunPath = "";
  const unselected = runCommand(installedBin, ["run", "--intent", lifecycleIntentPath], { cwd: consumerDir, env: { ...process.env, TORTURE_HOME: lifecycleHome, PATH: reviewerFree } });
  assert.equal(unselected.status, 64, `installed live run without --reviewer must be a usage error: ${unselected.stdout}${unselected.stderr}`);
  assert.equal(unselected.stdout, "", "a usage error prints no run result");
  assert.equal(fingerprint(lifecycleSource), lifecycleBefore, "a usage error must leave the source unchanged");
  for (const reviewer of ["claude", "codex"]) {
    const blocked = installed(["run", "--intent", lifecycleIntentPath, "--reviewer", reviewer], `installed lifecycle run --reviewer ${reviewer}`, { ...process.env, TORTURE_HOME: lifecycleHome, PATH: reviewerFree });
    assert.equal(blocked.status, 21, JSON.stringify(blocked.result));
    assert.equal(blocked.result.route, null, "a stop before the critic derives no route");
    assert.equal(blocked.result.problem, "no-admitted-reviewer");
    assert.equal(blocked.result.reviewerInvocation, "not-invoked");
    assert.equal(blocked.result.packetPath, undefined, "a pre-critic stop writes no packet");
    assert.equal(blocked.result.receiptPath, undefined, "a pre-critic stop writes no receipt");
    blockedRunPath = path.join(work, "lifecycle-blocked-run.json");
    writeFileSync(blockedRunPath, JSON.stringify(blocked.result));
  }
  assert.deepEqual(readdirSync(path.join(lifecycleHome, "runs")).sort(), runsBefore, "a pre-critic stop creates no run directory");
  const blockedHandoff = installed(["handoff", "--scope", "accepted", "--preparation", lifecyclePreparationPath, "--run-result", blockedRunPath], "installed lifecycle BLOCKED handoff");
  assert.equal(blockedHandoff.status, 21);
  assert.equal(blockedHandoff.result.lifecycle.state, "incomplete");
  assert.equal(blockedHandoff.result.review.route, null);
  assert.equal(blockedHandoff.result.review.occurred, false);
  assert.equal(blockedHandoff.result.review.blocker.problem, "no-admitted-reviewer");
  assert.equal(blockedHandoff.result.invocation.state, "not-invoked");

  // 14. Installed verify: every frozen receipt re-derives through the
  // installed bin (the fixtures are read from the checkout, not shipped).
  // A receipt whose binding field subject.mission is tampered fails verify,
  // and the installed handoff keeps the route recorded before the tamper.
  const compat = path.join(root, "fixtures", "receipt-compat");
  let frozen = 0;
  for (const version of readdirSync(compat, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    for (const scenario of readdirSync(path.join(compat, version.name), { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      const dir = path.join(compat, version.name, scenario.name);
      const verified = installed(["verify", "--receipt", path.join(dir, "receipt.json"), "--packet", path.join(dir, "packet.json")], `installed verify ${version.name}/${scenario.name}`);
      assert.equal(verified.status, 0, `installed verify ${version.name}/${scenario.name}: ${JSON.stringify(verified.result.violations)}`);
      assert.equal(verified.result.verified, true);
      frozen += 1;
    }
  }
  assert.ok(frozen > 0, "frozen receipts were verified");
  const tamperDir = path.join(work, "tampered-receipt");
  mkdirSync(tamperDir);
  const frozenReceipt = JSON.parse(readFileSync(path.join(compat, "v1.4", "approved", "receipt.json"), "utf8")) as { route: string; subject: Record<string, unknown> };
  writeFileSync(path.join(tamperDir, "receipt.json"), JSON.stringify({ ...frozenReceipt, subject: { ...frozenReceipt.subject, mission: "a different mission" } }));
  cpSync(path.join(compat, "v1.4", "approved", "packet.json"), path.join(tamperDir, "packet.json"));
  const tamperedVerify = installed(["verify", "--receipt", path.join(tamperDir, "receipt.json")], "installed verify of a tampered receipt");
  assert.equal(tamperedVerify.status, 21);
  assert.ok((tamperedVerify.result.violations as Array<{ rule: string }>).some((entry) => entry.rule === "verify.binding.subject.mission"));
  const tamperedHandoff = installed(["handoff", "--scope", "accepted", "--receipt", path.join(tamperDir, "receipt.json")], "installed handoff of a tampered receipt");
  assert.equal(tamperedHandoff.status, 21);
  assert.equal(tamperedHandoff.result.verification.state, "verification-failed");
  assert.equal(tamperedHandoff.result.review.route, frozenReceipt.route, "the route is the one recorded before the tamper");

  // 15. Installed handoff fails closed when the preparation is not the
  // reviewed subject: step 11's preparation with a prepare-only run of
  // step 8's skill-script subject.
  const otherPreparation = JSON.parse(preparations[1]?.[1].stdout ?? "{}") as Record<string, unknown>;
  const otherIntentPath = path.join(work, "other-intent.json");
  writeFileSync(otherIntentPath, JSON.stringify({ ...(JSON.parse(readFileSync(lifecycleIntentPath, "utf8")) as object), repo: otherPreparation.repo, base: otherPreparation.base, candidate: otherPreparation.candidate, omittedEvidence: otherPreparation.omittedEvidence }));
  const otherRun = installed(["run", "--intent", otherIntentPath, "--prepare-only"], "installed prepare-only of another subject");
  assert.equal(otherRun.status, 0, JSON.stringify(otherRun.result));
  const otherRunPath = path.join(work, "other-run.json");
  writeFileSync(otherRunPath, JSON.stringify(otherRun.result));
  const mismatched = installed(["handoff", "--scope", "accepted", "--preparation", lifecyclePreparationPath, "--run-result", otherRunPath], "installed handoff of a mismatched subject");
  assert.equal(mismatched.status, 21);
  assert.equal(mismatched.result.preparation.continuity, "failed");
  assert.equal(mismatched.result.lifecycle.state, "incomplete");

  // 16. Installed cleanup: a forged ownership token refuses and removes
  // nothing; the genuine result removes only this subject, leaving step 8's
  // other subjects and every run directory intact; the copied-out skill
  // script's preparation is accepted too.
  const lifecycleRoot = lifecyclePreparation.temp as string;
  const forgedPath = path.join(work, "forged-preparation.json");
  writeFileSync(forgedPath, JSON.stringify({ ...lifecyclePreparation, ownership: { ...(lifecyclePreparation.ownership as object), token: "0".repeat(64) } }));
  const subjectBefore = tree(lifecycleRoot);
  const forged = installed(["cleanup-subject", "--preparation", forgedPath], "installed cleanup with a forged token");
  assert.equal(forged.status, 21);
  assert.equal(forged.result.cleanup, "refused");
  assert.equal(forged.result.problem, "marker-mismatch");
  assert.deepEqual(tree(lifecycleRoot), subjectBefore, "a refused cleanup removes nothing");
  const otherRoot = otherPreparation.temp as string;
  const copiedPreparation = JSON.parse(preparations[2]?.[1].stdout ?? "{}") as Record<string, unknown>;
  const copiedRoot = copiedPreparation.temp as string;
  const untouched = [otherRoot, copiedRoot, path.join(lifecycleHome, "runs")].map((dir) => [dir, tree(dir)] as const);
  const lifecycleCleaned = installed(["cleanup-subject", "--preparation", lifecyclePreparationPath], "installed lifecycle cleanup");
  assert.equal(lifecycleCleaned.status, 0, JSON.stringify(lifecycleCleaned.result));
  assert.equal(lifecycleCleaned.result.cleanup, "removed");
  assert.equal(existsSync(lifecycleRoot), false, "the prepared subject is gone");
  for (const [dir, before] of untouched) assert.deepEqual(tree(dir), before, `cleanup leaves ${dir} intact`);
  assert.ok(existsSync(lifecyclePacket), "the prepare-only packet survives cleanup");
  const copiedPath = path.join(work, "copied-preparation.json");
  writeFileSync(copiedPath, preparations[2]?.[1].stdout ?? "");
  const copiedCleanup = installed(["cleanup-subject", "--preparation", copiedPath], "installed cleanup of the copied-out skill preparation");
  assert.equal(copiedCleanup.status, 0, JSON.stringify(copiedCleanup.result));
  assert.equal(copiedCleanup.result.cleanup, "removed");
  assert.equal(existsSync(copiedRoot), false);
  assert.ok(existsSync(otherRoot), "an unrelated subject survives");

  // 17. No reviewer ran anywhere in the installed lifecycle.
  assert.equal(existsSync(criticMarker), false, "the installed lifecycle invoked no reviewer");

  // 18. Resolve templates from the loaded skill metadata, never from the CLI
  // being checked. The low-level doctor remains independently usable.
  const skillReviewVersion = /^\s*torture review --current\b[^\n]*--expect-version\s+(\S+)/m.exec(skillText)?.[1];
  assert.equal(skillReviewVersion, "<skillVersion>", "the skill's review command must reference its loaded metadata");
  const skillDoctorVersion = /^\s*torture doctor --expect-version\s+(\S+)/m.exec(skillText)?.[1];
  assert.equal(skillDoctorVersion, "<skillVersion>", "the skill's reviewer-discovery command must reference its loaded metadata");
  const doctorEnv = { ...process.env, TORTURE_HOME: lifecycleHome, PATH: reviewerFree };
  const readiness = runCommand(installedBin, ["doctor", "--expect-version", skillVersion], { cwd: consumerDir, env: doctorEnv });
  assert.equal(readiness.status, 21, `installed doctor on a reviewer-free PATH is not ready: ${readiness.stdout}${readiness.stderr}`);
  const readinessResult = json(readiness, "installed doctor");
  assert.equal(readinessResult.tortureVersion, expectedVersion);
  assert.deepEqual(readinessResult.expectedVersion, { value: expectedVersion, matches: true });
  assert.deepEqual(readinessResult.admittedReviewerRuntimes, []);
  const stale = json(runCommand(installedBin, ["doctor", "--expect-version", "0.1.3"], { cwd: consumerDir, env: doctorEnv }), "installed doctor, stale literal");
  assert.deepEqual(stale.expectedVersion, { value: "0.1.3", matches: false });
  const doctorHelp = runCommand(installedBin, ["doctor", "--help"], { cwd: consumerDir });
  assert.equal(doctorHelp.status, 0, `installed doctor --help failed: ${doctorHelp.stderr}`);

  // Installed high-level entry point, with no critic authority. The probe-only
  // executable admits readiness but records any attempted actual invocation.
  // This covers emitted imports, actual preparation, owned records and cleanup;
  // route-bearing real-agent acceptance is measured separately, not faked here.
  const reviewHelp = runCommand(installedBin, ["review", "--help"], { cwd: consumerDir });
  assert.equal(reviewHelp.status, 0, `installed review --help failed: ${reviewHelp.stderr}`);
  assert.ok(reviewHelp.stdout.includes("--accept-scope <token>"), "installed review explains the explicit scope gate");
  const missingReview = installed(["review", "--current", "--reviewer", "claude", "--json"], "installed review missing semantics", doctorEnv);
  assert.equal(missingReview.status, 23);
  assert.equal(missingReview.result.status, "needs-input");
  assert.ok(missingReview.result.needsInput.some((entry: { field: string }) => entry.field === "workerClaims"));
  assert.equal(missingReview.result.scope, null);

  const probeOnlyBin = path.join(work, "review-probe-bin");
  mkdirSync(probeOnlyBin);
  writeFileSync(path.join(probeOnlyBin, "claude"), `#!/usr/bin/env node\nconst fs = require("node:fs");\nconst args = process.argv.slice(2);\nif (args.length === 1 && args[0] === "--version") { console.log("2.1.317"); }\nelse if (args.length === 2 && args[0] === "auth" && args[1] === "status") { console.log(JSON.stringify({ loggedIn: true })); }\nelse { fs.writeFileSync(${JSON.stringify(criticMarker)}, "unexpected high-level reviewer invocation"); process.exitCode = 99; }\n`, { mode: 0o755 });
  const semanticInput = path.join(work, "review-semantic-input.json");
  const priorIntent = JSON.parse(readFileSync(lifecycleIntentPath, "utf8"));
  const { mission, acceptanceCriteria, intentSource, callerRequest, workerClaims, checks } = priorIntent;
  writeFileSync(semanticInput, JSON.stringify({ mission, acceptanceCriteria, intentSource, callerRequest, workerClaims, checks }));
  const highLevelEnv = { ...doctorEnv, PATH: `${probeOnlyBin}${path.delimiter}${reviewerFree}` };
  const reviewArgs = ["review", "--source", lifecycleSource, "--current", "--base", lifecycleBase, "--reviewer", "claude", "--input", semanticInput, "--expect-version", expectedVersion, "--json"];
  const scopedReview = installed(reviewArgs, "installed review scope gate", highLevelEnv);
  assert.equal(scopedReview.status, 23, JSON.stringify(scopedReview.result));
  assert.equal(scopedReview.result.status, "needs-input");
  assert.match(scopedReview.result.scope.token, /^[0-9a-f]{64}$/);
  assert.equal(scopedReview.result.scope.base, lifecycleBase);
  assert.deepEqual(scopedReview.result.scope.includedUntracked, ["c.txt"]);
  assert.equal(scopedReview.result.invocation.state, "not-invoked");
  assert.equal(scopedReview.result.route, null);
  assert.equal(scopedReview.result.cleanup.cleanup, "removed");
  const highPreparation = JSON.parse(readFileSync(scopedReview.result.artifacts.preparation, "utf8"));
  assert.equal(existsSync(highPreparation.temp), false, "installed review cleans its own temporary subject");
  assert.ok(existsSync(scopedReview.result.artifacts.final), "installed review retains its complete terminal record");
  const mismatchedReview = installed([...reviewArgs, "--accept-scope", "0".repeat(64)], "installed review mismatched scope", highLevelEnv);
  assert.equal(mismatchedReview.status, 23);
  assert.equal(mismatchedReview.result.problem, "scope-token-mismatch");
  assert.equal(mismatchedReview.result.invocation.state, "not-invoked");
  assert.equal(mismatchedReview.result.cleanup.cleanup, "removed");

  // 18b. The packet inspection helper from the installed package and from
  // the copied-out skill: --help, and a critic-free scope call through
  // `start`. The helper adds --inspect-packet, which the scope token binds,
  // so its token differs from the plain review's. Both run the torture on
  // PATH, the one doctor checked, and name it; without one they start nothing.
  const helperArgs = reviewArgs.filter((arg) => arg !== "review" && arg !== "--json");
  const helperEnv = { ...highLevelEnv, PATH: `${path.dirname(installedBin)}${path.delimiter}${highLevelEnv.PATH}` };
  const helpers: Array<[string, string, NodeJS.ProcessEnv]> = [
    ["installed inspection helper", path.join(installedPackage, "skills", "torture", "scripts", "inspect-review.mjs"), helperEnv],
    ["copied-out inspection helper", path.join(copiedSkill, "scripts", "inspect-review.mjs"), helperEnv]
  ];
  const noTorture = runCommand(process.execPath, [helpers[0]![1], "start", "--", ...helperArgs], { cwd: consumerDir, env: highLevelEnv });
  assert.equal(noTorture.status, 69, `the helper must refuse without torture on PATH: ${noTorture.stdout}${noTorture.stderr}`);
  assert.equal((JSON.parse(noTorture.stdout) as { problem?: string }).problem, "torture-not-on-path");
  for (const [label, helper, env] of helpers) {
    const help = runCommand(process.execPath, [helper, "--help"], { cwd: consumerDir, env });
    assert.equal(help.status, 0, `${label} --help failed: ${help.stdout}${help.stderr}`);
    assert.match(help.stdout, /accept/, `${label} --help must name accept`);
    const started = runCommand(process.execPath, [helper, "start", "--wait-ms", "120000", "--", ...helperArgs], { cwd: consumerDir, env });
    assert.equal(started.status, 23, `${label} scope call must finish with the review's exit 23: ${started.stdout}${started.stderr}`);
    const session = JSON.parse(started.stdout) as { state?: string; cli?: { path?: string; realpath?: string }; review?: Record<string, any> };
    assert.equal(session.state, "finished", `${label} scope call must finish`);
    assert.equal(session.cli?.path, installedBin, `${label} must run the torture on PATH`);
    assert.equal(session.cli?.realpath, realpathSync(installedBin), `${label} must name the file it ran`);
    assert.equal(session.review?.problem, "scope-acceptance-required", `${label} must stop at scope acceptance`);
    assert.match(session.review?.scope?.token ?? "", /^[0-9a-f]{64}$/, `${label} must return a scope token`);
    assert.notEqual(session.review?.scope?.token, scopedReview.result.scope.token, `${label} token must bind --inspect-packet`);
    assert.equal(session.review?.invocation?.state, "not-invoked", `${label} scope call invokes no critic`);
  }
  assert.equal(existsSync(criticMarker), false, "the inspection helper's scope calls must not reach the critic");

  // 19. The documented install with --prefix inside a directory whose parent
  // has a package.json. Without --prefix npm installs into that parent; with
  // it, the CLI and skill stay in the chosen tooling directory and the
  // parent is untouched. Both installs are offline from the same tarball.
  const npmOffline = ["--ignore-scripts", "--no-audit", "--no-fund", "--offline", "--no-save"];
  const parentManifest = `${JSON.stringify({ name: "unrelated-parent", version: "0.0.0", private: true }, null, 2)}\n`;
  const trapParent = (name: string): { parent: string; tooling: string } => {
    const parent = path.join(work, name);
    const tooling = path.join(parent, "torture-tools");
    mkdirSync(tooling, { recursive: true });
    writeFileSync(path.join(parent, "package.json"), parentManifest);
    return { parent, tooling };
  };
  const captured = trapParent("captured-parent");
  const capturedInstall = runCommand("npm", ["install", ...npmOffline, tarballPath], { cwd: captured.tooling, env: npmEnv });
  assert.equal(capturedInstall.status, 0, `install without --prefix failed: ${capturedInstall.stderr}`);
  assert.ok(existsSync(path.join(captured.parent, "node_modules", "torture")), "without --prefix npm must install into the parent, or this fixture no longer reproduces the trap");
  assert.equal(existsSync(path.join(captured.tooling, "node_modules")), false, "without --prefix nothing lands in the tooling directory");
  const prefixed = trapParent("prefixed-parent");
  const prefixedInstall = runCommand("npm", ["install", "--prefix", prefixed.tooling, ...npmOffline, tarballPath], { cwd: prefixed.tooling, env: npmEnv });
  assert.equal(prefixedInstall.status, 0, `install with --prefix failed: ${prefixedInstall.stderr}`);
  const toolingBin = path.join(prefixed.tooling, "node_modules", ".bin", "torture");
  assert.ok(existsSync(toolingBin), "with --prefix the CLI must be under the tooling directory");
  assert.deepEqual(readdirSync(prefixed.parent).sort(), ["package.json", "torture-tools"], "with --prefix nothing may land in the parent");
  assert.equal(readFileSync(path.join(prefixed.parent, "package.json"), "utf8"), parentManifest, "the parent package.json is unchanged");
  const toolingVersion = runCommand(toolingBin, ["--version"], { cwd: work });
  assert.equal(toolingVersion.stdout.trim(), expectedVersion, "the tooling directory's CLI is the packed version");

  // 20. Repeating the documented copy upgrades a skill copied from an older
  // package: top-level SKILL.md and the bundled references and scripts take
  // the shipped bytes, the copy never nests torture/torture, and other
  // skills and files in the skills directory survive. A second identical
  // copy changes nothing.
  const upgradeSkills = path.join(work, "upgrade-skills");
  const oldSkill = path.join(upgradeSkills, "torture");
  mkdirSync(path.join(oldSkill, "references"), { recursive: true });
  mkdirSync(path.join(oldSkill, "scripts"), { recursive: true });
  mkdirSync(path.join(upgradeSkills, "other-skill"));
  const oldFiles = ["SKILL.md", "references/intent-preparation.md", "references/results-and-follow-up.md", "scripts/prepare-review.mjs"];
  for (const relative of oldFiles) {
    const shipped = readFileSync(path.join(installedPackage, "skills", "torture", relative), "utf8");
    writeFileSync(path.join(oldSkill, relative), `old copy of ${relative}\nskillVersion: 0.1.3\n`);
    assert.notEqual(readFileSync(path.join(oldSkill, relative), "utf8"), shipped);
  }
  const unrelated: Array<[string, string]> = [
    [path.join(oldSkill, "local-notes.txt"), "the user's own note inside the skill\n"],
    [path.join(upgradeSkills, "other-skill", "SKILL.md"), "another agent skill\n"],
    [path.join(upgradeSkills, "notes.txt"), "the user's own file\n"]
  ];
  for (const [file, text] of unrelated) writeFileSync(file, text);
  for (const attempt of ["upgrade", "repeat"]) {
    copySkill(upgradeSkills, prefixed.tooling);
    const upgradedFiles = tree(oldSkill).filter((entry) => !entry.startsWith("local-notes.txt "));
    assert.deepEqual(upgradedFiles, shippedSkill, `the ${attempt} copy must refresh every shipped file`);
    assert.equal(existsSync(path.join(oldSkill, "torture")), false, `the ${attempt} copy must not nest torture/torture`);
    const upgradedVersion = /^skillVersion:\s*["']?([^"'\s]+)["']?\s*$/m.exec(readFileSync(path.join(oldSkill, "SKILL.md"), "utf8"))?.[1];
    assert.equal(upgradedVersion, expectedVersion, `the ${attempt} copy's skillVersion is the package version`);
    assert.deepEqual(readdirSync(upgradeSkills).sort(), ["notes.txt", "other-skill", "torture"], `the ${attempt} copy adds nothing beside torture`);
    for (const [file, text] of unrelated) assert.equal(readFileSync(file, "utf8"), text, `the ${attempt} copy leaves ${path.relative(upgradeSkills, file)} intact`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log("installed-package scenario: PASS (pack, offline install --ignore-scripts, installed --help/--version, shipped skill and README setup links resolve in the package, prepare-only asset resolution, default artifact root, prepare-subject via bin, packaged and copied-out skill script, packaged and copied-out inspection helper scope call, handoff via bin, cleanup-subject via bin, critic-free installed lifecycle: prepare-only, pre-critic stop, verify, handoff, cleanup; installed doctor and metadata-based skill version templates with drift rejection; --prefix install under a parent package.json; repeated skill copy upgrades an old copy in place)");
