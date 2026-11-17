# Intent preparation

Skill version 0.2.0-rc.13. This reference must match the `skillVersion` in `SKILL.md` and the installed CLI.

The human states the goal. The caller turns it into standalone review intent so the critic needs no worker conversation.

Intent carries two authorities. `mission` and `acceptanceCriteria` are the caller's obligation: what was required. `workerClaims` are the worker's explicit claims: what it says it accomplished. Keep them separate even when you are both caller and worker. Set `intentSource` truthfully: `verbatim-request` only when the mission restates the human's own request and you include that request word for word as `callerRequest`; `harness` when a harness supplied the requirement; otherwise `worker-reformulation`. Whenever you have the human's request, include it verbatim as `callerRequest`, so the critic can see whether the mission narrowed it. Never narrow the mission or criteria to match what was built; state gaps in `workerClaims`, `knownRisks` or `omittedEvidence` instead.

`workerClaims` must be non-empty. When reviewing another worker's change and no explicit claims are available, ask for the missing worker account before running a review. Do not invent claims from the implementation to pass validation. When you are also the worker, state your own actual claims explicitly and keep them separate from the caller's requirements.

Each `acceptanceCriteria` and `workerClaims` entry is one criterion or one claim that can be assessed on its own. The critic gives every entry its own verdict and cites it by its zero-based position in the array, not by any label in its text, so an entry that is not a criterion or claim (a heading, a pasted message, a summary of the others) shifts or drops verdicts and can make the judgment invalid.

A commit message, PR description or other worker-authored text is not caller authority. It says what the worker intended or claims to have done, and a review must not let the worker define, or quietly narrow, the standard its own work is judged by. Do not copy such text wholesale into `mission`, `callerRequest` or an extra `workerClaims` entry just to keep it; a source label does not change what the field means. State each claim it makes as its own `workerClaims` entry, which stays untrusted. Only the human's own request, word for word, goes in `callerRequest`, under the `intentSource` rules above. Without that request, a mission you reconstruct from the worker's text is declared `worker-reformulation`: it is your reading, not authenticated caller intent. Keep the source text with your own preparation records, outside the review repository. If relevant source text is already a file in the candidate, such as a changelog entry, you may admit that file as a supporting file. Do not present text from outside the candidate as evidence, and do not use `mission` or `acceptanceCriteria` to stand in for source material you cannot admit. If the critic needs source text it cannot see for a material check, for example whether the claims faithfully represent what the worker said, disclose that in `omittedEvidence`.

## Select the subject

Inspect the requested source state and actual diff without changing the source. Choose the selection that makes the requested change visible; TORTURE never guesses a base or substitutes a merge base:

| Selection | Reviews |
| --- | --- |
| `--current` | The final tracked working state (staged and unstaged) plus all non-ignored untracked files, against `HEAD`. |
| `--current --base REF` | Committed changes since `REF` plus the working state, when the mission also covers earlier commits. |
| `--base REF` | The committed `HEAD` against `REF`. Current working files are outside the review. |
| `--base REF --candidate REF2` | The committed `REF2` against `REF`. |

Do not default to `HEAD~1`. If the user asks about current work and the source has no uncommitted superproject change, `--current` stops with needs-input; select a committed candidate and a base that exposes the requested implementation instead. Do not ask the user to commit source work merely to satisfy review setup.

`torture review` prepares the subject in a disposable repository outside the source, makes any temporary candidate commit only there, and never changes the source branch, index, `HEAD` or working files. A current-state candidate may contain unrelated changes, because every non-ignored untracked file is included; the scope the command returns is where you check that.

Preparation does not include uncommitted files inside a submodule; for initialized submodules whose dirty working state it observes, it reports the exclusion in the scope's `omittedEvidence`. Ignored untracked files are never enumerated or included (a file explicitly staged in the source index stays tracked even if it matches an ignore rule). Check yourself whether any ignored file materially affects the requested review; if so, incorporate it into the candidate with a disclosed method, or list it in `omittedEvidence` and narrow or block the claim. Do not call a candidate complete when material files are absent.

## Write the semantic input

Write the caller-owned fields to a JSON file outside the source repository, or pass them on stdin with `--input -`:

```json
{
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

Replace example values with observed facts. Leave out `intentVersion`, `repo`, `base` and `candidate`: `torture review` binds them to the subject it prepared and appends every omission preparation reported to your `omittedEvidence`. Use only the field names shown: any other key stops the review as needs-input, and an empty or whitespace-only `knownRisks` or `omittedEvidence` entry is refused. This file is your semantic input; every other file the review writes is a tool-owned lifecycle record that you do not create, edit or pass back.

At least one meaningful check is required. Each check runs in its own fresh extraction of committed candidate files without `.git` or preinstalled `node_modules`, so put dependency setup in the same command, for example `npm ci && npm test`. Checks run on the user's machine with normal access. Select relevant supporting files from the candidate, including unchanged context when necessary. Record consequential omissions in `omittedEvidence` and known limitations in `knownRisks`.

### Choose evidence that could expose failure

Before finalising the intent, for every declared acceptance criterion and worker claim, name what would defeat it or leave it unsupported: a candidate behaviour, code path, check observation or missing fact. Then select evidence capable of revealing that failure: checks already in the candidate, and the diff and supporting files that show what those checks exercise, including unchanged context and adverse code paths. Prioritise material challenges: an item is material when, if it were false or stayed untested, the review could not support approval without changing the candidate, narrowing a claim or adding evidence. A passing check that never exercises a claim is not evidence for it. One check may cover several items, but every criterion and claim stays declared and the critic still judges each one.

Do not avoid a relevant check or leave out a relevant file because it makes a claim harder to approve. Observations made during preparation are not independently admitted evidence unless their relevant contents are captured in the packet as the diff, supporting files or a declared check's recorded output. They may inform `workerClaims` or `knownRisks`, but those declarations are not evidence and must not replace the captured observations; do not rewrite caller `acceptanceCriteria` to match what you observed. Disclose an untested material premise, including one in the mission, in `knownRisks`, and a missing material source or observation in `omittedEvidence`. Neither declaration is evidence that the premise is true or false. Never claim a probe ran when it did not.

Do not add test files or otherwise change the candidate to prepare the review; that changes the subject. A short inline check command is acceptable only if it is read-only toward source and shared state, readable, and deterministic enough to interpret; it is still your code, not independent verification. The check runner is not an operating-system sandbox: run nothing destructive, change no production or shared state, expose no secrets, and avoid network-dependent probes unless the environment is known to allow them; disclose a probe you cannot run safely instead. A negative test must exit zero when the expected failure handling is correct. Any failed or timed-out check prevents `APPROVED`, even when the probe or its environment failed rather than the candidate, so avoid fragile bespoke probes.

Checks are selected before the review and executed during it, before the one critic call; you cannot see their results and revise the selection within that review. If no meaningful criterion or claim, or no legitimate check, can be declared, stop before calling `torture review` and explain the limitation; never invent a criterion or check to pass validation. Otherwise review with the gap disclosed. The critic, not you, judges the claims.

Records, packet and receipt are written to one new `review-*` directory under `~/.torture/runs` (or `$TORTURE_HOME/runs` when `TORTURE_HOME` is set to an absolute path), whatever the invocation directory. Use `--out` only when a harness or CI needs a specific location, and keep it outside the source. These directories are retained after the review repository is removed; they contain your input, source, diffs and check output. A packet over budget calls for less irrelevant context or an honestly narrower mission, never silent omission of material evidence.
