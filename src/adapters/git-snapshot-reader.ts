import { computeContentSha256 } from "../core/canonical.ts";
import { snapshotContentViolations } from "../core/snapshot.ts";
import type { SnapshotSubject } from "../core/types.ts";
import type { DeclaredCheck, EvidenceResult, EvidenceSet, SupportingContent, SupportingFileSelector } from "../core/types.ts";
import type { CheckCapturePort } from "../ports/evidence-capture.ts";
import type { BeforeChecks, EvidenceOutcome, SnapshotReaderPort, SubjectRef, WorkspaceObservation } from "../ports/snapshot-reader.ts";
import { runDeclaredChecks } from "./check-runner.ts";
import { EVIDENCE_DIFF_OPTIONS, runGit, runGitEvidence } from "./git-command.ts";

const OBSERVATION_BOUND = 480;
const NOT_UTF8_DETAIL = "Git output is not valid UTF-8; the packet carries text only and does not substitute replacement characters for the subject's bytes";

function boundObservationText(text: string): string {
  return text.trim().slice(0, OBSERVATION_BOUND);
}

function resolveRepoFacts(repo: string): { ok: boolean; repoPath?: string; detail?: string } {
  const toplevel = runGit(["rev-parse", "--show-toplevel"], repo);
  if (toplevel.exitStatus !== 0) {
    return { ok: false, detail: toplevel.stderr.trim() };
  }
  return { ok: true, repoPath: toplevel.stdout.trim() };
}

