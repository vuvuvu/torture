# Changelog

## 0.4.0-rc.4 (candidate)

This changelog describes TORTURE **0.4.0-rc.4**. This is a test candidate,
not a stable release. Once published, install `torture@0.4.0-rc.4` and refresh
the copied skill together. It combines the 0.4.0-rc.3 changelog evidence rule
with two snapshot changes that 0.4.0-rc.3 does not contain. Like 0.4.0-rc.3, it
does not contain the 0.4.0-rc.2 change.

- From 0.4.0-rc.3, unchanged: the critic and the skill are told that a changelog
  is evidence of what it says, not of behaviour. The critic prompt is the same.
- Preparing a pinned snapshot from a shallow source now stops before checkout
  with `unrepresentable-source-state` when the source's `HEAD`, branches and
  tags do not reach the commit and Git cannot find it in the disposable clone.
  The message says how to fetch it with full history. It used to fail as
  `internal-error` with a bare Git message (#64).
- The skill says that a pinned snapshot's source needs a `HEAD` that resolves to
  a commit, and how to set one in a new disposable repository. Documentation
  only (#65).
- Packets, schemas, receipts and routes are unchanged from 0.4.0-rc.3.

The 0.4.0-rc.3 entry below and the
[decision record](docs/maintainer/changelog-evidence-role.md) say that no live
review tested the rule. Both predate a live comparison in which 0.4.0-rc.1 and 0.4.0-rc.3 each
reviewed the same material once. 0.4.0-rc.1 judged three of the four graded
obligations correctly and 0.4.0-rc.3 all four; the difference was one adverse
changelog statement. One pair is a screening result. It does not show that the
effect repeats or that reviews are more accurate in general.
No live review has been run with 0.4.0-rc.4.

## 0.4.0-rc.3 (candidate)

This was a test candidate, not a stable release. It is built from 0.4.0-rc.1
and does not contain the 0.4.0-rc.2 change, which pairs each required verdict
with its statement.

- The critic and the skill are told that a changelog is evidence of what it
  says, not that the described work was done or behaves that way. On its own it
  supports neither a `PASS` nor a `FAIL` about behaviour. It stays in the packet
  and can still be reviewed. This is an instruction: the kernel does not check
  it, and no live review has tested its effect. Packets, schemas, receipts and
  routes are unchanged; the recorded critic prompt hash differs from
  0.4.0-rc.1.

## 0.4.0-rc.1 (candidate)

This was a test candidate, not a stable release.

- The critic is told to finish assessing every criterion and claim before it
  gives its overall verdict, as a separate last step of the same call, and to
  name in its reason what stands in the way and what would settle it. There is
  still one critic call. In four test calls on one packet the instruction made
  the reason more explicit; it has not been shown to make verdicts more accurate.
- `torture review` and `torture handoff` return `obligationResults`: how many
  criteria and claims were judged `PASS`, `FAIL` and `UNSUPPORTED`, and every
  verdict with its statement and evidence. They also return `criticVerdict`, the
  critic's overall verdict and reason. Neither changes the route. The existing
  fields are unchanged.
- The output without `--json` prints the critic's verdict and reason, the
  counts, and the verdicts that are `PASS`.
- Receipts stay at version 1.6 and the judgment schema is unchanged. `torture
  verify` also accepts receipt 1.7, which only an unpublished two-process
  experiment wrote. Its options `--staged-judgment` and
  `--reviewer-max-budget-usd` are refused. See the
  [record of that experiment](docs/maintainer/staged-judgment-experiment.md).

## 0.3.2

The version in source does not
establish registry publication: `npm view torture@0.3.2 version` shows whether
npm has it. Upgrade the CLI and the copied skill together: the skill stops when
the two versions differ.

- `torture run` and `torture review` keep what the checks and the critic return
  raw, up to a size limit, before anything is decided about it. A packet over
  budget after the checks, output that is not UTF-8, a refused or failed critic
  return and a receipt that could not be written used to lose it.
  Each cycle that runs a check now has an owner-only `capture-*` directory in
  the artifact directory, written before anything is decoded or refused.
  `evidenceCapture` in the `run` and `review` results, and `artifacts.capture`,
  name it and say what is cut, missing or not stored. At most 64 MiB of each
  check stream is kept, also when only temporary storage is left, unless
  cutting a file fails: it then stays whole length, and the entry says so. An
  entry for a check that could not be stored still gives its command and exit
  status.
  Packets, receipts, limits and routes are unchanged. See the
  [review guide](docs/high-level-review.md#what-is-captured).
- An artifact directory that cannot hold a capture stops the run before the
  first check, with `capture-storage-unavailable`. The checks used to run
  first and their results were then lost.
- The skill and the cloud guide say how to make a checksummed archive of the
  records before a session ends.
- `torture review` prints a `Meaning:` line under the route, such as
  "repairable findings" for `LOOP`. The route codes read like instructions, and
  they are not. README, the skill and the guides use the same words. The
  `Route:` line, JSON output, exit codes, route rules, critic prompt, packets
  and receipts are unchanged.
- A [glossary](docs/glossary.md) explains TORTURE's terms and compares results
  that look alike. The npm package includes it.

## 0.3.1

- The critic is told which verdicts a packet needs. In pinned snapshot reviews
  it sometimes answered the criteria and left out the claims, and the whole
  judgment was then refused as `invalid-judgment`
  (`judgment.coverage.missingObligation`). A `required-verdicts.json` beside
  the packet now lists every entry, the prompt names `snapshot.claims` where it
  asks for claim verdicts, and Claude's output schema asks for the exact
  number. The admission rules, packets and receipt format are unchanged. The
  recorded prompt and schema identities differ from 0.3.0.

## 0.3.0

0.2.1 was never published, so an upgrade from npm 0.2.0 includes both this
section and 0.2.1. The minor version changes because 0.2.1 and earlier cannot
verify the new receipts.

- `torture review` accepts a pinned snapshot: an input with `snapshot` reviews
  attributed claims against selected files of one commit, without a base or
  diff. It needs `--inspect-packet`. See the
  [review guide](docs/high-level-review.md#pinned-snapshot-explicit-alternative-to-a-change).
  These reviews write intent 3 and packet 1.2, which 0.2.0 and 0.2.1 cannot
  verify. Change reviews keep intent 2 and packet 1.1.
- Node 22 is supported from 22.19, beside 24 and 26, by the package, `torture
  doctor` and `cloud/setup.sh`. Node 22 reaches end of life in April 2027. The
  check workflow runs Node 24 only.
- `torture review --inspect-packet` (opt-in, needs `--input <file>`) pauses
  after the checks and before the critic. The review prints a
  `torture.packet-inspection` event with the packet path, its SHA-256 and a
  challenge, and reads one answer from stdin. A wrong digest or challenge, a
  timeout or a closed stdin stops before the critic with `not-invoked`.
- The skill ships `scripts/inspect-review.mjs`, which runs that pause from
  one-shot shell calls (`start`, `status`, `accept`, `decline`). A bounded
  supervisor owns the review process and runs the `torture` on PATH. A cut-off
  `start` is recovered by its session id with `status`. An identical
  `start` is refused, naming the earlier session, while that session runs or
  after it delivered an acceptance. A deliberate new cycle after an
  acceptance names it with `--supersede`. `accept` takes the digest of the packet you read and is
  refused, without using the one decision, when it differs from the shown
  packet or the deadline is near; the review checks the answer again.
- `inspect-review.mjs` no longer offers a decision when the review's pause
  arrives after the helper has begun stopping it. The session stays
  `stopping` and then finishes with exit 69.
- `torture run` and `torture review` accept `--reviewer-model` and
  `--reviewer-effort` for the critic. TORTURE passes them to the selected
  reviewer unchanged and never supplies one itself; without them the
  reviewer's defaults apply as before. A selection the reviewer is known not to
  honour is refused before checks and the critic. See
  [reviewer setup](docs/reviewer-setup.md#model-and-effort).
- New receipts are version 1.6, for change and snapshot reviews alike. They
  record the requested model and effort apart from what the runtime reported,
  which can be unknown. `torture verify` refuses a request that contradicts the
  receipt's own invocation flags. 0.3.0-rc.1 and earlier cannot verify them; receipts
  1.0 through 1.5 still verify.
- When `CLAUDE_CODE_EFFORT_LEVEL` is set, the receipt's reason for Claude's
  unknown effort names the level. Claude Code sends that level without a
  message, so the receipt used to read the same with and without it. The effort
  stays `unknown` and the receipt version is unchanged.
- `torture review` and `torture handoff` return `unsupportedClaims` and
  `unmetObligations` beside `findings`, so a review with no finding still shows
  what the critic could not establish. Routes and judgments are unchanged.
- The critic prompt says when evidence is enough for `PASS`, when missing
  evidence is also a finding, and which route to choose when several fit:
  `ESCALATE`, then `BLOCKED`, then `LOOP`. The critic may propose a narrower
  claim but cannot approve it in place of the original. New receipts record a different prompt identity.
  Admission rules, schemas and route precedence are unchanged, and the effect on
  live reviews has not been measured. See the
  [review record](docs/maintainer/evidence-sufficiency-review.md).
- The skill asks for evidence that connects the parts of a claim. At the packet
  inspection it separates a packet that must never be sent from an honestly
  disclosed gap that can be.
- When the review cycle stops without a verified review, `torture review` now
  sets `failedStage` and a `nextAction` that fits the critic invocation state,
  and names a kept packet as a record. It used to repeat the opening "supply
  the review semantics" step and leave `failedStage` out. `problem`, `detail`,
  exit codes and saved artifacts are unchanged. See
  [when the run stops](docs/high-level-review.md#when-the-run-stops).
- A packet that is over its byte limit without any check results is refused
  before any declared check runs, for `torture run` and `torture review`,
  changes and snapshots. It is still `packet-over-budget`; the detail says "would
  be at least" and that no check was run. The exact limit on the finished packet,
  the packet format and admitted packets are unchanged.
- Criteria and claims are named one way: `criterion:0` is the first criterion
  and `claim:0` the first claim, in the critic's text, the human output, error
  details and the docs. Recorded indices are unchanged.
- `torture verify` and `torture handoff` refuse more altered receipts: a
  judgment that differs from the reviewer output recorded beside it, a receipt
  and packet version no kernel paired, a configuration record on a receipt
  older than 1.6, and a packet or receipt whose run directory or file was named
  for another. Receipts from earlier kernels still verify, with one known
  exception: a judgment whose output, over 4000 bytes long, repeats a JSON key
  with another value only past the kept bytes is refused. Verification still
  does not show who wrote a receipt; see
  [what an edited artifact can still pass](docs/trust-model.md#what-an-edited-artifact-can-still-pass).
- Known limit: a runtime's report is not proof of the model that answered, and
  neither runtime reports effort. Reviews of the same evidence can end on
  different routes; see the
  [validation record](docs/maintainer/0.3.0-rc.1-validation.md).
- Known limit: a Codex critic is not confined to the packet and may load your
  personal skills. See the [trust model](docs/trust-model.md#reviewer-boundary).
- Live acceptance: 0.3.0-rc.6 reviewed one small change correctly with each
  reviewer. See the [record](docs/maintainer/0.3.0-rc.6-live-acceptance.md) for
  what one case does and does not show.
- The skill's evidence guide adds a packet inspection checklist.
- The critic also gets the packet as files it can read by line:
  `packet/index.json` and one file for each long text. `packet.json` is one
  line, and Claude Code returned only the start of a large one unless the
  critic asked again. The packet, its hash and its budget are unchanged. New
  receipts record a different `effectiveCriticPromptSha256`.
- The critic TORTURE launches is the file its probe admitted. Before, the name
  was looked up on `PATH` again at launch, so a declared check could put another
  file in its place. A changed or missing file is now refused and nothing is
  launched. This covers the named file, not a program a wrapper script starts,
  and is not protection against a hostile process of the same user; see the
  [trust model](docs/trust-model.md#reviewer-boundary).
- When a declared check or the critic ends, times out or is cancelled, the
  processes it left in its process group are stopped before TORTURE goes on.
  Before, only the shell or the CLI itself was signalled. A check cancelled by a
  stop request ends the run as `check-cancelled`, before any further check or
  the critic. Each launch takes about 0.2 seconds longer. This is cleanup, not a
  sandbox; see the
  [trust model](docs/trust-model.md#what-torture-stops-when-a-command-ends).
- Evidence that is not valid UTF-8 is refused instead of recorded with
  replacement characters. Before, a text file or check output with other bytes
  reached the critic and the packet hash as altered text. A diff or recorded
  check output now stops the run as `evidence-not-utf8` and a supporting file as
  `supporting-content`, with no packet, critic call or receipt. A change or
  check that ran before can therefore stop now; have the check print UTF-8. Valid
  text is recorded as before, and a snapshot file that really contains U+FFFD is no
  longer refused. See the [trust model](docs/trust-model.md#evidence-identity).
- The intent schema and skill describe `startLine` and `endLine` for
  `supportingFiles` in a change review. They already worked. A malformed range
  is now refused as an invalid intent.
- The skill tells agents to check sandbox limits before doctor and request
  native approval for commands that need it, without bypassing a denial.
  It sets a 4-hour inspection limit when a person may have to
  act during the pause. The CLI default stays 10 minutes.

## 0.2.1

Merged to `main` but never published to npm. Upgrade the CLI and the copied skill
together: the skill stops when the two versions differ. Receipts verify in both
directions between 0.2.0 and 0.2.1.

- Added `cloud/setup.sh` and [a guide](docs/claude-cloud.md) for running
  reviews in Claude Code cloud sessions.
- Security: the Claude critic now gets an explicit tool allowlist
  (`--tools Read,Glob,Grep`) and no skills. `--restricted` alone left
  messaging, notification, scheduling, agent and edit tools available in
  cloud sessions, within reach of a prompt injection in a packet.
- In a Claude cloud session, declared checks receive the container's proxy
  address and CA bundle paths, so checks that use npm no longer hang.
  A proxy URL that carries a login is withheld. Other environments are
  unchanged.
- Documented that the scrubbed check environment is not a secrecy boundary:
  a check can read TORTURE's own environment through the operating system.
  This was already so in earlier versions and is not fixed here.

## 0.2.0

The version in source does not
establish registry publication. Use the [local package instructions](docs/getting-started.md)
before publication. The [prerelease preparation record](docs/maintainer/0.2.0-release-readiness.md)
documents earlier validation and its limits. RC14 combined first-use
corrections, evidence integrity changes and guarded Finder metadata cleanup.
RC13 carried contract consistency corrections. RC12 corrected premature
stable version metadata without changing the implementation.
Each public document and the bundled skill references now state the version
they describe, and the check suite fails when one differs from the package
version.

### Release preparation fixes

- Current-state preparation now refuses tracked entries marked
  assume-unchanged or skip-worktree. It leaves the source index unchanged
  and does not restrict committed-candidate reviews.
- Canonical packet hashing and byte counting preserve own JSON keys at
  every depth, including `__proto__`. Ordinary packet encoding is unchanged;
  the frozen receipt fixtures still verify. An artifact that relied on an
  omitted key to match its recorded binding no longer verifies.
- Refreshed the entry guide and review references to separate reviewer
  judgment, deterministic admission, runtime access and receipt verification.

### Changes since 0.1.3

- Added public `doctor`, `prepare-subject`, `handoff` and `cleanup-subject`
  commands for readiness, disposable candidate preparation, verified handoff,
  and ownership-checked cleanup.
- Live `run` requires the caller to select `--reviewer claude` or
  `--reviewer codex`. It does not choose or substitute a reviewer.
- Intent version `2` separates the requested mission and criteria from worker
  claims. The critic must return a verdict for every criterion and claim;
  whitespace-only required content and check commands are refused.
- Packets and receipts bind the candidate tree and effective reviewer policy.
  The maintained frozen-receipt suite checks older receipt compatibility.
- Run artifacts default to `$TORTURE_HOME/runs`, otherwise `~/.torture/runs`,
  outside the working directory. They are retained after subject cleanup.
- Declared checks run in separate candidate extractions. Long output keeps its
  beginning and end with an explicit omission marker; output size does not
  replace the command's exit status or timeout result.
- Preflight checks intent and configuration, subject state, artifact placement,
  live reviewer admission, and required supporting content before declared
  checks. Run results distinguish operational failures, prepare-only stops and reviewer invocation
  state. Handoff exposes the admission rules behind a refused judgment.
- Claude review removes WebSearch as well as the tools removed by restricted
  mode. Codex reads remain unconfined; see the [trust model](docs/trust-model.md).

### Installation and migration

Install the CLI outside reviewed projects with an explicit npm `--prefix`.
Refresh the complete bundled skill after upgrading, using the documented
contents-copy command so an existing installation is updated without nesting
another `torture` directory. The copied skill and CLI versions must match.

Existing 0.1.3 integrations must adopt intent version `2`, explicit reviewer
selection, and the documented artifact and lifecycle semantics. See
[getting started](docs/getting-started.md) for the agent workflow and the
[CLI contract](docs/calling-torture.md) for programmatic integration.

### First-use corrections

New in rc.14. They come from a first-user trial of rc.13. They change no
route, receipt, packet or `torture review` exit code. Earlier candidates
refused the invocations below as usage errors (exit 64): the two `--help`
forms now exit 0, and `doctor --json` exits as `doctor` does without it (0
ready, 21 not ready).

- `torture run --help` and `torture verify --help` print that command's
  usage on stdout and exit 0, as the other commands' help does. Earlier
  candidates printed the general usage on stderr and exited 64.
- `torture doctor` accepts `--json` once, as `review` does. The result is
  JSON either way. Earlier candidates rejected the flag as a usage error.
- A `torture review` readiness stop names doctor's problems in its
  `detail`, so a mistyped `--reviewer` says that the name is not a bundled
  runtime. `problem: "readiness-failed"` and exit 24 are unchanged. The
  probe error for an unknown runtime, seen by `doctor` and `run`, now lists
  the bundled runtimes.
- `npm run check` does not test an agent activating the installed skill.
  The [journey branch validation record](docs/maintainer/0.2.0-rc.14-journey-validation.md)
  describes the manual activation test on that branch.

### Evidence integrity

New in rc.14. A verified receipt records what the critic claimed. In one
live rc.13 review the critic found a real floating-point defect but gave a
false example for it (`1.1s` gives exactly `1100`, not
`1100.0000000000002`) and asked for a test that passed before any repair;
the receipt verified and the false value was repeated as fact. No
validator rule, packet, judgment or receipt format changed.

- The critic prompt asks the critic to treat only recorded packet evidence
  as observed, to mark values it derived as
  `(derived, not recorded in the packet)`, to acknowledge recorded evidence
  that bears against a finding or verdict, to name a repair test only if it
  fails on the reviewed candidate, and to say when a verdict rests on a
  criterion labelled `Inferred from the request:`. The effective prompt
  identity recorded in new receipts (`effectiveCriticPromptSha256`) differs
  from rc.13. Whether a critic follows these instructions is unmeasured.
- The `authority` statement in `handoff` and `torture review` results adds:
  a verified receipt does not show that a finding, its examples or its
  suggested tests are correct. The `torture review` human output heads
  findings as the critic's claims.
- The skill reports findings as the critic's claims, labels each relayed
  example as observed, critic-derived, corroborated, contradicted or
  unresolved, and reports evidence against a finding as a dispute with its
  provenance, apart from the unchanged route and receipt. A reproduction
  after the review needs the human's or the surrounding task's authority
  and stays bounded. A suggested test shows a repair only if it fails on
  the reviewed candidate. Evidence that was not in the packet is reported
  as new, not as ignored.
- The skill labels a criterion the caller inferred from the request with
  `Inferred from the request:` in its text, so it is not presented as one
  the human asked for. The intent format is unchanged.
- `tests/evidence-integrity.ts` pins what the kernel does and does not
  establish about a finding's content, over the rc.13 case in
  `fixtures/evidence-integrity/`.

### Contract consistency corrections

New in rc.13. These change what callers of earlier release candidates see.
The [RC13 validation record](docs/maintainer/0.2.0-rc.13-validation.md)
lists what was run.

- `run` reports every stop before the critic as `route: null` with the stop
  in `problem`. Candidates up to rc.12 reported an unadmitted reviewer, an
  unavailable prompt or schema, and workspace, range, evidence and packet
  stops as `route: "BLOCKED"` with the stop in `routeReason` and no receipt.
  A harness that matched `route: "BLOCKED"` for those stops must match
  `problem`. Exit code 21 is unchanged. A route now comes only from route
  derivation after the critic boundary, and `handoff` reports such a stop as
  `occurred: false` with the stop as `blocker`.
- The `torture review` scope token covers the review input as well as the
  prepared scope, and `scope` gains `inputSha256`. Changing the mission,
  criteria, claims, checks or disclosures after the scope was shown stops
  with `scope-token-mismatch` before any check. Tokens from earlier
  candidates are stale. A matching token shows that scope and input are
  unchanged; accepting them remains the caller's act.
- `review()` copies the review input when the call starts and hands the
  scope callback a copy of the scope. A program that changed its input
  object or the offered scope during the call, for example inside
  `acceptScope`, could previously have one input accepted and another
  reviewed. Input that cannot be serialized as JSON, such as a circular
  reference, is refused as needs-input; any other non-JSON value is
  reviewed as `JSON.stringify` would serialize it. The CLI reads its input
  from a file and was not affected.
- A stale token is recorded as scope `not-reached`, not `rejected`.
  `rejected` is recorded only when the interactive prompt was declined.
- `torture review` refuses an input key the intent schema does not define,
  as needs-input (exit 23), before anything is prepared. Earlier candidates
  dropped such keys, so a misspelled `knownRisk` lost a disclosure without
  notice. `torture run` still ignores unknown intent keys.
- An empty or whitespace-only `knownRisks` or `omittedEvidence` entry is
  refused at intent admission (`invalid-intent`), in the validator and the
  intent schema. Earlier candidates admitted it, ran the declared checks,
  and then failed packet validation. Packet validation and `verify` are
  unchanged.
- A live `run` observes the review workspace a third time, after evidence
  capture and before the critic. A change made while declared checks ran
  now stops the run as `evidence-time-source-mutation` with no critic call
  and no receipt. Earlier candidates recorded it in a `BLOCKED` receipt as
  `critic-time-source-mutation`, which named the critic window for a change
  a check had made. That reason keeps its name and now covers the critic
  boundary only; receipts from earlier kernels verify unchanged.
- The critic prompt states every admission rule the validator applies:
  an approval needs an empty `unsupportedOrAmbiguousClaims`, a failed or
  timed-out declared check makes approval inadmissible, `LOOP` needs a
  finding, and `BLOCKED` or `ESCALATE` must record a reason. It describes
  `returnTo` as a consistency label that grants no authority, and
  `CRITIC_ERROR` without presupposing a prior critic. No validator rule
  changed. The effective prompt identity recorded in new receipts
  (`effectiveCriticPromptSha256`) differs from rc.12, so earlier critic
  measurements describe the earlier prompt.
- The judgment schema bounds `obligationVerdicts[].index` at
  9007199254740991, the largest safe integer. The validator already refused
  a larger index; the schema accepted it. No validator rule changed. The
  schema identity recorded in new receipts
  (`effectiveJudgmentSchemaSha256`) differs from earlier candidates.
- `torture review` reports an unexpected cleanup error as `cleanup-failed`.
  Earlier candidates reported it as `cleanup-refused`, the name for a guard
  that declined and removed nothing.
- Each Claude receipt's isolation record lists two more gaps: the canary
  measurements were made on Claude Code 2.1.284, not the recorded version,
  and the WebSearch removal is configured but unmeasured.
- Governance, architecture, trust model and walkthrough no longer say the
  reviewer runs with the user's configured model: both adapters skip user
  configuration. Architecture and the CLI contract describe `torture review`.
- `torture run --max-packet-bytes` accepts digits only; `12abc` and `2e5`
  are usage errors.

### macOS Finder metadata in prepared subjects

New in rc.14.

- `cleanup-subject` removes a `.DS_Store` in the subject root instead of
  refusing with `unexpected-subject-content`, after every ownership check
  has passed, and only when it is a regular file the current user owns that
  starts with Finder's header. A symlink, directory, FIFO, another user's
  file or other content under that name is still refused, as is anything
  else preparation did not create.
- `prepare-subject` adds `.DS_Store` to the review repository's own
  `.git/info/exclude`, so untracked Finder metadata no longer makes the
  subject unclean for preparation or `run`. The rule is not in the
  candidate tree or packet and changes no user configuration. A `.DS_Store`
  the candidate tracks is still reviewed; an untracked one written while the
  critic runs is no longer observed as a critic-time change. The rule
  matches only files by that name: it does not hide a directory named
  `.DS_Store`, at any depth, or what it holds. Other ignore rules still
  apply, and Git does not report an empty directory.

### Release preparation fixes

- Corrected the locale-sensitive invalid-UTF-8 test fixture to write exact bytes
  with Node, including on macOS.
- Added installed-package regressions for repeated skill upgrades and npm's
  parent-project installation behavior.
- Earlier release preparation added macOS 15 and Node 26 jobs. The current
  check workflow configures Ubuntu 24.04 with Node 24. Configuration alone
  does not establish that remote CI has passed.
- Reworked first-use, upgrade and troubleshooting guidance around the package
  version being installed and the environment the coding agent actually uses.

### Limits

Review approval remains bounded to the selected candidate, mission and supplied
evidence. Verification checks recorded artifact consistency, not whether the
critic found every defect. Reviewer model identity is not attested, and
readiness does not establish invocation-flag compatibility. Declared checks run
local code; live reviews send their evidence through the selected reviewer CLI.

See the [prerelease preparation record](docs/maintainer/0.2.0-release-readiness.md)
for historical validation. Release evidence must identify the exact tested revision.
