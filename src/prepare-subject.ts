// Prepare one disposable review subject: a clean Git repository outside the
// source that holds the exact candidate (lifecycle stage 2). Never run Git
// mutations in the source. Preparation derives no route and invokes no
// critic; it is not a review.
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readKernelVersion } from "./run.ts";
import { EMPTY_TREE, sanitizedGitEnv } from "./adapters/git-command.ts";

export const PREPARE_SUBJECT_USAGE = `usage:
  torture prepare-subject --source <repo> --base <commit> (--candidate <commit> | --current) [--temp-parent <dir>]

Creates a disposable review repository outside the source, at the exact
candidate. --current reproduces the source's current tracked and
non-ignored untracked state there as a temporary candidate commit. It
refuses tracked entries marked assume-unchanged or skip-worktree. The
preparation code does not write to the source. It reads no
intent, runs no declared checks and invokes no critic; that is
\`torture run\` (\`--prepare-only\` builds the packet without a critic).

The result is structured JSON. Exit 0: prepared, or prepared false with
problem no-reviewable-superproject-change (nothing reviewable; no subject is
kept). Exit 21: an expected preparation failure (problem names it). Exit 64:
usage error. Exit 1: an unexpected internal failure. A prepared result
carries an ownership record; the subject is the caller's to dispose of.`;

/** File beside the prepared repository that positively identifies it as a TORTURE-prepared subject. */
export const OWNERSHIP_MARKER = "torture-ownership.json";

export interface PrepareSubjectRequest {
  source: string;
  base?: string;
  snapshot?: boolean;
  candidate?: string;
  current?: boolean;
  tempParent?: string;
}

// "source" reads the user's repository as their own Git sees it, so their
// configuration still decides what is tracked, ignored and changed. "subject"
// builds the review repository under the kernel's rule (no global or system
// configuration or per-user attributes file), so the subject it reports clean
// is clean when the kernel reads it, and those user settings do not shape it.
// A subject command also carries the empty tree to read attributes from, so
// the candidate's own .gitattributes does not convert bytes while the subject
// is built, as the kernel reads attributes from the empty tree too.
export type GitScope = "source" | "subject";

export interface GitContext {
  scope: GitScope;
  attrSource?: string;
}

export type GitRunner = (cwd: string, args: string[], input?: Buffer, context?: GitContext) => Buffer;

export interface PrepareSubjectDependencies {
  runGit?: GitRunner;
  kernelVersionReader?: () => string;
}

export interface PrepareSubjectOutcome {
  exitCode: 0 | 1 | 21;
  result: Record<string, unknown>;
}