export function createGitSnapshotReader(): SnapshotReaderPort {
  return {
    validateRange(subject: SubjectRef): { ok: boolean; problems: { label: string; problem: string; detail: string }[] } {
      const facts = resolveRepoFacts(subject.repo);
      if (!facts.ok) {
        return { ok: false, problems: [{ label: "repo", problem: "not-a-git-repo", detail: facts.detail ?? "" }] };
      }
      const repoPath = facts.repoPath as string;
      const problems: { label: string; problem: string; detail: string }[] = [];
      for (const [label, sha] of [["base", subject.base], ["candidate", subject.candidate]] as const) {
        const probe = runGit(["cat-file", "-e", `${sha}^{commit}`], repoPath);
        if (probe.exitStatus !== 0) {
          problems.push({ label, problem: "missing-commit", detail: `${sha} is not a commit object in the repository` });
        }
      }
      if (problems.length === 0) {
        const ancestry = runGit(["merge-base", "--is-ancestor", subject.base, subject.candidate], repoPath);
        if (ancestry.exitStatus !== 0) {
          problems.push({ label: "range", problem: "base-not-ancestor", detail: `${subject.base} is not an ancestor of ${subject.candidate}` });
        }
      }
      return { ok: problems.length === 0, problems };
    },

    readEvidence(request): EvidenceOutcome {
      const facts = resolveRepoFacts(request.repo);
      if (!facts.ok) {
        return { ok: false, problem: "repo-unavailable", detail: facts.detail };
      }
      const repoPath = facts.repoPath as string;
      const range = this.validateRange({ repo: request.repo, base: request.base, candidate: request.candidate });
      if (!range.ok) {
        return { ok: false, problem: "invalid-range", detail: JSON.stringify(range.problems) };
      }
      // Read the superproject gitlink transition regardless of ambient
      // diff.ignoreSubmodules or diff.submodule configuration.
      const submoduleDiff = [...EVIDENCE_DIFF_OPTIONS, "--ignore-submodules=none", "--submodule=short"];
      const changed = runGitEvidence(["diff", ...submoduleDiff, "--name-only", request.base, request.candidate], repoPath);
      const diff = runGitEvidence(["diff", ...submoduleDiff, "--unified=3", request.base, request.candidate], repoPath);
      const diffStat = runGitEvidence(["diff", ...submoduleDiff, "--stat", request.base, request.candidate], repoPath);
      if (changed.exitStatus !== 0 || diff.exitStatus !== 0 || diffStat.exitStatus !== 0) {
        return { ok: false, problem: "diff-capture-failed" };
      }
      // Packet text must be the bytes Git wrote. A text file with bytes that
      // are not UTF-8 stops the cycle here, before any check runs, rather
      // than reaching the critic and the packet hash as U+FFFD.
      for (const [field, captured] of [["changedFiles", changed], ["diff", diff], ["diffStat", diffStat]] as const) {
        if (!captured.stdoutIsUtf8) {
          return { ok: false, problem: "evidence-not-utf8", detail: `${field}: ${NOT_UTF8_DETAIL}` };
        }
      }
      const tree = runGit(["rev-parse", `${request.candidate}^{tree}`], repoPath);
      if (tree.exitStatus !== 0) {
        return { ok: false, problem: "candidate-tree-unavailable", detail: tree.stderr.trim() };
      }
      const changedFiles = changed.stdout.split("\n").filter((line) => line.length > 0);
      if (changedFiles.length === 0) {
        return { ok: false, problem: "empty-diff", detail: "the candidate commit does not change the base commit; there is nothing to review" };
      }
      // Required supporting content comes from the pinned candidate, not from
      // check output, so it is resolved before any declared check executes.
      const supportingContents: SupportingContent[] = [];
      for (const selection of request.supportingFiles) {
        const read = readSupportingContent({ repo: repoPath, candidate: request.candidate, selection });
        if (!read.ok) {
          return { ok: false, problem: "supporting-content", detail: `${selection.path}: ${read.problem}${read.detail ? `: ${read.detail}` : ""}` };
        }
        supportingContents.push({
          path: selection.path,
          selection: read.selection,
          content: read.content,
          includedContentSha256: computeContentSha256(read.content)
        });
      }
      const captured = { candidateTree: tree.stdout.trim(), diff: diff.stdout, diffStat: diffStat.stdout, changedFiles, supportingContents };
      const refused = request.beforeChecks?.(captured) ?? null;
      if (refused !== null) return { ok: false, ...refused };
      const checks = runDeclaredChecks({ repo: repoPath, candidate: request.candidate, checks: request.checks, capture: request.capture });
      if (!checks.ok) {
        return { ok: false, problem: checks.problem ?? "checks-failed", detail: checks.detail };
      }
      const evidence: EvidenceSet = { ...captured, checkEvidence: checks.checkEvidence };
      return { ok: true, evidence };
    },

    observeWorkspace(repo: string): WorkspaceObservation {
      const toplevel = runGit(["rev-parse", "--show-toplevel"], repo);
      if (toplevel.exitStatus !== 0) {
        return { kind: "unavailable", reason: "repo-unavailable", detail: boundObservationText(toplevel.stderr) };
      }
      const repoRoot = toplevel.stdout.trim();
      const head = runGit(["rev-parse", "HEAD"], repoRoot);
      if (head.exitStatus !== 0) {
        return { kind: "unavailable", reason: "head-unavailable", detail: boundObservationText(head.stderr) };
      }
      // Do not let ambient status.showUntrackedFiles configuration weaken the
      // prepared-workspace contract. Ignored files remain outside the claim.
      const status = runGit(["status", "--porcelain", "--untracked-files=all"], repoRoot);
      if (status.exitStatus !== 0) {
        return { kind: "unavailable", reason: "status-unavailable", detail: boundObservationText(status.stderr) };
      }
      const porcelain = status.stdout.slice(0, OBSERVATION_BOUND);
      return {
        kind: "observed",
        repoRoot,
        head: head.stdout.trim(),
        clean: porcelain.trim().length === 0,
        status: porcelain
      };
    }
  };
}

type ReadContentOutcome =
  | { ok: true; content: string; selection: { kind: "full-file" } | { kind: "line-range"; startLine: number; endLine: number } }
  | { ok: false; problem: string; detail?: string };

