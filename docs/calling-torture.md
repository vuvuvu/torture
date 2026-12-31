# Low-level CLI and kernel integration contract

This page describes TORTURE 0.4.0-rc.1.

This page is for harness authors and programmatic callers. The bundled [TORTURE skill](../skills/torture/SKILL.md) is the normal human-facing workflow. The skill uses the high-level `torture review` command, described in [high-level review](high-level-review.md), which composes the commands on this page. They report readiness (`doctor`), prepare the review subject (`prepare-subject`), run one bounded review cycle (`run`), verify its artifacts (`verify`), assemble the lifecycle handoff (`handoff`) and dispose of the subject (`cleanup-subject`); none decides what happens afterward.

## Readiness (optional)

```sh
torture doctor [--reviewer <name>] [--expect-version <version>] [--json]
```

`doctor` reports whether the environment it runs in can run a review: the installed version (`tortureVersion`, the same value `torture --version` prints), Node against the package's `engines`, Git 2.42 or newer, the default artifact root and the temporary parent, and the reviewer runtimes. It is optional and not a lifecycle stage. It reads no intent or repository, writes nothing, derives no route and invokes no critic; it runs only the reviewer CLIs' probe commands (`--version`, and `auth status` or `login status`) and `git --version`, whose own behaviour is theirs.

Without `--reviewer` it probes every bundled reviewer runtime; with `--reviewer` it probes only that one and never substitutes another. `reviewerRuntimes` carries each probe verbatim, `installedReviewerRuntimes` lists the runtimes whose binary was found and `admittedReviewerRuntimes` those the probe admitted, all sorted by name. Installed implies nothing about authentication or admission. Doctor selects no runtime: a live `run` still needs `--reviewer`, and admits that runtime again.

`--expect-version` compares exactly with the installed version and reports `expectedVersion.matches`. What a mismatch means is your decision; nothing requires you to declare or match a version. The bundled skill passes its own version and stops on a mismatch.

The result is ready (exit `0`) when `problems` is empty. Each problem has a stable code and a `detail`: `node-unsupported`, `git-unavailable`, `git-unsupported`, `artifact-root-invalid`, `temp-parent-invalid`, `version-mismatch`, `no-admitted-reviewer` (no `--reviewer`, and no runtime is admitted) and `selected-reviewer-not-admitted`. Not ready exits `21`. Unknown authentication is a warning, never a problem. `--reviewer` or `--expect-version` with a missing, empty or option-like value, a malformed version, a repeated flag or an unknown flag exits `64` before any probe; a well-formed but unknown runtime name is probed and reported not admitted, as `run` reports it, and its probe error says it is not a bundled runtime. The result is always JSON: `--json` is accepted once, as `review` accepts it, and changes nothing. `limits` states what the result does not show, including that reviewer invocation features are not preflighted. Location checks are indicative. The output describes this environment at this moment and holds local paths; it is a command result, not a durable artifact.

## Prepared review repository

The kernel requires the Git repository supplied in `intent.repo` to be clean and checked out at the exact `candidate` commit. It observes that workspace before evidence capture, after evidence capture on a live review, and after the critic boundary. Intent and output artifacts must be outside it. The kernel does not clean, check out, commit, or repair a workspace.

This requirement applies to the **review workspace**. It does not mean the user's active **source workspace** must be clean or committed. Normal skill use satisfies it by preparing an isolated temporary Git repository, including an ephemeral candidate commit there for current uncommitted work. Preparation leaves the source workspace unchanged. Declared checks run separately and are not an OS sandbox; do not infer that they cannot write to source or other local paths.

Choose `base` as an actual ancestor that represents the requested comparison. Do not assume `HEAD~1`. The base and candidate must be full commit IDs, and the candidate must change the base.

### Preparing the subject

`torture prepare-subject` creates that review repository:

```sh
torture prepare-subject --source <repo> --base <commit> (--candidate <commit> | --current) [--temp-parent <dir>]
```

This is lifecycle stage 2 only: it reads no intent, runs no declared checks, invokes no critic and derives no route. `torture run --prepare-only` is a different operation on an existing subject: it captures evidence, runs the declared checks and builds and persists the packet without a critic.

