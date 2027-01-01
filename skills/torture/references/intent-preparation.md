# Intent preparation

Skill version 0.4.0-rc.3. This reference must match the `skillVersion` in `SKILL.md` and the installed CLI.

The human states the goal. The caller turns it into standalone review intent so the critic needs no worker conversation.

Intent carries two authorities. `mission` and `acceptanceCriteria` are the caller's obligation: what was required. `workerClaims` are the worker's explicit claims: what it says it accomplished. Keep them separate even when you are both caller and worker. Set `intentSource` truthfully: `verbatim-request` only when the mission restates the human's own request and you include that request word for word as `callerRequest`; `harness` when a harness supplied the requirement; otherwise `worker-reformulation`. Whenever you have the human's request, include it verbatim as `callerRequest`, so the critic can see whether the mission narrowed it. Never narrow the mission or criteria to match what was built; state gaps in `workerClaims`, `knownRisks` or `omittedEvidence` instead.

`intentSource` describes the mission, not each criterion. A criterion you inferred from the request rather than read in it is your inference, not the human's requirement: begin its text with `Inferred from the request:` so the critic and the report can tell it apart. Never present an inferred criterion as one the human asked for. The label is plain text in the entry; the critic still cites the entry by position.

In a change review `workerClaims` must be non-empty. The one exception is an explicitly requested [pinned snapshot](#pinned-snapshot-input), which reviews existing content rather than a worker's change and requires `workerClaims: []`. When reviewing another worker's change and no explicit claims are available, ask for the missing worker account before running a review. Do not invent claims from the implementation to pass validation. When you are also the worker, state your own actual claims explicitly and keep them separate from the caller's requirements.

Each `acceptanceCriteria` and `workerClaims` entry is one criterion or one claim that can be assessed on its own. The critic gives every entry its own verdict and cites it by its position in the array counted from 0, so `criterion:0` is the first criterion and `claim:0` the first claim (in a pinned snapshot, claims are the `snapshot.claims` entries), not by any label in its text, so an entry that is not a criterion or claim (a heading, a pasted message, a summary of the others) shifts or drops verdicts and can make the judgment invalid.

A commit message, PR description or other worker-authored text is not caller authority. It says what the worker intended or claims to have done, and a review must not let the worker define, or quietly narrow, the standard its own work is judged by. Do not copy such text wholesale into `mission`, `callerRequest` or an extra `workerClaims` entry just to keep it; a source label does not change what the field means. State each claim it makes as its own `workerClaims` entry, which stays untrusted. Only the human's own request, word for word, goes in `callerRequest`, under the `intentSource` rules above. Without that request, a mission you reconstruct from the worker's text is declared `worker-reformulation`: it is your reading, not authenticated caller intent. Keep the source text with your own preparation records, outside the review repository. If relevant source text is already a file in the candidate, such as a changelog entry, you may admit that file as a supporting file. A changelog you admit shows what it says, not that the work was done or behaves that way; for a criterion or claim about behaviour, also admit the source or declare a check that exercises it. Do not leave a changelog out of the change to avoid this. Do not present text from outside the candidate as evidence, and do not use `mission` or `acceptanceCriteria` to stand in for source material you cannot admit. If the critic needs source text it cannot see for a material check, for example whether the claims faithfully represent what the worker said, disclose that in `omittedEvidence`.

## Reconstruct candidate intent

Use this when the request is short or vague, before writing semantic input or calling `torture review`.

1. Keep the human's request word for word. Identify the target and requested outcome from that request, the current conversation and relevant observed repository data. Name which source supports each inference; do not imply access to unseen history.
2. State a candidate interpretation. Separate what the human explicitly asked for from what you inferred. Propose independently testable criteria and the observations that could defeat them, without redefining the objective to fit the implementation.
3. Check for material assumptions: a competing target/base, different required behavior, missing genuine worker claims, excluded evidence or unclear reviewer authority. Ask a focused clarification and stop before preparation when an unresolved assumption could change the review. Do not turn inferred criteria into user-approved requirements; label each one as above. A clear request with well-supported implications needs no extra menu or confirmation screen.
4. Once the meaning is supported, use the existing provenance rules above. A reconstructed mission is `worker-reformulation`; it is not authenticated human intent. Use `verbatim-request` only for a mission that actually restates the human's request, retaining that request as `callerRequest`. Use `harness` only for requirements genuinely supplied by a harness. The worker's account remains separate and untrusted.

For example, "check the retry fix" plus a diff changing retry counts supports a proposed review of the retry behavior. It does not establish whether the human wanted retries for 503 only or all server errors. Ask which behavior is required if available context does not settle that difference. Do not invent "the worker implemented 503-only retries" from reading the diff.

### Several reviews in one request

For "review PR #32 with models A and B", the request is valid, but it needs two separate cycles, each with its own input, scope acceptance and single critic invocation. This skill does not coordinate them: no parallel critics, no automatic second run, and no reconciliation of results. Explain that, and ask which review to run first. Stop before subject preparation, writing semantic input or invoking either reviewer until the human answers. Do not silently pick a reviewer, narrow the request or add coordination requirements to a critic's mission.

Once the human names the first review, that is a clear request for it; preserve their request and clarification as caller context and build intent for that candidate's implementation and requirements. After reporting it, do not start the next review on your own: ask whether to run it. Comparing the results is the human's task or a separate request, not part of either cycle.

A named model does not establish that the installed interface can select it. Check the installed help for supported controls; report requested configuration and observed invocation separately. Wrappers or configuration alone do not attest the served model. If the required configuration is unavailable, report the gap instead of substituting a model or starting another review.

## Select the subject

This section selects a change. An explicitly requested [pinned snapshot](#pinned-snapshot-input) takes none of these flags: its input names the commit. Never switch to a snapshot because a change is empty.

Inspect the requested source state and actual diff without changing the source. Choose the selection that makes the requested change visible; TORTURE never guesses a base or substitutes a merge base:

For observational reads, use `git --no-optional-locks status --short` and `git --no-optional-locks -c diff.autoRefreshIndex=false diff` with the needed summary or patch options. This avoids incidental index refreshes during caller inspection.

| Selection | Reviews |
| --- | --- |
| `--current` | The final tracked working state (staged and unstaged) plus all non-ignored untracked files, against `HEAD`. |
| `--current --base REF` | Committed changes since `REF` plus the working state, when the mission also covers earlier commits. |
| `--base REF` | The committed `HEAD` against `REF`. Current working files are outside the review. |
| `--base REF --candidate REF2` | The committed `REF2` against `REF`. |

Do not default to `HEAD~1`. If the user asks about current work and the source has no uncommitted superproject change, `--current` stops with needs-input; select a committed candidate and a base that exposes the requested implementation instead. Do not ask the user to commit source work merely to satisfy review setup.

Preparation uses a disposable repository outside the source and makes any temporary candidate commit only there. It does not write to the source. In current mode it refuses tracked entries Git marks assume-unchanged or skip-worktree, without clearing the flags. Use a checkout without those flags or select a committed candidate. The scope can include unrelated work, since preparation includes all non-ignored untracked files.

Preparation does not include uncommitted files inside a submodule; for initialized submodules whose dirty working state it observes, it reports the exclusion in the scope's `omittedEvidence`. Ignored untracked files are never enumerated or included (a file explicitly staged in the source index stays tracked even if it matches an ignore rule). Check yourself whether any ignored file materially affects the requested review; if so, incorporate it into the candidate with a disclosed method, or list it in `omittedEvidence` and leave the claim as stated. Do not call a candidate complete when material files are absent.

## Write the semantic input

Write the caller-owned fields to a JSON file outside the source repository, or pass them on stdin with `--input -`. This example is a change review; a pinned snapshot uses [its own input](#pinned-snapshot-input), always from a file:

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

Replace example values with observed facts. Leave out `intentVersion`, `repo`, `base` and `candidate`: `torture review` binds them to the subject it prepared and appends every omission preparation reported to your `omittedEvidence`. Use only the field names shown, plus `snapshot` for a pinned snapshot: any other top-level key stops the review as needs-input, and an empty or whitespace-only `knownRisks` or `omittedEvidence` entry is refused. This file is your semantic input; every other file the review writes is a tool-owned lifecycle record that you do not create, edit or pass back.

At least one meaningful check is required. Each check runs in its own fresh extraction of committed candidate files without `.git` or preinstalled `node_modules`, so put dependency setup in the same command, for example `npm ci && npm test`. Checks run on the user's machine with normal access. Select relevant supporting files from the candidate, including unchanged context when necessary. Record consequential omissions in `omittedEvidence` and known limitations in `knownRisks`.

**Attach what the diff does not show.** The whole diff is always in the packet, so a file the change adds needs no entry. When an item depends on part of a file, give that part: `{ "path": "src/retry-policy.ts", "startLine": 40, "endLine": 95 }` (1-based, inclusive, both or neither). Take whole functions, with the conditions, definitions and callers the item relies on; one file may have several entries. Attach the whole file when it is short, when the item is about all of it, or when you are not sure which part matters. An excerpt leaves out irrelevant text. It is never a way to make an item easier to approve or to fit the budget by hiding evidence: if you leave out a part that bears on an item, name it in `omittedEvidence`.

### Choose evidence that could expose failure

Before finalising the intent, for every declared acceptance criterion and worker claim, name what would defeat it or leave it unsupported: a candidate behaviour, code path, check observation or missing fact. Then select evidence capable of revealing that failure: checks already in the candidate, and the diff and supporting files that show what those checks exercise, including unchanged context and adverse code paths. Prioritise material challenges: an item is material when, if it were false or stayed untested, the review could not support approval without changing the candidate, narrowing a claim or adding evidence. A passing check that never exercises a claim is not evidence for it. One check may cover several items, but every criterion and claim stays declared and the critic still judges each one.

Then check that the evidence is enough for what each item says:

- **Scope.** Match the evidence to the wording. Individual examples do not by themselves support "every"; exhaustive evidence, or an invariant that holds for every case, can. Keep the caller's wording and each quotation's qualifications.
- **Connections.** When a claim says that parts work together, admit what joins them, not only each part. A name that admitted code uses but no admitted file defines is a useful warning. Check whether the claim depends on it; often it does not.
- **Criteria you write.** State a condition the evidence can meet or fail. A criterion worded as a task ("trace", "identify", "compare") can look met once someone has done the task, whatever they found. Do not reword criteria the human or a harness supplied.
- **Assumptions.** If a qualification assumes or trusts something, name exactly what, and do not let it cover what the claim itself asserts.

If you cannot find evidence that an item needs, name that specific gap in `omittedEvidence` and leave the item as stated. Look once in the places that the claim, the change and the admitted code point to. Do not widen the search, or reword the item, until the packet looks likely to pass. You may propose a narrower claim to the human; use it only if they agree.

Do not avoid a relevant check or leave out a relevant file because it makes a claim harder to approve. Observations made during preparation are not independently admitted evidence unless their relevant contents are captured in the packet as the diff, supporting files or a declared check's recorded output. They may inform `workerClaims` or `knownRisks`, but those declarations are not evidence and must not replace the captured observations; do not rewrite caller `acceptanceCriteria` to match what you observed. Disclose an untested material premise, including one in the mission, in `knownRisks`, and a missing material source or observation in `omittedEvidence`. Neither declaration is evidence that the premise is true or false. A suspected concrete failure becomes evidence only as a declared check's recorded output, for example a read-only probe that prints the values in question. Never claim a probe ran when it did not.

Do not add test files or otherwise change the candidate to prepare the review; that changes the subject. A short inline check command is acceptable only if it is read-only toward source and shared state, readable, and deterministic enough to interpret; it is still your code, not independent verification. The check runner is not an operating-system sandbox: run nothing destructive, change no production or shared state, expose no secrets, and avoid network-dependent probes unless the environment is known to allow them; disclose a probe you cannot run safely instead. A negative test must exit zero when the expected failure handling is correct. Any failed or timed-out check prevents `APPROVED`, even when the probe or its environment failed rather than the candidate, so avoid fragile bespoke probes.

Checks are selected before the review and executed during it, before the one critic call; you cannot see their results and revise the selection within that review. If no meaningful criterion or claim, or no legitimate check, can be declared, stop before calling `torture review` and explain the limitation; never invent a criterion or check to pass validation. Otherwise review with the gap disclosed. The critic, not you, judges the claims.

Records, packet and receipt are written to one new `review-*` directory under `~/.torture/runs` (or `$TORTURE_HOME/runs` when `TORTURE_HOME` is set to an absolute path), whatever the invocation directory. Use `--out` only when a harness or CI needs a specific location, and keep it outside the source. These directories are retained after the review repository is removed; they contain your input, source, diffs and check output. A packet over budget calls for less irrelevant context, or a narrower mission that the human agreed to, never silent omission of material evidence.

## Pinned snapshot input

Use this only when the human explicitly asks for a review of what one existing commit says, not of a change. One commit is enough: it can be a root commit with no parent, and it need not be `HEAD`. The `snapshot` field in the input selects the mode. Pass no `--current`, `--base` or `--candidate`; combining one with `snapshot` is a usage error (exit 64). Inspection of the packet is mandatory, so make both the scope call and the accepting call through the skill's helper, without a selection flag:

```sh
node <skill>/scripts/inspect-review.mjs start -- --source <repo> --reviewer <name> --input <file> --expect-version <skillVersion>
```

Run it as in step 5 of the skill, and read [inspecting a snapshot packet](evidence-guide.md#inspecting-a-snapshot-packet) before you decide.

The pinned commit need not be the source's `HEAD`, but the source's `HEAD` must resolve to some commit. Otherwise preparation stops with `source-head-unavailable`. A new repository that has only fetched the commit still has an unborn `HEAD`. If you created that repository yourself, only as a disposable scratch copy for this review, and fetched the commit with full history (no `--depth`), set its `HEAD` and compare both printed IDs with the pinned commit and tree:

```sh
git -C <scratch> update-ref --no-deref HEAD <commit>
git -C <scratch> rev-parse --verify 'HEAD^{commit}'
git -C <scratch> rev-parse --verify 'HEAD^{tree}'
```

Never do this in a repository that already existed; report the problem to the human instead.

This is a complete, minimal input. The commit it pins holds one file, `docs/retry-policy.md`, whose third line is the quotation:

```json
{
  "mission": "Decide whether the pinned retry policy limits how often a request is retried.",
  "acceptanceCriteria": ["The policy states a maximum number of retries"],
  "intentSource": "worker-reformulation",
  "workerClaims": [],
  "checks": [{ "command": "grep -n 'at most' docs/retry-policy.md" }],
  "knownRisks": [],
  "omittedEvidence": ["No client code was selected, so whether clients follow the policy is not shown"],
  "snapshot": {
    "repository": "example/retry-policy",
    "commit": "d00e837487ffca13943095e37b9fae9ac139992b",
    "tree": "b564172dde4082e82d8cae5635f52634fa25da47",
    "files": [{
      "path": "docs/retry-policy.md",
      "commit": "d00e837487ffca13943095e37b9fae9ac139992b",
      "blob": "fcb249f770682a9e002798387fbdae93b353823f",
      "includedContentSha256": "df98c44951bd0ba21047011673064d9b7bf2f015a8792d513a2ab9073d5f7587"
    }],
    "requiredByCriterion": [["docs/retry-policy.md"]],
    "claims": [{
      "speaker": "Retry policy document",
      "path": "docs/retry-policy.md",
      "line": 3,
      "quote": "Clients retry a failed request at most twice.",
      "qualifications": "States the policy only; does not show that any client follows it",
      "criterion": 0
    }]
  }
}
```

The mission, criteria, `intentSource`, `callerRequest`, checks, `knownRisks` and `omittedEvidence` follow the rules above. These fields differ:

| Field | Rule |
| --- | --- |
| `workerClaims` | Exactly `[]`. There is no worker accomplishment to judge; the statements under review go in `snapshot.claims`. |
| `supportingFiles` | Leave it out. `snapshot.files` is the only file evidence. |
| `repository` | Non-blank text naming the source. It is your declaration, not a verified origin. |
| `commit`, `tree` | Full lowercase object IDs (40 or 64 hex characters), never a branch, tag or short ID. `tree` is that commit's tree. |
| `files[]` | At least one regular, non-blank UTF-8 file (not a symlink or submodule), each path once and relative to the repository root. `commit` repeats `snapshot.commit`; `blob` is the full object ID of the file at that commit. |
| `files[].startLine`, `endLine` | Leave both out for the whole file, or give both for an excerpt: 1-based, inclusive and within the file. |
| `files[].includedContentSha256` | SHA-256 of exactly what is included. Whole file: every byte, including a final newline. Excerpt: the selected lines joined by LF, with no newline after the last. |
| `requiredByCriterion` | One non-empty array of paths for each acceptance criterion, in the same order. Every path must be in `files`. |
| `claims[]` | At least one. `speaker` is who makes the statement. `quote` is the exact text, starting on `line` of the original file, even when `files` selects an excerpt, and lying within that selection. `criterion` is the criterion's position counted from 0, and `path` must be listed in `requiredByCriterion` for it. |
| `claims[].qualifications` | Required, non-blank. Say what limits the statement: its conditions, its hedges, or what it does not show. If the source states none, say that. |

Quote only what the source says; never write a claim for it or drop a qualifier that changes its meaning. Read the values from the commit, not from working files:

```sh
git rev-parse --verify '<ref>^{commit}'
git rev-parse --verify '<commit>^{tree}'
git --no-replace-objects ls-tree <commit> -- <path>
git --no-replace-objects cat-file blob <blob> | node -e 'const b=require("fs").readFileSync(0),[s,e]=process.argv.slice(1).map(Number);console.log(require("crypto").createHash("sha256").update(s?b.toString("utf8").split("\n").slice(s-1,e).join("\n"):b).digest("hex"))' <startLine> <endLine>
```

`ls-tree` prints the mode (`100644` or `100755`), type and blob. Leave out both line numbers in the last command to hash a whole file.

A check is still required, and it runs as a shell command on the user's machine, not in a sandbox. By default use a trusted static read such as `grep` or `cat` on the selected files. Do not install, build, test or run anything from the snapshot unless the human trusts that source and authorizes it. Keep the output short: a check whose output is truncated stops a snapshot review, and so does a packet over 180,000 bytes.

A wrong ID, hash, line, quotation or path stops the review with no critic call. TORTURE cannot tell that a file you did not list matters: name what you left out in `omittedEvidence`.
