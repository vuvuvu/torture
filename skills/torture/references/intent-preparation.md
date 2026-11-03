# Intent preparation

The human states the goal. The caller turns it into standalone review intent so the critic needs no worker conversation.

Intent carries two authorities. `mission` and `acceptanceCriteria` are the caller's obligation: what was required. `workerClaims` are the worker's explicit claims: what it says it accomplished. Keep them separate even when you are both caller and worker. Set `intentSource` truthfully: `verbatim-request` only when the mission restates the human's own request and you include that request word for word as `callerRequest`; `harness` when a harness supplied the requirement; otherwise `worker-reformulation`. Whenever you have the human's request, include it verbatim as `callerRequest`, so the critic can see whether the mission narrowed it. Never narrow the mission or criteria to match what was built; state gaps in `workerClaims`, `knownRisks` or `omittedEvidence` instead.

`workerClaims` must be non-empty. When reviewing another worker's change and no explicit claims are available, ask for the missing worker account before running a review. Do not invent claims from the implementation to pass validation. When you are also the worker, state your own actual claims explicitly and keep them separate from the caller's requirements.

Each `acceptanceCriteria` and `workerClaims` entry is one criterion or one claim that can be assessed on its own. The critic gives every entry its own verdict and cites it by its zero-based position in the array, not by any label in its text, so an entry that is not a criterion or claim (a heading, a pasted message, a summary of the others) shifts or drops verdicts and can make the judgment invalid.

A commit message, PR description or other worker-authored text is not caller authority. It says what the worker intended or claims to have done, and a review must not let the worker define, or quietly narrow, the standard its own work is judged by. Do not copy such text wholesale into `mission`, `callerRequest` or an extra `workerClaims` entry just to keep it; a source label does not change what the field means. State each claim it makes as its own `workerClaims` entry, which stays untrusted. Only the human's own request, word for word, goes in `callerRequest`, under the `intentSource` rules above. Without that request, a mission you reconstruct from the worker's text is declared `worker-reformulation`: it is your reading, not authenticated caller intent. Keep the source text with your own preparation records, outside the review repository. If relevant source text is already a file in the candidate, such as a changelog entry, you may admit that file as a supporting file. Do not present text from outside the candidate as evidence, and do not use `mission` or `acceptanceCriteria` to stand in for source material you cannot admit. If the critic needs source text it cannot see for a material check, for example whether the claims faithfully represent what the worker said, disclose that in `omittedEvidence`.

## Select and prepare the subject

Inspect the requested source state and actual diff. Choose a full base commit that is an ancestor of the candidate and makes the requested change visible. For current uncommitted work, the source `HEAD` is the base for the working-file delta; an earlier ancestor may be appropriate if the mission also covers earlier commits. Do not default to `HEAD~1`.

Use the installed `torture prepare-subject` command. It creates the subject under the OS temporary directory, or under `--temp-parent`, an existing directory outside the source repository:

```sh
torture prepare-subject --source /absolute/source/repo --base BASE_COMMIT --current
```

For a specified committed candidate:

```sh
torture prepare-subject --source /absolute/source/repo --base BASE_COMMIT --candidate CANDIDATE_COMMIT
```

The bundled `scripts/prepare-review.mjs` takes the same arguments and returns the same result; it runs `torture prepare-subject` from its own package, or the `torture` executable on `PATH`.

If the user asks about current work and the source has no uncommitted superproject change, use committed-candidate mode with the current `HEAD` and a base that exposes the requested implementation. Current-state mode requires a reviewable superproject tree delta from `HEAD`.

When a candidate is prepared, the command exits 0 and returns JSON with `prepared: true`, `preparationId`, `kernelVersion`, `source`, `sourceHead`, `repo`, `temp`, `base`, `candidate`, `candidateTree`, `originalCandidate`, `temporaryCommit`, `includedUntracked`, `omittedEvidence`, and `ownership`. `repo` is the review repository to name in the intent; `temp` is the whole prepared subject around it. `ownership` (`marker`, `token`, `root`) is a positive record that this preparation created `root`: the marker file beside the review repository holds the same token. Persist the complete `prepare-subject` JSON result to a file outside the prepared subject. Handoff and cleanup consume that complete result; `ownership` within it is the disposal identity. The subject is yours to dispose of with `torture cleanup-subject --preparation <prepare-subject-result.json>` (a file path, not inline JSON), which removes it only when its marker matches. Only a subject whose marker matches is owned. A leftover directory without a matching marker is never treated as owned, whatever its name. It clones to a temporary directory outside source. Current-state mode applies the final tracked worktree diff across both staged and unstaged changes, copies all non-ignored untracked files, and makes an ephemeral commit in the clone. Committed-candidate mode ignores the source worktree and checks out the requested commit. Neither mode mutates the source repository. The caller must inspect whether included files match the requested scope; a full current-state commit may contain unrelated changes. `candidateTree` is the stable identity of the reviewed content (a temporary commit id changes each run); the kernel binds it into the packet and receipt. Copy every `omittedEvidence` entry from the preparation result into the intent verbatim; the kernel cannot see preparation and relies on that disclosure.