`--source` must be the source repository root. `--candidate` checks out an existing commit; `--current` uses Git's tracked working state and non-ignored untracked files to make a temporary commit in the review repository only. Before creating a subject in current mode, preparation refuses tracked entries Git lists as assume-unchanged or skip-worktree, without clearing the flags. The subject is created under the OS temporary directory, or under `--temp-parent`, which must exist and lie outside the source. Preparation does not write to the source. The script `prepare-review.mjs` shipped in the skill directory is a thin wrapper over this command with the same arguments, result and exit codes. It is kept for callers of earlier versions; the skill itself runs `torture review`.

Preparation does two different jobs with Git, under different rules.

- **Reading your source repository** uses your own Git configuration, just as your own `git status` and `git diff` would. Your ignore rules (including a global excludes file), filters, line-ending settings and the repository's own configuration therefore still decide which untracked files are included, which tracked changes Git reports, and how a tracked change's content is represented: a tracked change enters the candidate as your Git's diff of it. Tools your configuration runs during those reads, such as an fsmonitor, can still run with your access.
- **Building the review repository** (clone, checkout, apply, stage, commit) runs with global and system Git configuration turned off, `core.attributesFile` explicitly set to the null device, and in-tree attributes read from the empty tree, the same rules the kernel reads the review repository with. Hooks, filters and line-ending settings from your global or system configuration do not apply there. Neither the default per-user attributes file (`$XDG_CONFIG_HOME/git/attributes`, usually `~/.config/git/attributes`) nor the candidate's own `.gitattributes` converts bytes. Untracked files you have selected are copied and staged without conversion by those settings. Preparation also adds `.DS_Store` to the review repository's own `.git/info/exclude`, so the macOS Finder metadata a file browser can write there does not make the subject unclean. That rule is not part of the candidate tree or packet, no user configuration changes, and it hides only untracked files: a `.DS_Store` the candidate tracks is reviewed like any other file. The rule matches only files by that name: it does not hide a directory named `.DS_Store` or what it holds. Other ignore rules still apply, and Git does not report an empty directory.

What this guarantees, and what the tests check: given the same changes selected from the source, the review candidate is built the same way whatever your global or system Git configuration or per-user attributes file says, and preparation does not report a subject that `run` then finds unclean. In particular, a selected untracked file retains its original bytes in the candidate Git blob under per-user `text=auto` rules, even though a clean status alone would not prove that. It does not make the candidate independent of all configuration. Two people whose Git configurations differ can still select or represent different changes from working files that look alike, because that selection happens on the source side. Preparation does not defend against every Git extension, repository-local behaviour or external process.

The result is structured JSON on stdout. Preparation is not a review: it derives no route and invokes no critic.

- **Prepared**, exit `0`: `prepared: true`, `preparationId`, `kernelVersion`, `source`, `sourceHead`, `temp` (the prepared subject) and `repo` (the review repository inside it, for `intent.repo`), `base`, `originalCandidate`, `candidate`, `candidateTree`, `temporaryCommit`, `includedUntracked`, `omittedEvidence`, `ownership` and `exitCode`. Copy every `omittedEvidence` entry into the intent.
- **Nothing reviewable**, exit `0`: when the only current change is dirty submodule state the superproject candidate cannot carry, `prepared: false`, `problem: "no-reviewable-superproject-change"` and the omission; no subject is kept.
- **Preparation failure**, exit `21`: `prepared: false`, `problem` and `detail`, with no subject kept. Problems: `source-unavailable`, `source-not-repository`, `source-not-repository-root`, `source-head-unavailable`, `source-index-unavailable` (current mode could not inspect tracked index flags), `unsafe-current-index-flags` (current mode found assume-unchanged or skip-worktree), `invalid-base`, `invalid-candidate`, `invalid-range` (base not an ancestor of the candidate), `invalid-temp-parent`, `temp-parent-inside-source`, `no-reviewable-change` (`--current` with nothing changed from HEAD), `unrepresentable-source-state` (the disposable repository cannot hold the selected state; for a pinned snapshot, a clone of the source lacks the commit, as with a shallow source that has it fetched but not reachable from `HEAD`, a branch or a tag), and `kernel-version-unavailable`.
- **Internal error**, exit `1`: `problem: "internal-error"` with `detail`, for an unexpected failure such as a failed Git or filesystem operation; no subject is kept.
- **Usage error**, exit `64`: usage on stderr, no JSON.

