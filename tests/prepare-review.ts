import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const script = path.join(root, "skills/torture/scripts/prepare-review.mjs");
const work = mkdtempSync(path.join(tmpdir(), "torture-preparation-test-"));
const source = path.join(work, "source");
mkdirSync(source);

function command(cwd: string, executable: string, args: string[]): string {
  const r = spawnSync(executable, args, { cwd, encoding: "utf8" });
  assert.equal(r.error, undefined);
  assert.equal(r.status, 0, `${executable} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function git(cwd: string, ...args: string[]): string { return command(cwd, "git", args); }
function file(relative: string, value: string): void { writeFileSync(path.join(source, relative), value); }
function prepare(base: string, mode: string, value?: string): { repo: string; candidate: string; candidateTree: string; prepared: boolean; temporaryCommit: boolean; includedUntracked: string[]; omittedEvidence: string[] } {
  const args = [script, "--source", source, "--base", base, mode];
  if (value) args.push(value);
  return JSON.parse(command(work, "node", args)) as { repo: string; candidate: string; candidateTree: string; prepared: boolean; temporaryCommit: boolean; includedUntracked: string[]; omittedEvidence: string[] };
}

try {
  git(source, "init", "-q");
  file(".gitignore", "ignored.txt\n");
  file("tracked.txt", "base\n");
  file("middle.txt", "line1\nline2\nline3\nline4\nline5\n");
  file("delete.txt", "delete me\n");
  file("rename-old.txt", "rename me\n");
  git(source, "add", ".gitignore", "tracked.txt", "middle.txt", "delete.txt", "rename-old.txt");
  git(source, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const base = git(source, "rev-parse", "HEAD");
  file("committed.txt", "committed state\n");
  git(source, "add", "committed.txt");
  git(source, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "committed candidate");
  const committed = git(source, "rev-parse", "HEAD");
  const cleanSourceStatus = git(source, "status", "--porcelain", "--untracked-files=all");
  assert.equal(cleanSourceStatus, "");
  const cleanCommitted = prepare(base, "--candidate", committed);
  assert.equal(cleanCommitted.prepared, true);
  assert.deepEqual(cleanCommitted.omittedEvidence, []);
  assert.equal(cleanCommitted.candidate, committed);
  assert.equal(git(cleanCommitted.repo, "status", "--porcelain", "--untracked-files=all"), "");

  // Reject parents inside source before creating any directory, including
  // an existing parent reached through a symlink outside source.
  const cleanIndexBytes = readFileSync(path.join(source, ".git", "index"));
  const forbiddenParent = path.join(source, "must-not-create", "nested");
  const rejected = spawnSync("node", [script, "--source", source, "--base", base, "--candidate", committed, "--temp-parent", forbiddenParent], { encoding: "utf8" });
  assert.notEqual(rejected.status, 0);
  assert.equal(existsSync(path.join(source, "must-not-create")), false);
  const sourceLink = path.join(work, "source-parent-link");
  symlinkSync(source, sourceLink);
  const linkedRejected = spawnSync("node", [script, "--source", source, "--base", base, "--candidate", committed, "--temp-parent", sourceLink], { encoding: "utf8" });
  assert.notEqual(linkedRejected.status, 0);
  assert.equal(git(source, "status", "--porcelain", "--untracked-files=all"), "");
  assert.deepEqual(readFileSync(path.join(source, ".git", "index")), cleanIndexBytes);

  // Historical committed candidate while the source contains unrelated dirty work.
  file("tracked.txt", "unrelated dirty state\n");
  const unstaged = prepare(committed, "--current");
  assert.equal(readFileSync(path.join(unstaged.repo, "tracked.txt"), "utf8"), "unrelated dirty state\n");
  assert.equal(git(unstaged.repo, "status", "--porcelain", "--untracked-files=all"), "");
  git(source, "add", "tracked.txt");
  const stagedOnly = prepare(committed, "--current");
  assert.equal(readFileSync(path.join(stagedOnly.repo, "tracked.txt"), "utf8"), "unrelated dirty state\n");
  assert.equal(git(stagedOnly.repo, "status", "--porcelain", "--untracked-files=all"), "");
  const beforeHistorical = git(source, "status", "--porcelain", "--untracked-files=all");
  const historical = prepare(base, "--candidate", committed);
  assert.equal(historical.candidate, committed);
  assert.equal(historical.temporaryCommit, false);
  assert.equal(git(historical.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(readFileSync(path.join(historical.repo, "tracked.txt"), "utf8"), "base\n");
  assert.equal(git(source, "status", "--porcelain", "--untracked-files=all"), beforeHistorical);

  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    git(source, "update-index", `--${flag}`, "middle.txt");
    const flaggedContent = `working edit under ${flag}\n`;
    file("middle.txt", flaggedContent);
    const indexBytes = readFileSync(path.join(source, ".git", "index"));
    const flagged = spawnSync(process.execPath, [script, "--source", source, "--base", committed, "--current", "--temp-parent", work], { encoding: "utf8" });
    assert.equal(flagged.status, 21, `${flag}: ${flagged.stdout || flagged.stderr}`);
    const result = JSON.parse(flagged.stdout);
    assert.equal(result.prepared, false);
    assert.equal(result.problem, "unsafe-current-index-flags");
    assert.match(result.detail, /middle\.txt/);
    const committedWithFlag = prepare(base, "--candidate", committed);
    assert.equal(committedWithFlag.candidate, committed);
    assert.equal(committedWithFlag.temporaryCommit, false);
    assert.equal(readFileSync(path.join(committedWithFlag.repo, "middle.txt"), "utf8"), "line1\nline2\nline3\nline4\nline5\n");
    assert.deepEqual(readFileSync(path.join(source, ".git", "index")), indexBytes);
    assert.equal(readFileSync(path.join(source, "middle.txt"), "utf8"), flaggedContent);
    git(source, "update-index", `--no-${flag}`, "middle.txt");
  }

  // Final working-file state includes both index and worktree, deletion,
  // rename, and non-ignored untracked content. Ignored content stays out.
  file("tracked.txt", "staged\n");
  git(source, "add", "tracked.txt");
  file("tracked.txt", "staged and unstaged\n");
  file("middle.txt", "line1\nline2\nchanged\nline4\nline5\n");
  git(source, "rm", "-q", "delete.txt");
  git(source, "mv", "rename-old.txt", "rename-new.txt");
  file("new.txt", "untracked\n");
  file("ignored.txt", "ignored\n");
  const beforeStatus = git(source, "status", "--porcelain", "--untracked-files=all");
  const beforeHead = git(source, "rev-parse", "HEAD");
  const beforeIndex = git(source, "ls-files", "--stage");
  const beforeIndexBytes = readFileSync(path.join(source, ".git", "index"));
  const beforeFiles = ["tracked.txt", "rename-new.txt", "new.txt", "ignored.txt"].map(name => readFileSync(path.join(source, name), "utf8"));
  const current = prepare(committed, "--current");
  assert.equal(current.prepared, true);
  assert.deepEqual(current.omittedEvidence, []);
  assert.equal(current.temporaryCommit, true);
  assert.notEqual(current.candidate, committed);
  assert.deepEqual(current.includedUntracked, ["new.txt"]);
  assert.equal(git(current.repo, "rev-parse", "HEAD"), current.candidate);
  assert.equal(git(current.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(readFileSync(path.join(current.repo, "tracked.txt"), "utf8"), "staged and unstaged\n");
  assert.equal(readFileSync(path.join(current.repo, "rename-new.txt"), "utf8"), "rename me\n");
  assert.equal(readFileSync(path.join(current.repo, "new.txt"), "utf8"), "untracked\n");
  assert.equal(git(current.repo, "ls-files", "delete.txt", "rename-old.txt", "ignored.txt"), "");
  const intentPath = path.join(work, "intent.json");
  writeFileSync(intentPath, JSON.stringify({
    intentVersion: "2", repo: current.repo, base: committed, candidate: current.candidate,
    mission: "Represent the current source files in a temporary review candidate.",
    acceptanceCriteria: ["Tracked edits, deletion, rename, and untracked file are present"],
    intentSource: "harness", workerClaims: ["The candidate contains the current source files"],
    checks: [{ command: "test -f new.txt && test ! -e delete.txt" }],
    supportingFiles: [], knownRisks: [], omittedEvidence: []
  }));
  const prepared = JSON.parse(command(work, "node", [path.join(root, "src/cli.ts"), "run", "--intent", intentPath, "--out", path.join(work, "runs"), "--prepare-only"])) as { prepared?: boolean; packetPath?: string };
  assert.equal(prepared.prepared, true, "kernel must accept the clean temporary candidate");

  // A temporary review commit's id depends on when it was made, so it cannot
  // tell a user whether a receipt covers their current source. The candidate
  // tree can: preparation reports it, the packet binds it, and it equals the
  // tree of the source's current non-ignored state computed independently.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
  const again = prepare(committed, "--current");
  assert.notEqual(again.candidate, current.candidate, "temporary candidate ids are not stable across preparations");
  assert.equal(again.candidateTree, current.candidateTree, "preparation must report a stable candidate tree");
  const sourceCopy = path.join(work, "source-copy");
  command(work, "cp", ["-R", source, sourceCopy]);
  command(sourceCopy, "git", ["add", "-A"]);
  assert.equal(current.candidateTree, git(sourceCopy, "write-tree"), "the candidate tree must equal the source's current tree");
  const packet = JSON.parse(readFileSync(prepared.packetPath as string, "utf8")) as { candidateTree?: string };
  assert.equal(packet.candidateTree, current.candidateTree, "the packet must bind the candidate tree");
  assert.equal(git(source, "status", "--porcelain", "--untracked-files=all"), beforeStatus);
  assert.equal(git(source, "rev-parse", "HEAD"), beforeHead);
  assert.equal(git(source, "ls-files", "--stage"), beforeIndex);
  assert.deepEqual(readFileSync(path.join(source, ".git", "index")), beforeIndexBytes);
  assert.deepEqual(["tracked.txt", "rename-new.txt", "new.txt", "ignored.txt"].map(name => readFileSync(path.join(source, name), "utf8")), beforeFiles);

  // A force-staged ignored path is tracked source, while an untracked
  // relative symlink must keep its target text in the review candidate.
  git(source, "add", "-f", "ignored.txt");
  symlinkSync("new.txt", path.join(source, "new-link.txt"));
  git(source, "config", "diff.noprefix", "true");
  git(source, "config", "diff.external", "false");
  git(source, "config", "diff.fixture.textconv", "false");
  git(source, "config", "color.ui", "always");
  git(source, "config", "color.diff", "always");
  git(source, "config", "diff.context", "0");
  git(source, "config", "diff.outputIndicatorNew", ">");
  git(source, "config", "diff.outputIndicatorOld", "<");
  git(source, "config", "diff.outputIndicatorContext", "_");
  writeFileSync(path.join(source, ".git", "info", "attributes"), "tracked.txt diff=fixture\n");
  const beforeSpecialStatus = git(source, "status", "--porcelain", "--untracked-files=all");
  const beforeSpecialIndex = readFileSync(path.join(source, ".git", "index"));
  const special = prepare(committed, "--current");
  assert.equal(git(special.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(readFileSync(path.join(special.repo, "ignored.txt"), "utf8"), "ignored\n");
  assert.equal(readFileSync(path.join(special.repo, "tracked.txt"), "utf8"), "staged and unstaged\n");
  assert.equal(readFileSync(path.join(special.repo, "middle.txt"), "utf8"), "line1\nline2\nchanged\nline4\nline5\n");
  assert.equal(git(special.repo, "ls-files", "ignored.txt"), "ignored.txt");
  assert.ok(special.includedUntracked.includes("new-link.txt"));
  assert.equal(readlinkSync(path.join(source, "new-link.txt")), "new.txt");
  assert.equal(readlinkSync(path.join(special.repo, "new-link.txt")), "new.txt");
  assert.equal(git(special.repo, "show", `${special.candidate}:new-link.txt`), "new.txt");
  assert.equal(readFileSync(path.join(special.repo, "new-link.txt"), "utf8"), "untracked\n");
  assert.equal(git(source, "status", "--porcelain", "--untracked-files=all"), beforeSpecialStatus);
  assert.equal(git(source, "rev-parse", "HEAD"), beforeHead);
  assert.deepEqual(readFileSync(path.join(source, ".git", "index")), beforeSpecialIndex);

  // Source-local ignore configuration admits new.txt, while the clone falls
  // back to a global rule that ignores it. Source selection must win.
  const fakeHome = path.join(work, "fake-home");
  mkdirSync(fakeHome);
  const globalIgnore = path.join(fakeHome, "global-ignore");
  writeFileSync(globalIgnore, "new.txt\n");
  writeFileSync(path.join(fakeHome, ".gitconfig"), `[core]\n\texcludesfile = ${globalIgnore}\n`);
  git(source, "config", "core.excludesFile", "/dev/null");
  const sourceSelection = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], {
    cwd: source, encoding: "utf8", env: { ...process.env, HOME: fakeHome }
  });
  assert.equal(sourceSelection.status, 0, sourceSelection.stderr);
  assert.ok(sourceSelection.stdout.split("\n").includes("new.txt"));
  const beforeIgnoreStatus = git(source, "status", "--porcelain", "--untracked-files=all");
  const beforeIgnoreIndex = readFileSync(path.join(source, ".git", "index"));
  const differingIgnore = spawnSync("node", [script, "--source", source, "--base", committed, "--current"], {
    cwd: work, encoding: "utf8", env: { ...process.env, HOME: fakeHome }
  });
  assert.equal(differingIgnore.status, 0, differingIgnore.stderr);
  const ignoreCandidate = JSON.parse(differingIgnore.stdout) as { repo: string; includedUntracked: string[] };
  const cloneIgnore = spawnSync("git", ["check-ignore", "--no-index", "new.txt"], {
    cwd: ignoreCandidate.repo, encoding: "utf8", env: { ...process.env, HOME: fakeHome }
  });
  assert.equal(cloneIgnore.status, 0, cloneIgnore.stderr);
  assert.ok(ignoreCandidate.includedUntracked.includes("new.txt"));
  assert.equal(readFileSync(path.join(ignoreCandidate.repo, "new.txt"), "utf8"), "untracked\n");
  assert.equal(git(ignoreCandidate.repo, "ls-files", "new.txt"), "new.txt");
  assert.equal(git(ignoreCandidate.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(git(source, "status", "--porcelain", "--untracked-files=all"), beforeIgnoreStatus);
  assert.deepEqual(readFileSync(path.join(source, ".git", "index")), beforeIgnoreIndex);
  assert.equal(git(source, "rev-parse", "HEAD"), beforeHead);

  const sourceBranch = git(source, "symbolic-ref", "--short", "HEAD");
  const hostile = spawnSync("node", [script, "--source", source, "--base", committed, "--current"], {
    cwd: work, encoding: "utf8",
    env: {
      ...process.env,
      GIT_DIR: path.join(source, ".git"),
      GIT_WORK_TREE: source,
      GIT_INDEX_FILE: path.join(source, ".git", "index")
    }
  });
  assert.equal(hostile.status, 0, hostile.stderr);
  const hostileCandidate = JSON.parse(hostile.stdout) as { repo: string; candidate: string };
  assert.notEqual(hostileCandidate.repo, source);
  assert.equal(git(hostileCandidate.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(git(hostileCandidate.repo, "rev-parse", "HEAD"), hostileCandidate.candidate);
  assert.equal(readFileSync(path.join(hostileCandidate.repo, "ignored.txt"), "utf8"), "ignored\n");
  assert.equal(readlinkSync(path.join(hostileCandidate.repo, "new-link.txt")), "new.txt");
  assert.equal(git(source, "symbolic-ref", "--short", "HEAD"), sourceBranch);
  assert.equal(git(source, "rev-parse", "HEAD"), beforeHead);
  assert.equal(git(source, "status", "--porcelain", "--untracked-files=all"), beforeSpecialStatus);
  assert.deepEqual(readFileSync(path.join(source, ".git", "index")), beforeSpecialIndex);
  assert.equal(readFileSync(path.join(source, "tracked.txt"), "utf8"), "staged and unstaged\n");
  assert.equal(readFileSync(path.join(source, "middle.txt"), "utf8"), "line1\nline2\nchanged\nline4\nline5\n");

  // Global apply.whitespace=fix must not rewrite source bytes while the
  // temporary candidate is assembled.
  const whitespaceSource = path.join(work, "whitespace-source");
  mkdirSync(whitespaceSource);
  git(whitespaceSource, "init", "-q");
  writeFileSync(path.join(whitespaceSource, "content.txt"), "before\n");
  git(whitespaceSource, "add", "content.txt");
  git(whitespaceSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const whitespaceBase = git(whitespaceSource, "rev-parse", "HEAD");
  const whitespaceEdit = "before\ntrailing spaces   \n";
  writeFileSync(path.join(whitespaceSource, "content.txt"), whitespaceEdit);
  const whitespaceStatus = git(whitespaceSource, "status", "--porcelain", "--untracked-files=all");
  const whitespaceIndex = readFileSync(path.join(whitespaceSource, ".git", "index"));
  const whitespaceHome = path.join(work, "whitespace-home");
  mkdirSync(whitespaceHome);
  writeFileSync(path.join(whitespaceHome, ".gitconfig"), "[apply]\n\twhitespace = fix\n");
  const whitespaceRun = spawnSync("node", [script, "--source", whitespaceSource, "--base", whitespaceBase, "--current"], {
    cwd: work, encoding: "utf8", env: { ...process.env, HOME: whitespaceHome }
  });
  assert.equal(whitespaceRun.status, 0, whitespaceRun.stderr);
  const whitespaceCandidate = JSON.parse(whitespaceRun.stdout) as { repo: string; candidate: string };
  assert.equal(readFileSync(path.join(whitespaceCandidate.repo, "content.txt"), "utf8"), whitespaceEdit);
  assert.equal(git(whitespaceCandidate.repo, "show", `${whitespaceCandidate.candidate}:content.txt`), whitespaceEdit.trimEnd());
  assert.equal(git(whitespaceCandidate.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(git(whitespaceSource, "rev-parse", "HEAD"), whitespaceBase);
  assert.equal(git(whitespaceSource, "status", "--porcelain", "--untracked-files=all"), whitespaceStatus);
  assert.deepEqual(readFileSync(path.join(whitespaceSource, ".git", "index")), whitespaceIndex);
  assert.equal(readFileSync(path.join(whitespaceSource, "content.txt"), "utf8"), whitespaceEdit);

  const subOrigin = path.join(work, "sub-origin");
  mkdirSync(subOrigin);
  git(subOrigin, "init", "-q");
  writeFileSync(path.join(subOrigin, "sub.txt"), "one\n");
  git(subOrigin, "add", "sub.txt");
  git(subOrigin, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "sub one");
  const subOne = git(subOrigin, "rev-parse", "HEAD");
  writeFileSync(path.join(subOrigin, "sub.txt"), "two\n");
  git(subOrigin, "add", "sub.txt");
  git(subOrigin, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "sub two");
  const subTwo = git(subOrigin, "rev-parse", "HEAD");
  const superRepo = path.join(work, "super");
  mkdirSync(superRepo);
  git(superRepo, "init", "-q");
  writeFileSync(path.join(superRepo, "ordinary.txt"), "before\n");
  git(superRepo, "add", "ordinary.txt");
  git(superRepo, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "super root");
  git(superRepo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", subOrigin, "sub");
  git(path.join(superRepo, "sub"), "checkout", "-q", subOne);
  git(superRepo, "add", ".gitmodules", "sub");
  git(superRepo, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "submodule base");
  const subBase = git(superRepo, "rev-parse", "HEAD");
  writeFileSync(path.join(superRepo, "sub", "nested-untracked.txt"), "excluded nested content\n");
  const beforeDirtyOnlyStatus = git(superRepo, "status", "--porcelain", "--untracked-files=all");
  const beforeDirtyOnlyIndex = readFileSync(path.join(superRepo, ".git", "index"));
  const dirtyOnlyRun = spawnSync("node", [script, "--source", superRepo, "--base", subBase, "--current"], {
    cwd: work, encoding: "utf8"
  });
  assert.equal(dirtyOnlyRun.status, 0, dirtyOnlyRun.stderr);
  const dirtyOnly = JSON.parse(dirtyOnlyRun.stdout) as { prepared: boolean; problem: string; candidate?: string; repo?: string; omittedEvidence: string[] };
  assert.equal(dirtyOnly.prepared, false);
  assert.equal(dirtyOnly.problem, "no-reviewable-superproject-change");
  assert.equal(dirtyOnly.candidate, undefined);
  assert.equal(dirtyOnly.repo, undefined);
  assert.deepEqual(dirtyOnly.omittedEvidence, ['dirty working state in submodule "sub" is excluded from the superproject candidate']);
  assert.equal(git(superRepo, "status", "--porcelain", "--untracked-files=all"), beforeDirtyOnlyStatus);
  assert.deepEqual(readFileSync(path.join(superRepo, ".git", "index")), beforeDirtyOnlyIndex);
  assert.equal(readFileSync(path.join(superRepo, "sub", "nested-untracked.txt"), "utf8"), "excluded nested content\n");
  rmSync(path.join(superRepo, "sub", "nested-untracked.txt"));
  git(path.join(superRepo, "sub"), "checkout", "-q", subTwo);
  git(superRepo, "config", "diff.submodule", "log");
  const subHome = path.join(work, "sub-home");
  mkdirSync(subHome);
  writeFileSync(path.join(subHome, ".gitconfig"), "[diff]\n\tignoreSubmodules = all\n");
  const subBranch = git(superRepo, "symbolic-ref", "--short", "HEAD");
  const beforeSubStatus = git(superRepo, "status", "--porcelain", "--untracked-files=all");
  const beforeSubIndex = readFileSync(path.join(superRepo, ".git", "index"));
  const subOnlyRun = spawnSync("node", [script, "--source", superRepo, "--base", subBase, "--current"], {
    cwd: work, encoding: "utf8", env: { ...process.env, HOME: subHome }
  });
  assert.equal(subOnlyRun.status, 0, subOnlyRun.stderr);
  const subOnly = JSON.parse(subOnlyRun.stdout) as { repo: string; candidate: string };
  assert.ok(git(subOnly.repo, "ls-tree", subOnly.candidate, "sub").includes(subTwo));
  assert.equal(readFileSync(path.join(subOnly.repo, "ordinary.txt"), "utf8"), "before\n");
  assert.equal(git(subOnly.repo, "diff", "--name-only", subBase, subOnly.candidate), "sub");
  assert.equal(git(subOnly.repo, "rev-list", "--parents", "-n", "1", subOnly.candidate), `${subOnly.candidate} ${subBase}`);
  assert.equal(git(subOnly.repo, "status", "--porcelain", "--untracked-files=all"), "");
  git(subOnly.repo, "config", "diff.ignoreSubmodules", "all");
  git(subOnly.repo, "config", "diff.submodule", "log");
  const subEvidence = createGitSnapshotReader().readEvidence({
    repo: subOnly.repo, base: subBase, candidate: subOnly.candidate,
    checks: [{ command: "test -f ordinary.txt" }], supportingFiles: []
  });
  assert.equal(subEvidence.ok, true, JSON.stringify(subEvidence));
  if (subEvidence.ok) {
    assert.deepEqual(subEvidence.evidence.changedFiles, ["sub"]);
    assert.match(subEvidence.evidence.diff, /Subproject commit/);
    assert.match(subEvidence.evidence.diffStat, /sub/);
    assert.doesNotMatch(subEvidence.evidence.diff, /Submodule sub [0-9a-f]+\.\.[0-9a-f]+:/);
  }
  assert.equal(git(superRepo, "symbolic-ref", "--short", "HEAD"), subBranch);
  assert.equal(git(superRepo, "status", "--porcelain", "--untracked-files=all"), beforeSubStatus);
  assert.equal(git(superRepo, "rev-parse", "HEAD"), subBase);
  assert.deepEqual(readFileSync(path.join(superRepo, ".git", "index")), beforeSubIndex);
  writeFileSync(path.join(superRepo, "ordinary.txt"), "after\n");
  const subResult = JSON.parse(command(work, "node", [script, "--source", superRepo, "--base", subBase, "--current"])) as { repo: string; candidate: string };
  assert.equal(readFileSync(path.join(subResult.repo, "ordinary.txt"), "utf8"), "after\n");
  assert.ok(git(subResult.repo, "ls-tree", subResult.candidate, "sub").includes(subTwo));
  assert.equal(git(subResult.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(git(superRepo, "rev-parse", "HEAD"), subBase);
  assert.deepEqual(readFileSync(path.join(superRepo, ".git", "index")), beforeSubIndex);
  writeFileSync(path.join(superRepo, "sub", "sub.txt"), "dirty nested content\n");
  const beforeDirtySubStatus = git(superRepo, "status", "--porcelain", "--untracked-files=all");
  const dirtySub = spawnSync("node", [script, "--source", superRepo, "--base", subBase, "--current"], {
    cwd: work, encoding: "utf8", env: { ...process.env, HOME: subHome }
  });
  assert.equal(dirtySub.status, 0, dirtySub.stderr);
  const dirtySubResult = JSON.parse(dirtySub.stdout) as { repo: string; candidate: string; omittedEvidence: string[] };
  assert.deepEqual(dirtySubResult.omittedEvidence, ['dirty working state in submodule "sub" is excluded from the superproject candidate']);
  assert.ok(git(dirtySubResult.repo, "ls-tree", dirtySubResult.candidate, "sub").includes(subTwo));
  assert.equal(git(dirtySubResult.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(git(superRepo, "rev-parse", "HEAD"), subBase);
  assert.equal(git(superRepo, "status", "--porcelain", "--untracked-files=all"), beforeDirtySubStatus);
  assert.deepEqual(readFileSync(path.join(superRepo, ".git", "index")), beforeSubIndex);
  assert.equal(readFileSync(path.join(superRepo, "sub", "sub.txt"), "utf8"), "dirty nested content\n");

  const replacementSource = path.join(work, "gitlink-replacement");
  mkdirSync(replacementSource);
  git(replacementSource, "init", "-q");
  writeFileSync(path.join(replacementSource, "base.txt"), "base\n");
  git(replacementSource, "add", "base.txt");
  git(replacementSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "seed");
  const seed = git(replacementSource, "rev-parse", "HEAD");
  git(replacementSource, "update-index", "--add", "--cacheinfo", `160000,${seed},sub`);
  git(replacementSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "gitlink base");
  const replacementBase = git(replacementSource, "rev-parse", "HEAD");
  const replacementBranch = git(replacementSource, "symbolic-ref", "--short", "HEAD");
  const replacementIndex = readFileSync(path.join(replacementSource, ".git", "index"));
  const replacementContent = "ordinary file\n";
  writeFileSync(path.join(replacementSource, "sub"), replacementContent);
  const replacementStatus = git(replacementSource, "status", "--porcelain", "--untracked-files=all");
  assert.match(replacementStatus, /T sub/);
  const replacement = JSON.parse(command(work, "node", [script, "--source", replacementSource, "--base", replacementBase, "--current"])) as { repo: string; candidate: string; prepared: boolean; omittedEvidence: string[] };
  const fileBlob = git(replacementSource, "hash-object", "sub");
  assert.equal(replacement.prepared, true);
  assert.deepEqual(replacement.omittedEvidence, []);
  assert.equal(readFileSync(path.join(replacement.repo, "sub"), "utf8"), replacementContent);
  assert.equal(git(replacement.repo, "ls-tree", replacement.candidate, "sub"), `100644 blob ${fileBlob}\tsub`);
  assert.equal(git(replacement.repo, "ls-tree", replacement.candidate), `${git(replacementSource, "ls-tree", replacementBase, "base.txt")}\n100644 blob ${fileBlob}\tsub`);
  assert.equal(git(replacement.repo, "rev-parse", `${replacement.candidate}^{tree}`), git(replacement.repo, "write-tree"));
  assert.notEqual(git(replacement.repo, "rev-parse", `${replacement.candidate}^{tree}`), git(replacement.repo, "rev-parse", `${replacementBase}^{tree}`));
  assert.equal(git(replacement.repo, "status", "--porcelain", "--untracked-files=all"), "");
  assert.equal(git(replacementSource, "rev-parse", "HEAD"), replacementBase);
  assert.equal(git(replacementSource, "symbolic-ref", "--short", "HEAD"), replacementBranch);
  assert.deepEqual(readFileSync(path.join(replacementSource, ".git", "index")), replacementIndex);
  assert.equal(git(replacementSource, "status", "--porcelain", "--untracked-files=all"), replacementStatus);
  assert.equal(readFileSync(path.join(replacementSource, "sub"), "utf8"), replacementContent);

  // The prepared subject is built under the same Git rules the kernel reads
  // it with: no global or system configuration, and attributes from the
  // empty tree. Otherwise preparation reports a subject the kernel then finds
  // dirty, and the preparer's global configuration shapes the candidate.
  const kernelReader = createGitSnapshotReader();
  const homes = path.join(work, "homes");
  const neutralHome = path.join(homes, "neutral");
  const hostileHome = path.join(homes, "hostile");
  mkdirSync(neutralHome, { recursive: true });
  mkdirSync(path.join(hostileHome, "hooks"), { recursive: true });
  const hookMarker = path.join(work, "global-hook-ran");
  writeFileSync(path.join(hostileHome, "hooks", "post-checkout"), `#!/bin/sh\ntouch '${hookMarker}'\n`, { mode: 0o755 });
  writeFileSync(path.join(hostileHome, "attributes"), "*.txt filter=scrub\n");
  writeFileSync(path.join(hostileHome, ".gitconfig"), [
    "[core]",
    "\tautocrlf = true",
    `\thooksPath = ${path.join(hostileHome, "hooks")}`,
    `\tattributesFile = ${path.join(hostileHome, "attributes")}`,
    "[filter \"scrub\"]",
    "\tclean = sed s/secret/SCRUBBED/",
    "\tsmudge = cat",
    ""
  ].join("\n"));
  const subjectParent = path.join(work, "subjects");
  mkdirSync(subjectParent);
  function prepareAs(home: string, from: string, base: string, mode: string, value?: string): { repo: string; candidate: string; candidateTree: string; prepared: boolean; includedUntracked: string[] } {
    const args = [path.join(root, "src/cli.ts"), "prepare-subject", "--source", from, "--base", base, mode];
    if (value) args.push(value);
    args.push("--temp-parent", subjectParent);
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
    const r = spawnSync("node", args, { cwd: work, encoding: "utf8", env });
    assert.equal(r.status, 0, `prepare as ${home}: ${r.stdout}${r.stderr}`);
    return JSON.parse(r.stdout) as { repo: string; candidate: string; candidateTree: string; prepared: boolean; includedUntracked: string[] };
  }
  function assertKernelClean(prepared: { repo: string; candidate: string }, label: string): void {
    const observed = kernelReader.observeWorkspace(prepared.repo);
    assert.equal(observed.kind, "observed", `${label}: the kernel can observe the subject`);
    if (observed.kind !== "observed") return;
    assert.equal(observed.status, "", `${label}: the kernel finds the prepared subject clean`);
    assert.equal(observed.clean, true, `${label}: the kernel finds the prepared subject clean`);
    assert.equal(observed.head, prepared.candidate, `${label}: the subject is at the candidate`);
  }
  const blobBytes = (repo: string, candidate: string, relative: string): Buffer =>
    spawnSync("git", ["cat-file", "blob", `${candidate}:${relative}`], { cwd: repo, encoding: null }).stdout;

  // A committed candidate whose own .gitattributes asks for CRLF in the
  // working tree.
  const eolSource = path.join(work, "eol-source");
  mkdirSync(eolSource);
  git(eolSource, "init", "-q");
  writeFileSync(path.join(eolSource, ".gitattributes"), "*.bat text eol=crlf\n");
  writeFileSync(path.join(eolSource, "base.txt"), "base\n");
  git(eolSource, "add", ".");
  git(eolSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const eolBase = git(eolSource, "rev-parse", "HEAD");
  writeFileSync(path.join(eolSource, "run.bat"), "echo hi\n");
  git(eolSource, "-c", "core.safecrlf=false", "add", "run.bat");
  git(eolSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "candidate");
  const eolCandidate = git(eolSource, "rev-parse", "HEAD");
  const eolPrepared = prepareAs(neutralHome, eolSource, eolBase, "--candidate", eolCandidate);
  assertKernelClean(eolPrepared, "candidate eol attribute");
  assert.deepEqual(readFileSync(path.join(eolPrepared.repo, "run.bat")), blobBytes(eolPrepared.repo, eolPrepared.candidate, "run.bat"));

  // Current state with an in-tree text=auto rule and an untracked CRLF file:
  // the candidate holds the bytes on disk.
  const autoSource = path.join(work, "text-auto-source");
  mkdirSync(autoSource);
  git(autoSource, "init", "-q");
  writeFileSync(path.join(autoSource, ".gitattributes"), "* text=auto\n");
  git(autoSource, "add", ".gitattributes");
  git(autoSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const autoBase = git(autoSource, "rev-parse", "HEAD");
  const crlfBytes = Buffer.from("first\r\nsecond\r\n");
  writeFileSync(path.join(autoSource, "crlf.txt"), crlfBytes);
  const autoPrepared = prepareAs(neutralHome, autoSource, autoBase, "--current");
  assertKernelClean(autoPrepared, "in-tree text=auto");
  assert.deepEqual(blobBytes(autoPrepared.repo, autoPrepared.candidate, "crlf.txt"), crlfBytes);

  // For the same source-side selection (here one untracked file), a global
  // autocrlf, a global clean filter and global hooks do not change the
  // candidate, and the hooks never run.
  const userSource = path.join(work, "user-config-source");
  mkdirSync(userSource);
  git(userSource, "init", "-q");
  writeFileSync(path.join(userSource, "base.md"), "base\n");
  git(userSource, "add", "base.md");
  git(userSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const userBase = git(userSource, "rev-parse", "HEAD");
  const secretBytes = Buffer.from("a secret line\r\n");
  writeFileSync(path.join(userSource, "notes.txt"), secretBytes);
  const asNeutral = prepareAs(neutralHome, userSource, userBase, "--current");
  const asHostile = prepareAs(hostileHome, userSource, userBase, "--current");
  assertKernelClean(asNeutral, "neutral user configuration");
  assertKernelClean(asHostile, "hostile user configuration");
  assert.deepEqual(blobBytes(asHostile.repo, asHostile.candidate, "notes.txt"), secretBytes);
  assert.equal(asHostile.candidateTree, asNeutral.candidateTree);
  assert.equal(existsSync(hookMarker), false, "global hooks do not run during preparation");
  console.log("review preparation: PASS (subject built under the kernel's Git rules; candidate independent of global Git configuration for the same selection)");

  // Disabling global config and reading in-tree attributes from the empty
  // tree do not disable Git's default per-user attributes file. Exercise the
  // real CLI with no core.attributesFile setting in the user's configuration.
  const attributesHome = path.join(homes, "default-attributes");
  mkdirSync(path.join(attributesHome, ".config", "git"), { recursive: true });
  writeFileSync(path.join(attributesHome, ".gitconfig"), "");
  const defaultAttributes = path.join(attributesHome, ".config", "git", "attributes");
  writeFileSync(defaultAttributes, "*.txt text=auto\n");
  const attributesSource = path.join(work, "default-attributes-source");
  mkdirSync(attributesSource);
  git(attributesSource, "init", "-q");
  writeFileSync(path.join(attributesSource, "base.md"), "base\n");
  git(attributesSource, "add", "base.md");
  git(attributesSource, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const attributesBase = git(attributesSource, "rev-parse", "HEAD");
  const selectedBytes = Buffer.from("a\r\nb\r\n");
  writeFileSync(path.join(attributesSource, "crlf.txt"), selectedBytes);
  function sourceAs(home: string, args: string[]): Buffer {
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
      HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), GIT_OPTIONAL_LOCKS: "0"
    };
    const r = spawnSync("git", args, { cwd: attributesSource, env, encoding: null });
    assert.equal(r.status, 0, `source as ${home}: ${r.stderr}`);
    return r.stdout;
  }
  function sourceState(): Record<string, string | Buffer> {
    return {
      branch: sourceAs(neutralHome, ["symbolic-ref", "HEAD"]),
      head: sourceAs(neutralHome, ["rev-parse", "HEAD"]),
      index: readFileSync(path.join(attributesSource, ".git", "index")),
      status: sourceAs(neutralHome, ["status", "--porcelain", "--untracked-files=all"]),
      base: readFileSync(path.join(attributesSource, "base.md")),
      untracked: readFileSync(path.join(attributesSource, "crlf.txt"))
    };
  }
  const attributesSourceBefore = sourceState();
  const selectedArgs = ["ls-files", "--others", "--exclude-standard", "-z"];
  assert.equal(sourceAs(neutralHome, selectedArgs).toString(), "crlf.txt\0");
  assert.deepEqual(sourceAs(attributesHome, selectedArgs), sourceAs(neutralHome, selectedArgs), "source-side selection is identical");
  assert.equal(sourceAs(attributesHome, ["check-attr", "text", "--", "crlf.txt"]).toString(), "crlf.txt: text: auto\n", "source still reads per-user attributes");
  assert.equal(sourceAs(neutralHome, ["diff", "--binary", "HEAD", "--"]).length, 0);
  assert.equal(sourceAs(attributesHome, ["diff", "--binary", "HEAD", "--"]).length, 0);
  const attributesNeutral = prepareAs(neutralHome, attributesSource, attributesBase, "--current");
  const attributesHostile = prepareAs(attributesHome, attributesSource, attributesBase, "--current");
  for (const prepared of [attributesNeutral, attributesHostile]) {
    assert.equal(prepared.prepared, true);
    assert.deepEqual(prepared.includedUntracked, ["crlf.txt"]);
    assert.deepEqual(blobBytes(prepared.repo, prepared.candidate, "crlf.txt"), selectedBytes, "candidate blob retains the selected untracked bytes");
    assert.deepEqual(readFileSync(path.join(prepared.repo, "crlf.txt")), selectedBytes);
    assertKernelClean(prepared, "default per-user attributes");
  }
  assert.equal(attributesHostile.candidateTree, attributesNeutral.candidateTree, "per-user attributes do not change the candidate tree");
  assert.deepEqual(sourceState(), attributesSourceBefore, "preparation leaves the original source unchanged");

  // Read under the hostile HOME too, rather than only the test runner's HOME.
  // A -diff rule also detects leakage into the kernel's committed diff reader.
  const readerUrl = new URL("../src/adapters/git-snapshot-reader.ts", import.meta.url).href;
  function kernelAs(home: string, prepared: { repo: string; candidate: string }): void {
    const code = `
      import assert from "node:assert/strict";
      import { createGitSnapshotReader } from ${JSON.stringify(readerUrl)};
      const reader = createGitSnapshotReader();
      const [repo, base, candidate] = process.argv.slice(1);
      const observed = reader.observeWorkspace(repo);
      assert.equal(observed.kind, "observed");
      assert.equal(observed.clean, true);
      assert.equal(observed.status, "");
      assert.equal(observed.head, candidate);
      const result = reader.readEvidence({
        repo, base, candidate, checks: [{ command: "node -e \\"process.exit(0)\\"" }], supportingFiles: []
      });
      assert.equal(result.ok, true);
      assert.match(result.evidence.diff, /\\+a\\r\\n\\+b\\r\\n/);
      assert.doesNotMatch(result.evidence.diff, /Binary files/);
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code, prepared.repo, attributesBase, prepared.candidate], {
      encoding: "utf8", env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") }
    });
    assert.equal(r.status, 0, `kernel as ${home}: ${r.stdout}${r.stderr}`);
  }
  kernelAs(attributesHome, attributesHostile);
  // --candidate clones the already prepared commit without staging new bytes.
  const attributesCommitted = prepareAs(attributesHome, attributesNeutral.repo, attributesBase, "--candidate", attributesNeutral.candidate);
  assert.equal(attributesCommitted.candidate, attributesNeutral.candidate);
  assert.equal(attributesCommitted.candidateTree, attributesNeutral.candidateTree);
  assert.deepEqual(blobBytes(attributesCommitted.repo, attributesCommitted.candidate, "crlf.txt"), selectedBytes);
  kernelAs(attributesHome, attributesCommitted);
  writeFileSync(defaultAttributes, "*.txt -diff\n");
  kernelAs(attributesHome, attributesCommitted);
  assert.deepEqual(sourceState(), attributesSourceBefore);

  // This selection intentionally differs: the actual CLI must still honor
  // the user's global excludes file on source reads, not sanitize them.
  const attributesIgnore = path.join(attributesHome, "ignore");
  writeFileSync(attributesIgnore, "crlf.txt\n");
  writeFileSync(path.join(attributesHome, ".gitconfig"), `[core]\n\texcludesFile = ${attributesIgnore}\n`);
  writeFileSync(path.join(attributesSource, "keep.md"), "included\n");
  const ignoredSourceBefore = sourceState();
  const withSourceIgnore = prepareAs(attributesHome, attributesSource, attributesBase, "--current");
  assert.deepEqual(withSourceIgnore.includedUntracked, ["keep.md"]);
  assert.deepEqual(blobBytes(withSourceIgnore.repo, withSourceIgnore.candidate, "keep.md"), Buffer.from("included\n"));
  assert.equal(git(withSourceIgnore.repo, "ls-tree", "--name-only", withSourceIgnore.candidate, "--", "crlf.txt"), "");
  assertKernelClean(withSourceIgnore, "source-side global excludes");
  assert.deepEqual(sourceState(), ignoredSourceBefore);
  assert.equal(readFileSync(path.join(attributesSource, "keep.md"), "utf8"), "included\n");
  console.log("review preparation: PASS (default per-user attributes do not change selected bytes, candidate tree or kernel evidence; source unchanged)");

  console.log("review preparation: PASS (committed and dirty source, temporary clean candidate, source unchanged)");
} finally {
  rmSync(work, { recursive: true, force: true });
}