The selected final superproject tree entry controls each path. A path indexed as a gitlink may instead end as a file, symlink, or deletion; only a retained gitlink is represented by its commit ID. Preparation does not include uncommitted files inside a submodule. For initialized submodules whose dirty working state it observes, it reports the exclusion in `omittedEvidence`. If this is the only working change, it exits 0 with `prepared: false`, `problem: "no-reviewable-superproject-change"`, and the omission, without a candidate, and keeps no subject. The caller decides whether that omitted state matters; if it does, include it as separate evidence when possible or narrow or block the claim. Do not ask the user to commit source work merely to satisfy review setup.

Ignored, untracked files are excluded by default. A file explicitly staged in the source index remains tracked for this purpose even if it matches an ignore rule. Check whether any other ignored file materially affects the requested review; if so, explicitly incorporate it into a review candidate with a disclosed method, or list it as omitted evidence and narrow or block the claim. Do not call a candidate complete when material files are absent. If preparation fails, it exits 21 with `prepared: false` and a `problem` code (for example `invalid-range`, `no-reviewable-change` or `unrepresentable-source-state`) and `detail`, and keeps no subject; report what could not be prepared. Exit 64 is a usage error and exit 1 an unexpected internal error. A preparation failure is not a review and has no route.

The review repository must have `HEAD` at `candidate` and empty `git status --porcelain --untracked-files=all` output. This rule applies to the temporary review repository, not the user's source workspace. Keep the review repository available until the review and receipt verification finish. The ephemeral commit is not a source commit and must not be pushed.

## Construct intent

Write `intent.json` outside the review repository:

```json
{
  "intentVersion": "2",
  "repo": "/absolute/path/to/temporary/review-repo",
  "base": "1111111111111111111111111111111111111111",
  "candidate": "2222222222222222222222222222222222222222",
  "mission": "Retry HTTP 503 responses without changing other response behavior.",
  "acceptanceCriteria": [
    "503 responses are retried at most twice",
    "Successful responses are not retried",
    "Other error responses retain their existing behavior"
  ],
  "intentSource": "verbatim-request",
  "callerRequest": "Retry HTTP 503 responses without changing other response behavior.",
  "workerClaims": [
    "Only 503 responses are retried, at most twice",
    "Added tests covering 503, 200 and 500 responses"
  ],
  "checks": [{ "command": "npm ci && npm test" }],
  "supportingFiles": [{ "path": "src/retry-policy.ts" }],
  "knownRisks": [],
  "omittedEvidence": []
}
```

Replace example values with observed facts. At least one meaningful check is required. Each check runs in its own fresh extraction of committed candidate files without `.git` or preinstalled `node_modules`, so put dependency setup in the same command, for example `npm ci && npm test`. Select relevant supporting files from the candidate, including unchanged context when necessary. Record consequential omissions in `omittedEvidence` and known limitations in `knownRisks`.

### Choose evidence that could expose failure

Before finalising the intent, for every declared acceptance criterion and worker claim, name what would defeat it or leave it unsupported: a candidate behaviour, code path, check observation or missing fact. Then select evidence capable of revealing that failure: checks already in the candidate, and the diff and supporting files that show what those checks exercise, including unchanged context and adverse code paths. Prioritise material challenges: an item is material when, if it were false or stayed untested, the review could not support approval without changing the candidate, narrowing a claim or adding evidence. A passing check that never exercises a claim is not evidence for it. One check may cover several items, but every criterion and claim stays declared and the critic still judges each one.

Do not avoid a relevant check or leave out a relevant file because it makes a claim harder to approve. Observations made during preparation are not independently admitted evidence unless their relevant contents are captured in the packet as the diff, supporting files or a declared check's recorded output. They may inform `workerClaims` or `knownRisks`, but those declarations are not evidence and must not replace the captured observations; do not rewrite caller `acceptanceCriteria` to match what you observed. Disclose an untested material premise, including one in the mission, in `knownRisks`, and a missing material source or observation in `omittedEvidence`. Neither declaration is evidence that the premise is true or false. Never claim a probe ran when it did not.

Do not add test files or otherwise change the candidate to prepare the review; that changes the subject. A short inline check command is acceptable only if it is read-only toward source and shared state, readable, and deterministic enough to interpret; it is still your code, not independent verification. The check runner is not an operating-system sandbox: run nothing destructive, change no production or shared state, expose no secrets, and avoid network-dependent probes unless the environment is known to allow them; disclose a probe you cannot run safely instead. A negative test must exit zero when the expected failure handling is correct. Any failed or timed-out check prevents `APPROVED`, even when the probe or its environment failed rather than the candidate, so avoid fragile bespoke probes.

Checks are selected before `torture run` and executed during it, before the one critic call; you cannot see their results and revise the selection within that run. If you used `--prepare-only` to diagnose, do not drop or conceal a material failure it showed when you prepare the review. If no meaningful criterion or claim, or no legitimate check, can be declared, stop before `torture run` and explain the limitation; never invent a criterion or check to pass validation. Otherwise review with the gap disclosed. The critic, not you, judges the claims.

Without `--out`, packet and receipt are written together to one new run directory under `~/.torture/runs` (or `$TORTURE_HOME/runs` when `TORTURE_HOME` is set to an absolute path), whatever the invocation directory. Use `--out` only when a harness or CI needs a specific location, and keep it outside the source and the review repository. Run directories are retained after the review repository is removed; packets contain source, diffs and check output. A packet over budget calls for less irrelevant context or an honestly narrower mission, never silent omission of material evidence.