function readSupportingContent({ repo, candidate, selection, blob }: { repo: string; candidate: string; selection: SupportingFileSelector; blob?: string }): ReadContentOutcome {
  const shown = blob === undefined ? runGitEvidence(["show", `${candidate}:${selection.path}`], repo)
    : runGitEvidence(["--no-replace-objects", "cat-file", "blob", blob], repo, { GIT_NO_LAZY_FETCH: "1" });
  if (shown.exitStatus !== 0) {
    return { ok: false, problem: "path-not-in-candidate", detail: `${selection.path} does not exist in commit ${candidate}` };
  }
  // The whole file is decoded before a line range is cut from it, so a range
  // never hides that the selected file is not text the packet can hold.
  const content = shown.stdout;
  if (blob && (!shown.stdoutIsUtf8 || content.includes("\0"))) return { ok: false, problem: "unsafe-or-non-utf8-blob" };
  if (!shown.stdoutIsUtf8) return { ok: false, problem: "content-not-utf8", detail: NOT_UTF8_DETAIL };
  const startLine = selection.startLine;
  const endLine = selection.endLine;
  if (startLine === undefined && endLine === undefined) {
    return { ok: true, content, selection: { kind: "full-file" } };
  }
  if (
    typeof startLine !== "number" || !Number.isSafeInteger(startLine) || startLine < 1 ||
    typeof endLine !== "number" || !Number.isSafeInteger(endLine) || endLine < startLine
  ) {
    return { ok: false, problem: "invalid-line-range", detail: `startLine=${String(startLine)}, endLine=${String(endLine)}` };
  }
  const lines = content.split("\n");
  if (endLine > lines.length || (blob && endLine === lines.length && content.endsWith("\n"))) {
    return { ok: false, problem: "line-range-past-eof", detail: `endLine ${endLine} exceeds ${lines.length} lines` };
  }
  return {
    ok: true,
    content: lines.slice(startLine - 1, endLine).join("\n"),
    selection: { kind: "line-range", startLine, endLine }
  };
}

export type { DeclaredCheck, EvidenceResult };

type SnapshotEvidence = Omit<EvidenceSet, "diff" | "diffStat" | "changedFiles">;

export function readSnapshotEvidence(repo: string, subject: SnapshotSubject, checks: DeclaredCheck[], beforeChecks?: BeforeChecks<Omit<SnapshotEvidence, "checkEvidence">>, capture?: CheckCapturePort):
  | { ok: true; evidence: SnapshotEvidence }
  | { ok: false; problem: string; detail?: string } {
  const git = (args: string[]) => runGit(["--no-replace-objects", ...args], repo, { GIT_NO_LAZY_FETCH: "1" });
  const commit = git(["cat-file", "-t", subject.commit]);
  const tree = git(["rev-parse", "--verify", `${subject.commit}^{tree}`]);
  if (commit.exitStatus !== 0 || commit.stdout.trim() !== "commit" || tree.exitStatus !== 0 || tree.stdout.trim() !== subject.tree) {
    return { ok: false, problem: "snapshot-revision-mismatch" };
  }
  const supportingContents: SupportingContent[] = [];
  for (const file of subject.files) {
    const entry = git(["--literal-pathspecs", "ls-tree", "-z", subject.tree, "--", file.path]);
    if (entry.exitStatus !== 0 || !["100644", "100755"].some(mode => entry.stdout === `${mode} blob ${file.blob}\t${file.path}\0`)) {
      return { ok: false, problem: "snapshot-blob-mismatch", detail: file.path };
    }
    const read = readSupportingContent({ repo, candidate: subject.commit, selection: file, blob: file.blob });
    if (!read.ok) return { ok: false, problem: read.problem, detail: file.path };
    supportingContents.push({ path: file.path, selection: read.selection, content: read.content, includedContentSha256: computeContentSha256(read.content) });
  }
  const gaps = snapshotContentViolations(subject, supportingContents);
  if (gaps.length) return { ok: false, problem: "snapshot-evidence-gap", detail: gaps[0]?.detail };
  const captured = { candidateTree: subject.tree, supportingContents };
  const refused = beforeChecks?.(captured) ?? null;
  if (refused !== null) return { ok: false, ...refused };
  const result = runDeclaredChecks({ repo, candidate: subject.commit, checks, snapshot: true, capture });
  if (!result.ok) return { ok: false, problem: result.problem ?? "checks-failed", detail: result.detail };
  return { ok: true, evidence: { ...captured, checkEvidence: result.checkEvidence } };
}