// Repository and index selectors inherited from the caller must never
// retarget clone mutations or even the source observations.
function gitEnvironment(context: GitContext): NodeJS.ProcessEnv {
  if (context.scope === "subject") {
    const env = sanitizedGitEnv();
    if (context.attrSource !== undefined) env.GIT_ATTR_SOURCE = context.attrSource;
    return env;
  }
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

export function runGit(cwd: string, args: string[], input?: Buffer, context: GitContext = { scope: "subject" }): Buffer {
  const result = spawnSync("git", args, { cwd, input, encoding: null, maxBuffer: 128 * 1024 * 1024, env: gitEnvironment(context) });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr?.toString() || result.error}`);
  }
  return result.stdout;
}

// An expected preparation failure the caller can act on. Anything else
// thrown during preparation is an internal error.
class PreparationFailure extends Error {
  readonly problem: string;
  constructor(problem: string, detail: string) {
    super(detail);
    this.problem = problem;
  }
}

function expect<T>(problem: string, detail: string, body: () => T): T {
  try {
    return body();
  } catch (error) {
    throw new PreparationFailure(problem, `${detail}: ${error instanceof Error ? error.message.trim() : String(error)}`);
  }
}

// Git clones a shallow source through its HEAD, branches and tags, so a commit
// that was only fetched stays behind. Recognize that before checkout, so no
// checkout failure is ever reinterpreted. A failed lookup in the clone is not
// proof of absence (Git also answers "missing" for storage it cannot read), so
// the source itself must first show the cause. Any other answer, or none, says
// nothing: checkout then proceeds and reports its own result.
function leftBehind(readSource: (cwd: string, args: string[]) => Buffer, git: (cwd: string, args: string[], input?: Buffer) => Buffer, source: string, repo: string, sourceHead: string, candidate: string): boolean {
  try {
    return readSource(source, ["rev-parse", "--is-shallow-repository"]).toString() === "true\n"
      && readSource(source, ["rev-list", "--max-count=1", candidate, "--not", "HEAD", "--branches", "--tags"]).toString() === `${candidate}\n`
      && git(repo, ["cat-file", "--batch-check=%(objectname)"], Buffer.from(`${sourceHead}\n${candidate}\n`)).toString() === `${sourceHead}\n${candidate} missing\n`;
  } catch {
    return false;
  }
}

/** Parse prepare-subject arguments; null is a usage error. */
export function parsePrepareSubjectArgs(argv: string[]): PrepareSubjectRequest | null {
  const values: Record<string, string> = {};
  let current = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--current") {
      if (current) return null;
      current = true;
      continue;
    }
    if (arg !== "--source" && arg !== "--base" && arg !== "--candidate" && arg !== "--temp-parent") return null;
    const value = argv[index + 1];
    const key = arg.slice(2);
    if (value === undefined || value.length === 0 || value.startsWith("--") || key in values) return null;
    values[key] = value;
    index += 1;
  }
  const { source, base, candidate } = values;
  if (source === undefined || base === undefined || current === (candidate !== undefined)) return null;
  return { source, base, candidate, current, tempParent: values["temp-parent"] };
}

export function prepareSubject(request: PrepareSubjectRequest, dependencies: PrepareSubjectDependencies = {}): PrepareSubjectOutcome {
  const runner = dependencies.runGit ?? runGit;
  const readSource = (cwd: string, args: string[]): Buffer => runner(cwd, args, undefined, { scope: "source" });
  // The empty tree of the source's object format, once it is known; the
  // subject is a clone of the source, so it has the same format.
  let attrSource: string | undefined;
  const git = (cwd: string, args: string[], input?: Buffer): Buffer => runner(cwd, args, input, { scope: "subject", attrSource });
  const preparationId = randomUUID();
  let kernelVersion: string;
  try {
    kernelVersion = (dependencies.kernelVersionReader ?? readKernelVersion)();
  } catch {
    return failure(21, { preparationId }, "kernel-version-unavailable", "the kernel cannot determine its own version; a prepared subject must name the kernel that made it");
  }
  const known: Record<string, unknown> = { preparationId, kernelVersion };
  let temp: string | undefined;
  try {
    const source = expect("source-unavailable", "source cannot be resolved", () => realpathSync(path.resolve(request.source)));
    known.source = source;
    const sourceRoot = expect("source-not-repository", "source is not a Git repository", () => realpathSync(readSource(source, ["rev-parse", "--show-toplevel"]).toString().trim()));
    if (source !== sourceRoot) throw new PreparationFailure("source-not-repository-root", `source must be the Git repository root (${sourceRoot})`);
    const objectFormat = readSource(source, ["rev-parse", "--show-object-format"]).toString().trim();
    attrSource = EMPTY_TREE[objectFormat === "sha256" ? "sha256" : "sha1"];
    if (request.snapshot && (request.base !== undefined || request.current || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(request.candidate ?? ""))) {
      throw new PreparationFailure("invalid-snapshot", "Snapshot requires a full commit and no base or working state");
    }
    const base = request.snapshot ? undefined : expect("invalid-base", "base does not resolve to a commit", () => readSource(source, ["rev-parse", "--verify", `${request.base}^{commit}`]).toString().trim());
    const sourceHead = expect("source-head-unavailable", "source HEAD does not resolve to a commit", () => readSource(source, ["rev-parse", "--verify", "HEAD^{commit}"]).toString().trim());
    const originalCandidate = request.current
      ? sourceHead
      : expect("invalid-candidate", "candidate does not resolve to a commit", () => readSource(source, ["rev-parse", "--verify", `${request.candidate}^{commit}`]).toString().trim());
    if (base !== undefined) expect("invalid-range", "base is not an ancestor of the candidate", () => readSource(source, ["merge-base", "--is-ancestor", base, originalCandidate]));
    else if (originalCandidate !== request.candidate) throw new PreparationFailure("invalid-snapshot", "Expected a commit object");
    Object.assign(known, base === undefined ? { mode: "snapshot", originalCandidate, sourceHead } : { base, originalCandidate, sourceHead });
    if (request.current) {
      const indexEntries = expect("source-index-unavailable", "cannot inspect tracked source index flags", () => readSource(source, ["ls-files", "-v", "-z"]));
      const flagged = indexEntries.toString().split("\0").find((entry) => /^[a-zS] /.test(entry));
      if (flagged !== undefined) {
        throw new PreparationFailure("unsafe-current-index-flags", `Git marks ${JSON.stringify(flagged.slice(2))} assume-unchanged or skip-worktree. Use a checkout without these flags for --current, or review committed changes instead.`);
      }
    }
    // Require an existing parent so a rejected path can never create
    // directories in the source. realpath also resolves symlinked ancestors
    // before the check, and the subject is created under the resolved path.
    const parent = expect("invalid-temp-parent", "temporary parent cannot be resolved", () => realpathSync(path.resolve(request.tempParent ?? tmpdir())));
    if (!statSync(parent).isDirectory()) throw new PreparationFailure("invalid-temp-parent", `temporary parent is not a directory: ${parent}`);
    if (parent === source || parent.startsWith(`${source}${path.sep}`)) {
      throw new PreparationFailure("temp-parent-inside-source", "temporary parent must be outside the source repository");
    }
    temp = mkdtempSync(path.join(parent, "torture-review-"));
    // The ownership record is written before anything else lands in the
    // subject. Once it is written, the subject is positively identifiable
    // without trusting its name or location. A failure between mkdtemp and
    // this write can leave an unmarked directory; that is never TORTURE-owned
    // merely because it looks like one, and a leak beats unsafe deletion.
    const ownership = { marker: path.join(temp, OWNERSHIP_MARKER), token: randomBytes(32).toString("hex"), root: temp };
    writeFileSync(ownership.marker, `${JSON.stringify({ kind: "torture-prepared-subject", preparationId, token: ownership.token, root: temp, source, kernelVersion, createdAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    const repo = path.join(temp, "repo");
    git(parent, ["clone", "--quiet", "--no-hardlinks", "--", source, repo]);
    if (request.snapshot && leftBehind(readSource, git, source, repo, sourceHead, originalCandidate)) {
      throw new PreparationFailure("unrepresentable-source-state", `the source is shallow and its HEAD, branches and tags do not reach snapshot commit ${originalCandidate}, so a disposable clone does not receive it; Git could not find it there. The source was not changed. To review this commit, fetch it with its full history (without --depth) into a new disposable repository, set that repository's HEAD to the commit, and use it as the source.`);
    }
    git(repo, ["checkout", "--quiet", "--detach", originalCandidate]);
    // macOS Finder can write .DS_Store into any directory it shows. Ignore it
    // in this disposable clone's own exclude file, so Finder metadata does
    // not make the subject unclean. The file is not in the candidate tree or
    // the packet and no user configuration changes. An exclude rule hides
    // only untracked files, so a .DS_Store the candidate tracks is still
    // reviewed, and --current force-stages the untracked paths the source
    // selects. Finder writes .DS_Store only as a file, so the negated
    // directory rule keeps a directory by that name, and what it holds,
    // visible to every cleanliness check.
    const exclude = path.resolve(repo, git(repo, ["rev-parse", "--git-path", "info/exclude"]).toString().trim());
    mkdirSync(path.dirname(exclude), { recursive: true });
    appendFileSync(exclude, "\n# Added by TORTURE preparation: macOS Finder metadata files, not directories\n.DS_Store\n!.DS_Store/\n");
    let candidate = originalCandidate;
    let includedUntracked: string[] = [];
    const omittedEvidence: string[] = [];
    if (request.current) {
      const expectedFinalGitlinks = new Map<string, string>();
      for (const entry of readSource(source, ["ls-files", "--stage", "-z"]).toString().split("\0").filter(Boolean)) {
        const match = /^160000 ([0-9a-f]{40,64}) 0\t([\s\S]+)$/.exec(entry);
        if (!match) continue;
        const [, indexCommit, relative] = match as unknown as [string, string, string];
        const subRepo = path.join(source, relative);
        // The index identifies possible gitlinks, but the working path may now
        // be a file, symlink, or deletion. The patch supplies that final entry.
        if (!lstatSync(subRepo, { throwIfNoEntry: false })?.isDirectory()) continue;
        let expected = indexCommit;
        if (existsSync(path.join(subRepo, ".git"))) {
          expected = readSource(subRepo, ["rev-parse", "HEAD"]).toString().trim();
          const nestedStatus = readSource(subRepo, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]).toString();
          if (nestedStatus) omittedEvidence.push(`dirty working state in submodule ${JSON.stringify(relative)} is excluded from the superproject candidate`);
        }
        expectedFinalGitlinks.set(relative, expected);
      }
      // HEAD-to-worktree captures the final tracked state across both index and worktree.
      const patch = readSource(source, [
        "-c", "diff.noprefix=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color",
        "--src-prefix=a/", "--dst-prefix=b/", "--ignore-submodules=dirty", "--submodule=short",
        "--unified=3", "--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= ",
        "--binary", "--full-index", "HEAD", "--"
      ]);
      // Stage the patch as well as applying it. This preserves explicitly
      // tracked additions even when their paths match an ignore rule.
      if (patch.length) git(repo, ["apply", "--index", "--binary", "--whitespace=nowarn", "-"], patch);
      const untracked = readSource(source, ["ls-files", "--others", "--exclude-standard", "-z"]).toString().split("\0").filter(Boolean);
      for (const relative of untracked) {
        const from = path.join(source, relative);
        const to = path.join(repo, relative);
        mkdirSync(path.dirname(to), { recursive: true });
        if (lstatSync(from).isSymbolicLink()) {
          symlinkSync(readlinkSync(from), to);
        } else {
          cpSync(from, to, { recursive: true, dereference: false });
        }
      }
      includedUntracked = untracked;
      if (untracked.length) {
        // Source decides which paths are untracked and admissible. Clone-side
        // ignore rules may differ, so force-stage exactly those selected paths.
        git(repo, ["--literal-pathspecs", "add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], Buffer.from(`${untracked.join("\0")}\0`));
      }
      const tree = git(repo, ["write-tree"]).toString().trim();
      const originalTree = git(repo, ["rev-parse", `${originalCandidate}^{tree}`]).toString().trim();
      if (tree === originalTree) {
        if (!omittedEvidence.length) {
          throw new PreparationFailure("no-reviewable-change", "current source state has no reviewable change from HEAD; select a committed candidate");
        }
        // Nothing reviewable: a successful no-op that keeps no subject.
        rmSync(temp, { recursive: true, force: true });
        temp = undefined;
        return {
          exitCode: 0,
          result: { ...known, prepared: false, problem: "no-reviewable-superproject-change", omittedEvidence, exitCode: 0 }
        };
      }
      candidate = git(repo, [
        "-c", "user.name=TORTURE review", "-c", "user.email=review@localhost", "-c", "commit.gpgsign=false",
        "commit-tree", tree, "-p", originalCandidate, "-m", "Temporary TORTURE review candidate"
      ]).toString().trim();
      git(repo, ["update-ref", "HEAD", candidate, originalCandidate]);
      if (git(repo, ["rev-parse", `${candidate}^{tree}`]).toString().trim() !== tree) throw new Error("temporary candidate tree differs from prepared index");
      const candidatePaths = new Set(git(repo, ["ls-tree", "-r", "--name-only", "-z", candidate]).toString().split("\0").filter(Boolean));
      for (const relative of untracked) {
        if (!candidatePaths.has(relative)) throw new PreparationFailure("unrepresentable-source-state", `source-selected untracked path missing from candidate: ${relative}`);
      }
      for (const [relative, expected] of expectedFinalGitlinks) {
        const treeLine = git(repo, ["ls-tree", candidate, "--", relative]).toString().trim();
        const actual = /^160000 commit ([0-9a-f]{40,64})\t/.exec(treeLine)?.[1];
        if (actual !== expected) throw new PreparationFailure("unrepresentable-source-state", `submodule state cannot be represented in candidate: ${relative}`);
      }
    }
    const status = git(repo, ["status", "--porcelain", "--untracked-files=all"]).toString();
    if (status) throw new PreparationFailure("unrepresentable-source-state", `temporary review repository is not clean: ${status}`);
    if (git(repo, ["rev-parse", "HEAD"]).toString().trim() !== candidate) throw new Error("temporary review HEAD differs from candidate");
    // The tree id is the stable identity of the reviewed content; a temporary
    // commit id also depends on when it was made.
    const candidateTree = git(repo, ["rev-parse", `${candidate}^{tree}`]).toString().trim();
    const result = {
      ...known, repo, temp, candidate, candidateTree,
      prepared: true, temporaryCommit: Boolean(request.current), includedUntracked, omittedEvidence, ownership, exitCode: 0
    };
    writeFileSync(path.join(temp, "preparation.json"), `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
    return { exitCode: 0, result };
  } catch (error) {
    // Failed partial preparation state is disposed of by its creator.
    if (temp !== undefined) rmSync(temp, { recursive: true, force: true });
    if (error instanceof PreparationFailure) return failure(21, known, error.problem, error.message);
    return failure(1, known, "internal-error", error instanceof Error ? error.message : String(error));
  }
}

function failure(exitCode: 1 | 21, known: Record<string, unknown>, problem: string, detail: string): PrepareSubjectOutcome {
  return { exitCode, result: { ...known, prepared: false, problem, detail, exitCode } };
}