`ownership` is `{ marker, token, root }`. Before anything else is written into the subject, preparation creates `root` and writes the marker file `torture-ownership.json` in it, beside `repo`, owner-only, holding the same `token` (256 random bits) with the `preparationId`, `root`, `source`, `kernelVersion` and creation time. Once the marker has been written, it positively identifies `root` as this preparation's subject, so disposal never has to infer ownership from the `torture-review-` name, which the kernel's own scratch directories also use. A process or host failure between creating `root` and writing the marker can leave an unmarked directory; such a leftover is not identifiable as TORTURE-owned and must never be treated as owned because its name or location resembles a prepared subject. The subject belongs to the caller, who disposes of it with `torture cleanup-subject` (see [Cleanup](#cleanup); `torture handoff` reports it under `remainingState`). `preparation.json` beside `repo` repeats the result. `run` does not read either file.

## Intent

```json
{
  "intentVersion": "2",
  "repo": "/absolute/path/to/clean-temporary-review-repo",
  "base": "1111111111111111111111111111111111111111",
  "candidate": "2222222222222222222222222222222222222222",
  "mission": "Add retries for HTTP 503 responses without changing other response behavior.",
  "acceptanceCriteria": [
    "503 responses are retried at most twice",
    "Successful responses are not retried"
  ],
  "intentSource": "verbatim-request",
  "callerRequest": "Add retries for HTTP 503 responses without changing other response behavior.",
  "workerClaims": [
    "Only 503 responses are retried, at most twice",
    "Added tests for 503, 200 and 500 responses"
  ],
  "checks": [{ "command": "npm ci && npm test" }],
  "supportingFiles": [{ "path": "src/retry-policy.ts" }],
  "knownRisks": [],
  "omittedEvidence": []
}
```

`mission` and `acceptanceCriteria` are the caller's obligation and must stand alone without worker conversation. `intentSource` declares who wrote them: `verbatim-request` (the caller's own words, which then must also be supplied verbatim as `callerRequest`), `harness`, or `worker-reformulation`. The kernel cannot prove authorship; it records the declaration, and a worker's restatement must stay labelled `worker-reformulation`. `workerClaims` are the worker's explicit claims about what it accomplished; they are required, untrusted, and cannot narrow the caller's obligation. Intent version `"1"`, which merged the two, is refused. At least one check is required. The kernel refuses a mission, criterion, worker claim, `callerRequest`, check command, or `knownRisks` or `omittedEvidence` entry that is empty or whitespace-only (`invalid-intent`, exit 21, before any check runs), but it cannot tell whether an accepted check is meaningful: `true` exits 0 and is recorded as passing, so choosing checks that exercise the claims stays your obligation. Each check runs in its own fresh extraction of the candidate's tracked files, without `.git` or preinstalled dependencies, so dependency setup belongs in the same command (for example `npm ci && npm test`). A check still running past its timeout is stopped and recorded as timed out; the default timeout is 10 minutes. Each check's stdout and stderr keep at most 8000 bytes of the check's own output each. Longer output keeps its first 2000 and last 6000 bytes, and TORTURE adds a short marker between them, beyond those 8000 bytes, giving the bytes omitted and the real size. Don't shorten output with a pipe such as `npm test | tail`: a pipeline reports its last command's exit status, so a failing test run can be recorded as a passing check. Supporting files use candidate-relative paths. Disclose consequential unavailable evidence and known risks.

The example is a change review. Intent version `"3"` is the pinned snapshot
form: `snapshot` replaces `base` and `supportingFiles`, and `workerClaims` is
`[]`. Use it through `torture review --inspect-packet`; `torture run` refuses
it with `snapshot-inspection-required` unless only preparing a packet. See the
[review guide](high-level-review.md#pinned-snapshot-explicit-alternative-to-a-change).

## Invoke and consume

```sh
torture run --intent /absolute/path/to/intent.json --reviewer claude
```

A live review needs `--reviewer codex` or `--reviewer claude`. The caller chooses the reviewer runtime; `run` never discovers or picks one, and never falls back to another runtime when the selected one is not admitted (that stops the run with `route: null` and `problem: "no-admitted-reviewer"`, before any check runs). A caller or skill may look for installed reviewers for convenience, but must pass its choice here. Without `--reviewer`, `run` is a usage error unless `--prepare-only` is given. `--reviewer` and `--prepare-only` are mutually exclusive, and a missing, empty or option-like `--reviewer` value is a usage error too; each is refused before the intent is read. `--prepare-only` builds a packet and runs declared checks without resolving a reviewer or calling a critic; it is not approval. The CLI returns structured JSON, including the route and artifact paths. `torture run --help` prints the run usage on stdout and exits `0`, as the other commands' `--help` does. `APPROVED`, `LOOP`, `BLOCKED`, and `ESCALATE` are review routes, never workflow commands.

### Where artifacts go

Each run writes `packet.json` and, when a receipt is persisted, `receipt-<id>.json` into one new run directory. The packet and receipt are one durable bundle: verification of the receipt needs its packet, which `verify` finds beside the receipt by default. Without `--out`, run directories are created under the durable default root:

- `$TORTURE_HOME/runs` when `TORTURE_HOME` is set to a non-empty absolute path;
- otherwise `~/.torture/runs`.

The default does not depend on the working directory, so starting TORTURE inside the source workspace or the prepared review repository does not put artifacts there. A relative `TORTURE_HOME`, or a home directory that cannot be determined, is the operational failure `invalid-artifact-root`; TORTURE never falls back to the working directory. `--out <dir>` remains an explicit override for CI, harnesses and tests, with its existing meaning (a relative `--out` is relative to the working directory); keep it outside both the source and the prepared subject. `run` refuses an artifact base inside the review repository (`repo`), but it does not know the prepared-subject root around it, so an `--out` beside `repo` is accepted; `cleanup-subject` then refuses to remove that subject rather than delete the run directory. Packet and receipt paths in the structured result are the authoritative locations.

The prepared subject, check extraction directories and critic scratch are disposable and live in OS temporary storage. Run directories are durable and retained: packets contain source, diffs, check output and project information, so TORTURE creates new artifact directories owner-only (`0700`) and writes packets and receipts owner-only (`0600`) where the platform supports it; existing directories keep their permissions. Beside the run directory, a cycle that ran a check also keeps a `capture-<random>` directory with the raw output of its checks and critic call, owner-only too, whether or not a packet or receipt was written. `evidenceCapture` in the result gives its `directory`, `state` and `entries`; see [what is captured](high-level-review.md#what-is-captured). Disposing of the prepared subject never deletes run directories or captures. TORTURE has no listing or pruning command and never deletes run directories itself; removing old ones is the operator's decision.

### Operational failures and invocation state

`route` is non-null only when a review route was derived. Two other cases report `route: null`:

- **Prepare-only:** `prepareOnly: true`. It succeeded with `prepared: true`, exit `0`; a prepare-only run that stops reports `prepared: false`, its `problem` and `detail`, and the exit code the same stop has on a live run.
- **Operational failure before reviewer execution handling:** it is named by `problem`, with no `routeReason` and no receipt, and it exits `21`. The set is an unreadable or unparseable intent file (`file-unreadable`, `file-unparseable`), an invalid intent (`invalid-intent`, with `violations`), an invalid `TORTURE_MAX_PACKET_BYTES` (`invalid-budget-limit`), an invalid `TORTURE_REVIEWER_TIMEOUT_MS` (`invalid-reviewer-timeout`), a critic model or effort that is malformed (`invalid-reviewer-configuration`) or that the selected runtime would not honour (`reviewer-configuration-unsupported`), an invalid default artifact-root configuration (`invalid-artifact-root`), a kernel that cannot read its own version (`kernel-version-unavailable`), and every preflight, evidence and packet stop described under Preflight below: the commit range, the review workspace, artifact placement, reviewer admission, the critic's prompt and schema, supporting content, declared-check evidence, and packet assembly and persistence.

`prepareOnly` is the requested mode on every result, not a success flag. A prepare-only run derives no route, failed attempts included: a workspace, range, evidence or packet stop reports `route: null`, no `routeReason`, its `problem` and exit `21`, exactly as the same stop does on a live run. It is not a review, and `handoff` does not report it as one.

A recoverable unexpected exception reports `problem: "internal-error"` with a one-line bounded `detail`, and exits `1` as an uncaught exception did. If a review route was already derived when it happened, `route` and `routeReason` keep that outcome, but no receipt was persisted or verified, so the result is not actionable. A host or process failure that stops TORTURE itself produces no structured result.

A route is derived after reviewer execution handling and the exit observation, and a receipt is built from it. A `run` result carries a route exactly when it carries a `receipt`, except for an `internal-error` after derivation, described above. Release candidates up to 0.2.0-rc.12 reported an unadmitted reviewer, an unavailable prompt or schema, and workspace, range, evidence and packet stops on a live run as route `BLOCKED` with the stop name in `routeReason` and no receipt. A harness that matched `route: "BLOCKED"` for those stops must match `problem`. The exit code is unchanged. Usage errors print help to stderr and exit `64` with no JSON.

These result facts are separate, and none implies another:

| Fact | Where it is reported | What it establishes |
| --- | --- | --- |
| Critic invocation | `reviewerInvocation` (`invocation.state` in a handoff) | Whether `runtime.invoke` was entered. Not that a critic ran, and not that a judgment exists. |
| Route derivation | `route` and `routeReason` | The cycle reached reviewer execution handling and the exit observation. An adapter error building the invocation can yield `BLOCKED` without entering `runtime.invoke`. |
| Judgment validity | `receipt.validation.valid` | The recorded judgment is consistent with the admission rules. `false` when no judgment was recorded. It does not say which fact decided the route; `routeReason` does. |
| Receipt construction | `receipt` and `receiptPersistence` | A receipt value was built from the derived route. |
| Receipt persistence | `receiptPersistence.state`, `receiptPath` | That value was written. An unpersisted receipt keeps its route and is not actionable. |
| Evidence capture | `evidenceCapture.state` and `entries` | What the checks and the critic returned was stored on this machine. Not that it was admitted to the packet, shown to a critic or verified. |
| Verification | `verification.state` in a handoff, or `torture verify` | The durable packet and receipt are consistent under the verifier's rules, read from disk. |
| Review occurrence | `review.occurred` in a handoff | A review route was derived: a persisted receipt was read, or a consistent live run result reports a route. It implies none of invocation, a valid judgment, persistence or verification. |

### Preflight

Declared checks are repository-controlled commands, so `run` settles what it can before running them. In order: the intent and configuration (intent, kernel version, default artifact root, packet budget, and for a live review the reviewer timeout), the commit range and the review workspace, artifact placement, and for a live review the reviewer and the critic's prompt and schema. Artifact placement refuses an artifact base, explicit `--out` or default root, that resolves inside the observed review repository (`artifact-dir-inside-review-workspace`). The live-review step resolves and probes the selected reviewer once, and only that reviewer (`no-admitted-reviewer`) and loads the judgment schema (`schema-unavailable`) and critic prompt (`prompt-unavailable`); the critic call later uses exactly that reviewer, schema and prompt. Evidence capture then reads required supporting content from the candidate commit before the first declared check runs, so a missing file, an unusable line range or a file that is not valid UTF-8 (`supporting-content`) also stops the run with no check executed, prepare-only included. So does a diff that is not valid UTF-8 (`evidence-not-utf8`). These stops are operational failures, live and prepare-only alike: `route: null` with the stop named in `problem`. They happen before any evidence exists: no checks run, and no packet or receipt is written. Earlier kernels wrote a `BLOCKED` skip receipt beside a packet for these; such receipts still verify. Every preflight stop reports `reviewerInvocation: "not-invoked"`. Check output that is not valid UTF-8 stops the run with the same `evidence-not-utf8`, but after that check has run; its `detail` names the stream, there is still no packet or receipt, and the raw output is in the capture. An artifact directory that cannot hold a capture stops the run as `capture-storage-unavailable` before the first check. A packet over the budget stops the run as `packet-over-budget`, at one of two points. If the diff, supporting content and intent already exceed the limit without any check results, no check runs, and `detail` says the packet "would be at least" that size. Otherwise the finished packet, with its check evidence and other final fields, is measured after declared-check processing, and `detail` gives its exact size. One more stop follows the checks on a live review: once the packet is persisted, `run` observes the review workspace again, and a change since the entry observation (a declared check that wrote into the review repository, for example) stops the run with `problem: "evidence-time-source-mutation"`, `prepared: true`, the packet path, `reviewerInvocation: "not-invoked"` and no receipt; an observation that cannot complete there stops it with `workspace-observation-unavailable`. Kernels up to 0.2.0-rc.12 had no such observation and recorded that change in a receipt as `critic-time-source-mutation`. `--prepare-only` does no reviewer step and reads no reviewer timeout, prompt or schema.

Every structured `run` result carries `reviewerInvocation`, set at the TORTURE invocation boundary (`runtime.invoke`):

| Value | Meaning |
| --- | --- |
| `not-invoked` | `runtime.invoke` was never entered. |
| `invoked` | The boundary was crossed and the adapter returned a classified result. This does not mean the external critic definitely started: `spawn-failed` is `invoked`. |
| `indeterminate` | `runtime.invoke` was entered but threw before TORTURE could determine the external execution state. |

Only `not-invoked` may preserve retry authority, under the protocol's same-review conditions; `invoked` and `indeterminate` never do. Receipts do not carry this field. A receipt whose reviewer execution reads `failed`/`adapter-error` cannot by itself say whether the adapter failed before or inside `runtime.invoke`; the run result can.

When a receipt persisted, verify it without another critic call:

```sh
torture verify --receipt /absolute/path/to/receipt-ID.json
```

`torture verify --help` prints its usage on stdout and exits `0`. Verification checks artifact consistency, not semantic correctness. A receipt's findings, their example values and their suggested tests are the critic's claims; a verified receipt does not show any of them is true, and a caller that finds evidence against one reports a dispute beside the route, never a changed route. A changed candidate or materially changed intent needs a new review. Repair, another reviewer call, merge, and deployment require independent authority.

## Handoff

`torture handoff` assembles one lifecycle handoff from what the caller kept: the `prepare-subject` result, the caller's scope-gate disposition, the `run` result, and the persisted packet and receipt. It verifies the receipt itself, so a separate `verify` is not needed first.

```sh
torture handoff --scope <accepted|claims-narrowed|rejected|not-reached> \
  [--preparation prepare-subject-result.json] [--run-result run-result.json] \
  [--packet packet.json] [--receipt receipt-ID.json]
```

- `--scope` is required and is the caller's declaration, recorded as such: `accepted`, `claims-narrowed` (worker claims or claimed coverage narrowed to the evidence), `rejected`, or `not-reached` when the caller made no decision about a scope: the lifecycle stopped before one existed, such as a preparation failure, or one was shown and not yet decided. `torture review` records `not-reached` for its first call, which displays the scope, and for a token that no longer matches.
- `--preparation` is the JSON `prepare-subject` printed. Omit it when an equivalent preparation mechanism was used.
- `--run-result` is the JSON `run` printed. Without it, invocation state is unavailable; the handoff never reconstructs it.
- The packet and receipt default to the run result's `packetPath` and `receiptPath`, and the packet to `packet.json` beside the receipt.

The handoff is a command result on stdout. It writes nothing, invokes no critic, and is not a durable artifact. It reports each dimension separately:

| Field | Meaning |
| --- | --- |
| `preparation.continuity` | `verified`: the preparation's base, candidate, candidate tree and repository match the persisted packet, and every `omittedEvidence` entry appears in the packet's `omittedEvidence` exactly. `not-checked`: no preparation result (`notCheckedReason: "no-preparation-result"`) or no reviewed packet (`"no-reviewed-subject"`). `failed`: a mismatch, named in `violations`. Ignored files are not enumerated, so continuity covers only omissions preparation reports. |
| `preparation.subjectRecord` | While the prepared subject exists, the supplied result must match its `torture-ownership.json` and `preparation.json` (`matched`, else `mismatch`). After the subject is removed it is `absent`: not a failure, but no longer evidence. |
| `verification.state` | `none` (no usable packet: none was named, or the named packet cannot be read or fails its own validation, listed in `packetViolations`), `packet-only` (a packet that reads and validates, but no persisted receipt), `receipt-unverified` (a receipt or its packet could not be read, so the verifier did not run), `verification-failed`, `verified`. |
| `receiptPersistence` | `atRun` is what the run recorded (`persisted`, `unpersisted`, `no-receipt`), with the storage `problem` and `detail` when it was `unpersisted`. It is history and is never rewritten, and a storage failure is never reported as `review.blocker`. `persistedLater` is true only when a persisted receipt now exists and canonically equals the receipt value the run returned; any other receipt leaves it false and fails run-result continuity. |
| `review` | `route` and `routeReason` come from the persisted receipt, verbatim (`routeSource: "receipt"`), else from a consistent run result (`"run-result"`). Verification failure never rewrites them. `occurred` is true when a review route was derived (a persisted receipt was read, or a consistent live run result reports a route), false for a prepare-only run (one that stopped included) or a `route: null` operational failure, and null when no receipt or consistent run result says. It does not mean a critic was invoked, that the judgment was valid, or that the receipt was persisted or verified. A prepare-only run contributes no route; its stop reaches the handoff only as `blocker`. `blocker` is the consistent run result's `problem` and `detail`, other than a receipt-persistence failure: the cause of a stop that derived no route, or `internal-error`. It is `null` beside a persisted route, whose cause is `routeReason`. `judgmentValidation` is the persisted receipt's recorded `validation`, verbatim (`valid` and `violations`, each a `rule` and `detail`), so an `invalid-judgment` route names the admission rules that refused the judgment; `findings` stays the refused judgment's own list. Like the route it is taken whatever the verification state. What `verification.state` `verified` establishes about it depends on the receipt: when the receipt records a critic judgment, the `valid` flag and ordered rule ids match a re-validation of that judgment against the packet; when it records none (a skipped critic, or critic output that could not be read as a judgment; a reviewer that fails may or may not leave a readable one), verification confirms the receipt's structure, packet binding, `valid: false` and route consistency, but does not re-derive the recorded rule ids. In both, the `detail` wording is recorded diagnostic text, never re-checked. `findings` is `null` when the receipt records no judgment. It is `null` without a persisted receipt, including a receipt the run could not persist, whose run result's own `violations` are unverified. `unsupportedClaims` and `unmetObligations` list what an admitted judgment left unestablished, apart from `findings`; `obligationResults` holds every verdict with its counts, and `criticVerdict` the critic's proposed status and reason. All four are `null` without one ([fields](high-level-review.md#results)). `valid: true` means the judgment is consistent with the admission rules, not that the critic investigated well, nor that the judgment decided the route: a source change during review, an unobservable review workspace, or an unadmitted or failed reviewer routes `BLOCKED` first. |
| `runResult.continuity` | `consistent`, `failed` (the run result disagrees with the artifacts: another attempt's paths, packet hash, receipt value or route), or `unavailable`. A disagreement never changes the receipt's route, and an inconsistent run result contributes no route, occurrence, blocker or invocation state. |
| `invocation.state` | The run result's `reviewerInvocation` when the run result is consistent, else `unavailable`. |
| `provenance` | Preparation and review kernel versions (a difference is reported, not failed), reviewer runtime, isolation contract and policy identity from the receipt, and `reviewerConfiguration`: the requested and runtime-reported critic model and effort with their comparison, `null` before receipt 1.6. |
| `remainingState.preparedSubject` | The prepared subject root, whether it still exists, and its ownership record, for disposal. |
| `authority` | Always: nothing granted; no authority to repair, replay, re-review, commit source changes, merge, deploy or continue the workflow. Its `statement` also says that a verified lifecycle is not semantic correctness and that a verified receipt does not show a finding, its examples or its suggested tests are correct. Each result carries its own frozen copy. |

`lifecycle.state` summarises without replacing them. `verified` needs preparation continuity `verified` with `subjectRecord: "matched"`, scope `accepted` or `claims-narrowed`, verification `verified` and a consistent run result. `unverified` means nothing contradicts the lifecycle but a check could not be made: no TORTURE preparation result, or its subject record is gone. Anything else is `incomplete`, and `lifecycle.reasons` names every shortfall. A verified lifecycle with route `BLOCKED` is a verified BLOCKED review: lifecycle state is about consistency, not the outcome, and never about authority. There is no `actionable` flag.

Exit `0`: verified or unverified. Exit `21`: incomplete. Exit `64`: usage. Exit `1`: an unexpected internal error.

## Cleanup

`torture cleanup-subject` disposes of a prepared subject (lifecycle stage 8). Its only input is the path of a JSON file holding the complete result `prepare-subject` printed, not inline JSON and not the `ownership` object alone; `ownership` within that result is the disposal identity. Persist the complete result outside the prepared subject as soon as preparation succeeds, because cleanup may be needed before any handoff:

```sh
torture cleanup-subject --preparation <prepare-subject-result.json>
```

When to clean up is the caller's decision, and the command does not enforce an order. After a successful review, dispose of the subject after verification and handoff. After a terminal failure, or when the subject was never reviewed, it may be disposed of without a successful verification or handoff. Cleanup needs no run result, handoff or verified receipt, invokes no critic, derives no route, and grants no review authority: it cannot make an unverified result actionable.

Before removing anything it checks, in order, and the first failure refuses the cleanup (`cleanup: "refused"`, exit `21`) with `problem` naming it:

| Problem | Check |
| --- | --- |
| `preparation-unreadable`, `preparation-invalid` | The file reads as a `prepared: true` result with `preparationId`, `kernelVersion`, an absolute `source`, and an ownership record whose `root` is `temp`, whose `marker` is `torture-ownership.json` in it, and whose token is 64 hex digits. |
| `subject-root-not-canonical` | The root still resolves to exactly the path preparation recorded, so a symlink at the root or any ancestor is refused. |
| `subject-not-directory`, `subject-root-not-owned` | The root is a directory owned by the current user (POSIX). |
| `target-overlaps-source` | The root is not the source, inside it, or around it. |
| `target-overlaps-artifact-root` | The root is not the default artifact root (`$TORTURE_HOME/runs`, else `~/.torture/runs`), inside it, or around it. If the default root is misconfigured, this check reports `artifactRootCheck: "not-checkable"` and does not refuse. |
| `marker-absent`, `marker-not-regular-file`, `marker-not-owned` | The marker exists, is a regular file rather than a symlink, and is owned by the current user (POSIX). An unmarked directory is never removed, whatever its name. |
| `marker-malformed`, `marker-mismatch` | The marker is a JSON object whose `kind` is `torture-prepared-subject` and whose `preparationId`, `token`, `root`, `source` and `kernelVersion` equal the preparation result. Values are never printed. |
| `unexpected-subject-content` | The root holds only what preparation created: the marker, `preparation.json` and `repo`, plus macOS Finder metadata. A `.DS_Store` there is removed with the subject only when it is a regular file the current user owns that starts with Finder's header; a symlink, directory or other content by that name refuses the cleanup. A run directory written there with `--out` refuses the cleanup. |

Path overlap is decided after resolving symlinks, through the nearest existing ancestor for a path that does not exist, as `run` resolves artifact placement. The owner checks are defence in depth; the marker and its token are the ownership identity. `preparation.json` is not required to match, so a damaged copy does not block disposal.

When every check passes, cleanup removes everything except the marker (symlinks inside are unlinked, not followed), then the marker, then the empty root, and reports `cleanup: "removed"`, exit `0`. Because the marker goes last, a cleanup interrupted part way can be finished by running it again. A root that no longer exists is `cleanup: "already-absent"`, exit `0`: nothing was removed, and nothing needed to be. An unexpected failure is `cleanup: "failed"`, `problem: "internal-error"`, exit `1`. If it occurs after removal has begun, `markerRetained` reports whether the ownership marker still exists; an internal failure during an earlier check may omit that field. Usage errors exit `64`. Packets, receipts and the source are never touched; a receipt still verifies after cleanup, and a later handoff reports the subject record `absent`.

These checks guard against accidental deletion and path confusion already in place when cleanup is called: a wrong or reused preparation result, a replaced or symlinked root, a symlinked marker, a root that is the source or the run root, an unmarked leftover, unexpected content. They are not atomic. A same-user process that swaps paths between the checks and the removal is out of scope, and nothing here claims protection against it.
