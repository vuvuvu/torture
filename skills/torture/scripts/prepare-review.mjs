#!/usr/bin/env node
// Prepare one disposable Git review repository. Never run Git mutations in source.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Repository and index selectors inherited from the caller must never retarget
// clone mutations or even the source observations.
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
gitEnv.GIT_OPTIONAL_LOCKS = '0';

function git(cwd, args, input) {
  const result = spawnSync('git', args, {
    cwd, input, encoding: null, maxBuffer: 128 * 1024 * 1024,
    env: gitEnv
  });
  if (result.error || result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr?.toString() || result.error}`);
  return result.stdout;
}

function argsOf(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!['--source', '--base', '--candidate', '--temp-parent', '--current'].includes(key) || (key === '--current' ? false : !argv[i + 1])) {
      throw new Error('usage: prepare-review.mjs --source PATH --base COMMIT [--candidate COMMIT | --current] [--temp-parent PATH]');
    }
    if (key === '--current') { args.current = true; i--; continue; }
    args[key.slice(2)] = argv[i + 1];
  }
  if (!args.source || !args.base || Boolean(args.current) === Boolean(args.candidate)) throw new Error('supply source, base, and exactly one of --candidate or --current');
  return args;
}

const args = argsOf(process.argv.slice(2));
const source = realpathSync(path.resolve(args.source));
const sourceRoot = realpathSync(git(source, ['rev-parse', '--show-toplevel']).toString().trim());
if (source !== sourceRoot) throw new Error('source must be the Git repository root');
const base = git(source, ['rev-parse', '--verify', `${args.base}^{commit}`]).toString().trim();
const sourceHead = git(source, ['rev-parse', 'HEAD']).toString().trim();
const originalCandidate = args.current ? sourceHead : git(source, ['rev-parse', '--verify', `${args.candidate}^{commit}`]).toString().trim();
git(source, ['merge-base', '--is-ancestor', base, originalCandidate]);
const parent = path.resolve(args['temp-parent'] || tmpdir());
// Require an existing parent so a rejected path can never create directories
// in the source. realpath also resolves symlinked ancestors before the check.
const realParent = realpathSync(parent);
if (realParent === source || realParent.startsWith(`${source}${path.sep}`)) throw new Error('temporary parent must be outside the source repository');
const temp = mkdtempSync(path.join(parent, 'torture-review-'));
const repo = path.join(temp, 'repo');
try {
  git(parent, ['clone', '--quiet', '--no-hardlinks', '--', source, repo]);
  git(repo, ['checkout', '--quiet', '--detach', originalCandidate]);
  let candidate = originalCandidate;
  let includedUntracked = [];
  const omittedEvidence = [];
  let noReviewableSuperprojectChange = false;
  if (args.current) {
    const expectedFinalGitlinks = new Map();
    for (const entry of git(source, ['ls-files', '--stage', '-z']).toString().split('\0').filter(Boolean)) {
      const match = /^160000 ([0-9a-f]{40,64}) 0\t([\s\S]+)$/.exec(entry);
      if (!match) continue;
      const [, indexCommit, relative] = match;
      const subRepo = path.join(source, relative);
      // The index identifies possible gitlinks, but the working path may now
      // be a file, symlink, or deletion. The patch supplies that final entry.
      if (!lstatSync(subRepo, { throwIfNoEntry: false })?.isDirectory()) continue;
      let expected = indexCommit;
      if (existsSync(path.join(subRepo, '.git'))) {
        expected = git(subRepo, ['rev-parse', 'HEAD']).toString().trim();
        const nestedStatus = git(subRepo, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none']).toString();
        if (nestedStatus) omittedEvidence.push(`dirty working state in submodule ${JSON.stringify(relative)} is excluded from the superproject candidate`);
      }
      expectedFinalGitlinks.set(relative, expected);
    }
    // HEAD-to-worktree captures the final tracked state across both index and worktree.
    const patch = git(source, [
      '-c', 'diff.noprefix=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
      '--src-prefix=a/', '--dst-prefix=b/', '--ignore-submodules=dirty', '--submodule=short',
      '--unified=3', '--output-indicator-new=+', '--output-indicator-old=-', '--output-indicator-context= ',
      '--binary', '--full-index', 'HEAD', '--'
    ]);
    // Stage the patch as well as applying it. This preserves explicitly
    // tracked additions even when their paths match an ignore rule.
    if (patch.length) git(repo, ['apply', '--index', '--binary', '--whitespace=nowarn', '-'], patch);
    const untracked = git(source, ['ls-files', '--others', '--exclude-standard', '-z']).toString().split('\0').filter(Boolean);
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
      git(repo, ['--literal-pathspecs', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'],
        Buffer.from(`${untracked.join('\0')}\0`));
    }
    const tree = git(repo, ['write-tree']).toString().trim();
    const originalTree = git(repo, ['rev-parse', `${originalCandidate}^{tree}`]).toString().trim();
    if (tree === originalTree) {
      if (!omittedEvidence.length) throw new Error('current source state has no reviewable change from HEAD; select a committed candidate');
      noReviewableSuperprojectChange = true;
    } else {
      candidate = git(repo, [
        '-c', 'user.name=TORTURE review', '-c', 'user.email=review@localhost', '-c', 'commit.gpgsign=false',
        'commit-tree', tree, '-p', originalCandidate, '-m', 'Temporary TORTURE review candidate'
      ]).toString().trim();
      git(repo, ['update-ref', 'HEAD', candidate, originalCandidate]);
      if (git(repo, ['rev-parse', `${candidate}^{tree}`]).toString().trim() !== tree) throw new Error('temporary candidate tree differs from prepared index');
      const candidatePaths = new Set(git(repo, ['ls-tree', '-r', '--name-only', '-z', candidate]).toString().split('\0').filter(Boolean));
      for (const relative of untracked) {
        if (!candidatePaths.has(relative)) throw new Error(`source-selected untracked path missing from candidate: ${relative}`);
      }
      for (const [relative, expected] of expectedFinalGitlinks) {
        const treeLine = git(repo, ['ls-tree', candidate, '--', relative]).toString().trim();
        const actual = /^160000 commit ([0-9a-f]{40,64})\t/.exec(treeLine)?.[1];
        if (actual !== expected) throw new Error(`submodule state cannot be represented in candidate: ${relative}`);
      }
    }
  }
  const status = git(repo, ['status', '--porcelain', '--untracked-files=all']).toString();
  if (status) throw new Error(`temporary review repository is not clean: ${status}`);
  if (git(repo, ['rev-parse', 'HEAD']).toString().trim() !== candidate) throw new Error('temporary review HEAD differs from candidate');
  // The tree id is the stable identity of the reviewed content; a temporary
  // commit id also depends on when it was made.
  const candidateTree = git(repo, ['rev-parse', `${candidate}^{tree}`]).toString().trim();
  const result = noReviewableSuperprojectChange
    ? { source, base, originalCandidate, prepared: false, problem: 'no-reviewable-superproject-change', omittedEvidence }
    : { source, repo, temp, base, candidate, candidateTree, originalCandidate, prepared: true, temporaryCommit: Boolean(args.current), includedUntracked, omittedEvidence };
  if (noReviewableSuperprojectChange) rmSync(temp, { recursive: true, force: true });
  else writeFileSync(path.join(temp, 'preparation.json'), `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  rmSync(temp, { recursive: true, force: true });
  throw error;
}
