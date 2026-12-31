# Reviewing with `torture review`

`torture review` is the normal way to run a TORTURE review. One command
checks readiness, prepares a disposable exact candidate outside your
source repository, binds your review semantics to that candidate, runs one
kernel cycle with at most one critic call, assembles a verified handoff,
and removes the disposable candidate through the ownership-guarded cleanup.
It prints one result.

### Pinned snapshot (explicit alternative to a change)

A pinned snapshot reviews what one existing commit says, not a change. One
commit is enough, including a root commit with no parent. Use
`torture review --source <repo> --input <file> --reviewer <name> --inspect-packet --json`
without `--base`, `--candidate` or `--current`. The input selects this mode
with `snapshot`; no empty change ever selects it. `workerClaims` is `[]`, and
`snapshot` replaces `supportingFiles`.

The field, hash, line and quotation rules, with a complete example, are in the
bundled [pinned snapshot input](../skills/torture/references/intent-preparation.md#pinned-snapshot-input).
What to check in the packet is in
[inspecting a snapshot packet](../skills/torture/references/evidence-guide.md#inspecting-a-snapshot-packet).
Missing references and mismatched selections stop before dispatch. The tool
cannot infer an undeclared dependency.

Inspect scope including the declared gaps before using `--accept-scope`.
The normal disposable checkout and declared check extraction still apply;
only selected evidence enters the packet. Checks are caller-authorized shell
commands, not sandboxed. Use only trusted static probes for untrusted source.
Inspect the actual packet (at most 180,000 canonical bytes) and echo that
attempt's challenge and digest only if authorized. Prepare-only is not resumable.
Snapshot intent 3, packet 1.2 and the receipt carry the manifest. Claim verdicts
index external assertions, not worker accomplishments. A verified receipt
establishes consistency, not authenticity, proof validity or repository-wide coverage.

### Change reviews

You still own the meaning of the review: the mission and acceptance
criteria, the worker's genuine claims, checks that could expose a failure,
the evidence that matters, the reviewer runtime, and the decision whether
the prepared scope is the one you meant. TORTURE owns the mechanics and
every lifecycle file. You do not save preparation results, write
`intent.json`, sequence low-level commands or clean up by hand.

This page describes TORTURE 0.4.0-rc.1.

## Two ways to run it

The [bundled skill](../skills/torture/SKILL.md) handles intent clarification
and a bare `$torture` invocation in chat. With no review request it observes
the immediate environment and offers three choices before any preparation,
declared check or critic call. This adds no CLI menu or automatic reviewer
selection; the two command paths below remain unchanged.

A clear request authorizes one review within its reviewer and cost limits.
The agent inspects and accepts the actual scope under that request, asking
only for unresolved decisions rather than repeated approval. A cycle has
one reviewer, one packet and at most one critic invocation. A request for
several reviews is valid but needs separate cycles; the skill asks which to
run first and does not orchestrate the rest, run critics in parallel or
reconcile results. After a bare invocation, choosing a review and answering
its questions authorizes preparation and scope inspection; the critic call
still needs the human to ask for that review to run.

**A human at a terminal** answers prompts and accepts the scope in one
invocation:

```sh
torture review --current --reviewer claude --interactive
```

`--interactive` asks for any semantic field your input file does not
supply, then shows the prepared scope and asks you to type `yes`. Anything
else rejects it, and no check or critic runs. It needs a terminal on both
stdin and stdout and cannot be combined with `--json`.

**An agent or script** makes two calls with the same arguments:

```sh
# 1. Prepare and show the actual scope. No checks, no critic. Exits 23.
torture review --base main --reviewer claude --input /path/outside/repo/review-input.json --json

# 2. After inspecting that scope, accept exactly it.
torture review --base main --reviewer claude --input /path/outside/repo/review-input.json \
  --accept-scope <token-from-call-1> --json
```

Without `--interactive`, `torture review` never prompts, even on a
terminal. There is no `--yes` and no bare `--accept-scope`.

## Semantic input

The input file holds the caller-owned fields of the review intent. This
section describes a change review (intent version 2); a
[pinned snapshot](#pinned-snapshot-explicit-alternative-to-a-change) uses
intent version 3 and its own input. It is **your** file: write it anywhere outside the source
repository, or pass it on stdin with `--input -`. Otherwise stdin is read
only for the [packet inspection](#packet-inspection-opt-in) answer.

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

Leave out `intentVersion`, `repo`, `base` and `candidate`. TORTURE binds
them to the subject it prepared, and values you supply cannot override
them. Any other key is refused as needs-input (exit 23) before anything is
prepared, so a misspelled field such as `knownRisk` cannot drop a
disclosure without notice. The low-level `torture run` intent keeps
ignoring unknown keys. `supportingFiles`, `knownRisks`, `omittedEvidence` and
`callerRequest` are optional; `callerRequest` is required with
`intentSource: "verbatim-request"`. How to choose each field honestly,
including checks that could defeat a claim, is in the bundled skill's
[intent preparation](../skills/torture/references/intent-preparation.md).

TORTURE validates the shape of this input before preparing anything. That
check says nothing about whether the mission is meaningful, whether the
claims are the worker's own, or whether a check proves anything. TORTURE
never invents claims, criteria or checks, and never fills a missing one
with a placeholder.

Everything else the command writes is a tool-owned lifecycle record (see
[what is kept](#what-is-kept)). Do not edit those records or feed them back
in.

## Selecting the candidate

There is no guessed base, no merge-base substitution and no fallback
between modes.

| Command | Reviews |
| --- | --- |
| `--current` | Current tracked and non-ignored untracked working state against `HEAD`. |
| `--current --base main` | Committed branch changes since `main` **plus** the working changes. |
| `--base main` | The committed candidate `HEAD` against `main`. Working files are outside the review. |
| `--base main --candidate feature` | The committed `feature` against `main`. |

`--candidate` cannot be combined with `--current`. With `--current` and no
working change, the command stops with needs-input rather than switching
to a committed review. `--source <dir>` selects the repository; the
default is the Git repository containing the working directory. Your
source branch, index, `HEAD` and working files are not changed by
preparation.

Current preparation stops with `unsafe-current-index-flags` if Git lists a
tracked path marked assume-unchanged or skip-worktree. TORTURE does not clear
the flags. Use a checkout without those flags or select committed changes.
See the [source Git rules](calling-torture.md#preparing-the-subject) for how
configuration affects the candidate.

## Accepting the scope

The first call prepares the candidate and returns its actual scope:

- source, base, original candidate, candidate and candidate tree;
- whether the candidate is a temporary review commit (made only in the
  disposable repository, never in your source);
- every changed path, every included untracked file and every omission
  that preparation reported;
- the ignored-file limitation: ignored files are never enumerated or
  included, so TORTURE cannot tell you whether one matters;
- `inputSha256`, the SHA-256 of your review input in canonical form;
- a scope token.

Then it cleans up the disposable candidate and exits 23. Before accepting,
decide whether the scope is the review you meant: whether unrelated
untracked work was swept in, whether a reported omission or an ignored file
is material, and whether the original obligation can still be reviewed
honestly. The token accepts the listed omissions together with the scope.

The second call prepares the candidate again and recomputes the token. It
covers the source, base, original candidate, candidate tree, whether a
temporary commit was made, changed paths, included untracked files, the
omissions (those you declared in `omittedEvidence` plus those preparation
reported), and your review input: the mission, acceptance criteria, intent
source, caller request, worker claims, checks, supporting files and known
risks. It also covers whether [packet inspection](#packet-inspection-opt-in)
is on: a token shown with `--inspect-packet` is refused without it, and a
token shown without it is refused with it, so the two calls must agree on
that flag. It does not cover temporary paths, preparation ids or
temporary-commit timestamps, so re-preparing unchanged work with unchanged
input gives the same token. A temporary commit is made again on each call,
so its id usually differs between the two calls while the candidate tree
stays the same: judge the tree, not the temporary commit id. If anything it covers
changed, for example a new untracked file or an edited check, the call
stops with needs-input (`scope-token-mismatch`) before any check runs, and
you inspect the new scope. Comparing `inputSha256` between the two results
tells you whether the input was what changed. The exact candidate
commit appears in the result and receipt either way.

A program that calls `review()` directly gets the same guarantee within one
call. The input is copied when the call starts, and the token, the bound
intent and the packet all come from that copy. Changing your own input
object afterwards, including inside the `acceptScope` callback, changes
nothing about the review in progress. The callback receives a copy of the
scope for the same reason. Input that cannot be serialized as JSON (a
circular reference, for example) is refused as needs-input before anything
is prepared. Any other non-JSON value, such as a `Date` or `undefined`, is
reviewed as `JSON.stringify` would serialize it, so pass plain JSON data.

The token detects change. It is not an identity, a signature or a grant of
authority. A matching token shows that the scope and input are the ones
shown when it was issued. It does not show that anyone inspected them:
accepting is your act, made by passing the token, or by answering yes under
`--interactive`.

`torture review` records the scope gate in its handoff as `accepted` when
the token matched or the prompt was answered yes, `rejected` when the
prompt was declined, and `not-reached` otherwise. `not-reached` includes a
scope that was shown and not yet decided, and a token that no longer
matches. It never records `claims-narrowed`: that disposition is a
caller's own declaration to `torture handoff`.

For an agent, accepting this token records its inspection of the scope.
It does not replace critic authorization or require another human prompt
when the actual scope still satisfies the existing authorized request.

TORTURE never narrows a scope for you. To review less, change your
selection or the source state, and revise your own input truthfully:
resupply the original obligation, keep the worker claims honest, and
disclose the gap in `knownRisks` or `omittedEvidence`. Revised input needs
a new token: a call with the old one stops and shows the scope again.

## Packet inspection (opt-in)

Use `--inspect-packet` when you want to read the actual packet before the
critic call is spent. It is optional for a change review and mandatory for a
pinned snapshot. It requires `--input <file>` and cannot be combined
with `--interactive`. Pass it on both the scope call and the accepting
call. The scope token binds the setting, so if you leave it off the second
call by mistake, that call stops with `scope-token-mismatch` before any
check or critic runs. It does not silently run an uninspected review.
After the packet is persisted and self-checked,
TORTURE writes one JSONL line to stderr:

```json
{"event":"torture.packet-inspection","version":1,"packetPath":"…/packet.json","packetSha256":"…","challenge":"…","timeoutMs":600000,"answer":"…"}
```

It then waits for one line on stdin, for at most `timeoutMs`
(`--inspect-packet-timeout-ms <n>`, default 600000). The `challenge` is new
for every attempt, so to accept you must echo this attempt's values:
`<challenge> <packetSha256>`. To decline, send `reject`. With `--json`
there is still no human prompt, but the command waits for this answer.
stdout still gets only the final result. A program calling `review()` passes an
`inspectPacket` callback. It receives the same fields and accepts by
returning `{ challenge, packetSha256 }`. `null` declines.

On acceptance, nothing is rebuilt. Before the critic, TORTURE re-reads the
persisted packet, which must still equal the packet captured in memory
exactly. It also observes the review workspace again, after the pause. The
critic receives that same packet. The packet does not change if your source
changes during the pause.

Any other answer means no critic is invoked, no route is recorded and no
receipt is written. The packet is kept in the lifecycle directory, and
`packetInspection` in the result records what happened:

| Answer | `packetInspection.state` | `problem` | Exit |
| --- | --- | --- | --- |
| `reject` | `declined` | `packet-inspection-declined` | 23 |
| a challenge or digest that does not match | `mismatch` | `packet-inspection-mismatch` | 23 |
| no answer within `timeoutMs` | `timed-out` | `packet-inspection-timeout` | 23 |
| stdin closed (EOF) | `failed` | `packet-inspection-failed` | 24 |
| the callback threw an error | `failed` | `packet-inspection-failed` | 24 |
| packet file changed during the pause | `changed` | `packet-changed-during-inspection` | 24 |
| review workspace changed during the pause | `accepted` | `evidence-time-source-mutation` | 24 |
| cancelled (SIGINT or SIGTERM) | `aborted` | `aborted` | 24 |

To recover, correct your input or selection and run `torture review` again
from the start. That run prepares a new subject and a new packet, and you
accept the new scope it shows. TORTURE does not retry, and the kept packet
cannot be resumed or edited. Without `--inspect-packet` a change review runs as
before, and the result has no `packetInspection` field.

### From one-shot shell calls

An agent whose shell calls each end with their command cannot keep the
review's stdin open between reading the packet and answering. The skill
ships `scripts/inspect-review.mjs` for that case, so the agent writes no
background process or answer file:

```sh
node <skill>/scripts/inspect-review.mjs start -- --current --reviewer <name> --input <file> --expect-version <v>
node <skill>/scripts/inspect-review.mjs start -- --current --reviewer <name> --input <file> --expect-version <v> --accept-scope <token>
node <skill>/scripts/inspect-review.mjs status  --session <id> [--wait-ms <n>]
node <skill>/scripts/inspect-review.mjs accept  --session <id> --packet-sha256 <sha256>
node <skill>/scripts/inspect-review.mjs decline --session <id>
```

`start` runs `torture review <arguments> --inspect-packet --json` under a
short-lived supervisor, which owns the child's stdin and stderr. It always
runs the `torture` that `PATH` resolves, the one `doctor` and
`torture review --help` checked, and reports it as `cli`; without one it
refuses with `torture-not-on-path` and starts nothing. Use it for the scope
call too, so the token binds the gate. `start` writes the session id to
stderr at once, then returns when the pause is reached, the review
finishes, or `--wait-ms` (default 60000) passes. If the host cuts that call
off, recover the session with `status --session <id>` using the id from the
call's stderr. A `start` never returns an older session's packet. An
identical `start` (same directory, `torture` and review arguments) is
refused with exit 69 and starts nothing in two cases. It gets
`session-in-progress` while the earlier session runs, and
`accepted-session-exists` after that session delivered an acceptance. Both
name the earlier session in `previousSession`, so neither the checks nor the
critic run twice. The packet a running session shows was captured when it
started. If you changed the input or source since, decline it and begin
again with a scope call; the kernel refuses the old token for the changed
input. After an acceptance, a new cycle of the same request needs its own
authority; then pass `--supersede <that session>` to `start`. Any other id
is refused with `supersede-mismatch`, and `--supersede` never replaces a
running session. A session that ended without an acceptance does not block
the identical `start`.

At the pause, `inspection` carries the event's `packetPath`,
`packetSha256`, `challenge` and `deadline`. Read the packet, then `accept`
with the `packetSha256` of the packet you read, or `decline`. The helper
refuses, with exit 69 and without using the decision, a digest that is not
the shown one, a `--challenge` (optional) from another attempt, and a
decision within two seconds of the deadline or after it. Otherwise it
forwards this attempt's challenge and your digest once, and the kernel
checks them again. A session takes one decision. A second `accept` or
`decline`, a decision when the session is not at the pause, and any
decision after the supervisor stopped are refused with exit 69 and deliver
nothing. `delivered: true` means the answer was written to the review's
stdin; the finished result's `packetInspection.state`, copied to
`decision.reviewOutcome`, says what the review did with it.

The pause waits 600000 ms by default. When a person may have to act during
it, because they keep the decision or the agent's host asks them to approve
the `accept` command, pass a longer `--inspect-packet-timeout-ms` among the
review arguments and tell them the deadline. The skill uses 14400000 (4
hours). The helper's runtime bound (`--max-runtime-ms`,
default two hours plus that timeout) must exceed it.

Each command prints one JSON document. A finished session exits with the
review's exit code and carries the review result (without `stages`; the
full document is at `review.resultPath`). Exit 75 means the session is still
running; exit 69 means the helper refused or lost the session (`problem`);
exit 64 is a helper usage error. At the runtime bound the supervisor sends
the review SIGTERM; TORTURE finishes any running check or critic call,
cleans up, and the session reports `helper-runtime-exceeded`. If the review
ends without a readable result, the invocation is `not-invoked` when no
accepting answer was delivered and `unknown` otherwise. `status` reports
`supervisor-lost`, with the invocation `unknown`, only when the supervisor
process is gone or far past its runtime bound; a merely late heartbeat is
reported as `heartbeatStale`. A review still at the pause whose supervisor
is gone sees its stdin close and stops before the critic.

Sessions are private directories under `$TORTURE_HOME/inspections`, else
`~/.torture/inspections`. They hold the request arguments, state, the
review's stdout and stderr, and no environment. Like runs, they are kept
until you delete them; delete a finished session's directory when you no
longer need it. The helper never edits the packet or any run artifact,
reruns checks, retries or resumes.

## Results

`--json` prints exactly one JSON document on stdout; prompts and notices
go to stderr only. Without `--json` the same result is printed as a short
report, with a `Meaning:` line under the route. Read `status` first; it is
authoritative.

| `status` | Exit | Meaning |
| --- | --- | --- |
| `review-completed` | 0, 20, 21, 22 | A verified review. The exit is its route: `APPROVED` 0, `LOOP` 20, `BLOCKED` 21, `ESCALATE` 22. |
| `needs-input` | 23 | Something only you can supply: semantics, reviewer, selection, or scope acceptance. `needsInput` lists each `field` and `detail`. |
| `operational-failure` | 24 | The command could not complete: readiness, preparation, storage, verification or cleanup. `problem` and `detail` say which. |
| `internal-error` | 1 | An unexpected failure. |
| (usage) | 64 | Invalid arguments. With `--json`, a document with `status: "usage-error"`. |

A verified `BLOCKED` is a completed review, not an operational failure.
Exit 21 here always means a verified `BLOCKED`, never a missing input or a
failed stage. Do not infer a route from an exit code; read `route`. The
[glossary](glossary.md#reading-a-result) says what each route means and compares
outcomes that look alike.

Key fields:

- `route`, `routeReason`, `findings`: present only when TORTURE verified the
  persisted packet and receipt and the handoff matched them. Otherwise
  `route` is `null`. `findings` are what the critic recorded. Verification
  shows they are recorded consistently, not that a finding, its examples or
  its suggested tests are correct; the human output heads them as the
  critic's claims and the `authority` statement says the same.
- `unsupportedClaims`: the claims the critic recorded as unsupported or
  ambiguous, each with its `claim`, `status` and `requiredResolution`, exactly
  as in the judgment. The judgment gives them no id.
- `unmetObligations`: every criterion or claim whose verdict is not `PASS`,
  with an `id` such as `claim:0` (counted from 0, so `claim:0` is the first
  claim), its `statement` from the packet, the `result`
  and the critic's `evidence` text as the reason.
  Neither list is a finding, and neither changes `findings` or the route. Read
  them even when `findings` is empty. An empty list means none was recorded.
  Both are `null` when there is no verified, admitted judgment;
  `unmetObligations` is also `null` for older packets without verdicts.
- `obligationResults`: the critic's verdict on every criterion and claim.
  `criteria` and `claims` each hold a `total` and the number of `PASS`, `FAIL`
  and `UNSUPPORTED`. `verdicts` lists each one as `unmetObligations` does,
  `PASS` included. The counts are arithmetic on the critic's labels, not a score
  or an approval rate, and nothing uses them to choose a route: two `FAIL`
  claims can be `LOOP`, `BLOCKED` or `ESCALATE`. `null` when there is no
  verified, admitted judgment, and for older packets without verdicts; a count
  of `0` means that none was judged so.
- `criticVerdict`: the critic's overall `status`, its `reason`, and the
  `returnTo` label, from the same judgment and `null` without one. `route` is
  the outcome. They differ when something else decided the route, such as a
  source change during the review.
- `reviewerConfiguration`: the critic model and effort that were `requested`,
  what the runtime `reported`, and a `comparison`; see
  [reviewer setup](reviewer-setup.md#what-the-receipt-records). `null` without
  a verified receipt 1.6 or 1.7.
- `checks`: each declared check's outcome, read from the verified packet.
- `lifecycle.state` and `verification.state`: `verified` only when both
  were established. `verification.receiptPath` is the durable receipt.
- `invocation.state`: whether TORTURE entered the reviewer adapter
  (`not-invoked`, `invoked` or `indeterminate`). `invoked` means the adapter
  returned a result, not that a critic process started: a launch that failed
  (`spawn-failed`) is `invoked` too. Never treat `invoked` or
  `indeterminate` as permission to call a critic again.
- `scope`: the prepared scope and its token.
- `cleanup`: the cleanup result. A cleanup that did not complete makes the
  command an `operational-failure` (exit 24) even when the review itself
  was verified; the verified route stays in `route`. `problem` is
  `cleanup-refused` when an ownership guard declined and nothing was
  removed, and `cleanup-failed` when cleanup hit an unexpected error and
  the subject may be partly removed.
- `artifacts`: where each lifecycle record was written.
- `evidenceCapture`: what was kept of the checks and the critic call, whatever
  the outcome; `null` when nothing ran. See
  [what is captured](#what-is-captured).
- `authority`: what the result does not authorize.
- `failedStage`: the stage that did not complete. `run` is the review cycle
  itself; see [when the run stops](#when-the-run-stops).
- `nextAction`: the next step the result supports.
- `stages`: raw results from each stage, kept for diagnosis. A route or
  finding that appears only in `stages` is unverified; never report it as
  the review outcome.

### When the run stops

After the scope is accepted, the cycle can still stop without a verified
review. `problem` and `detail` say why, `failedStage` is `run`, and
`nextAction` follows `invocation.state`:

| `invocation.state` | What `nextAction` says |
| --- | --- |
| `not-invoked` | No critic was called. Resolve the problem and invoke the review again. The scope token still holds if nothing it covers changed; otherwise accept the new scope. |
| `invoked` | The reviewer adapter returned a result, but no verified review resulted. A critic process may not have started: check any reviewer execution status in `stages.run`. Do not call a critic again without new authority. |
| `indeterminate` | It is not known whether the critic ran. Do not call a critic again without new authority. |

`failedStage` is `handoff` instead when the cycle finished but its packet and
receipt did not verify (`review-unverified`).

A stop after the packet was written keeps it, for example
`evidence-time-source-mutation`. Its path is in `stages.run.packetPath`, and in
`nextAction` once the packet has been read back and validated. Its
`checkEvidence` holds the check results. It is a record for diagnosis: it is
not a review, nothing resumes it, and a new attempt runs the checks again.
`artifacts.packet` and `checks` stay empty, because they are filled only for a
verified review. A stop before that, such as `packet-over-budget` or
`evidence-not-utf8`, keeps no packet. If a check had run, what it returned is
kept in `artifacts.capture`, and `nextAction` names it; see
[what is captured](#what-is-captured). Read it there rather than run the
checks again only to see their output.

`packet-over-budget` comes before the checks when the diff, supporting files
and your input are too large on their own; `detail` then says no check was
run. Otherwise the finished packet, with its check evidence and other final
fields, is measured exactly after declared-check processing.

If cleanup also fails, `problem` and `failedStage` name the cleanup, and the
run's own stop stays in `stages.run`.

## Runtime and caller boundaries

- **Choose a reviewer.** `--reviewer` is required. TORTURE does not pick,
  substitute or fall back to another runtime. `--expect-version` is passed
  to the readiness check.
- **Retry.** The critic is called at most once per command. A later command
  is another review; whether another critic call is authorized is your
  decision, not TORTURE's.
- **Confine checks.** Declared checks run on your machine with your normal
  access, each in a fresh extraction of the candidate. The disposable
  candidate is not an operating-system sandbox, and a declared check can
  write elsewhere. Report source preservation as an observation, never as
  a guarantee.
- **Interpretation.** The critic assesses the meaning of the evidence.
  Verification checks artifact consistency, not authenticity or whether the
  critic's assessment was correct.
- **Grant authority.** A route is review information. It does not
  authorize repair, another review, commits, merges or deploys.

`--max-packet-bytes` and `--reviewer-timeout-ms` are passed to the cycle
unchanged. `--reviewer-model` and `--reviewer-effort` select the critic's
model and effort for this review. The scope shows them and its token binds
them. See [reviewer setup](reviewer-setup.md#model-and-effort).

## What is kept

Each invocation that passes input validation and readiness, including a
first call that stops for scope acceptance, creates one new directory under the artifact root (`$TORTURE_HOME/runs`,
else `~/.torture/runs`) or under `--out`. It must be outside the source
repository and the disposable subject, including through symlinks. The
directory is created owner-only (0700) and its files 0600 where the file
system supports it. It holds your input as received, the readiness and
preparation results, the scope, the bound intent, the run result, the
handoff, the cleanup result and the final result; the kernel writes the
packet, the receipt and [the capture](#what-is-captured) there too. These records hold your semantic input,
source, diffs and check output. TORTURE never prunes them; remove them
yourself when you no longer need them. A call refused before artifact-directory
creation writes no records: missing or invalid semantics, a missing reviewer or
base, conflicting modes, an unavailable source, failed readiness, or an
unsupported critic model or effort. Once input
validation and readiness pass and the directory is created, records are kept
even if base/candidate resolution, no-change selection or preparation then
fails. Those stops retain input, readiness, preparation and final results; they
do not imply a critic ran.

The complete preparation result is saved before scope, intent or run steps
can fail, so cleanup always has it. If a record cannot be written, the
printed result still carries the stage output, the failed write is
reported, and the result does not claim durability that was not
established.

### What is captured

Capture, admission and decision are separate. What a check or the critic
returned is captured first. The packet rules then decide what is admitted, and
the critic judges only that. Capturing changes no packet, limit or route, and
the critic is not told about it.

Each `torture run` or `torture review` that runs a check creates one `capture-<random>` directory. For
`torture review` it is in the lifecycle directory, at `artifacts.capture`. For
`torture run` it is beside the run directory, at `evidenceCapture.directory`.

| File | Written | Holds |
| --- | --- | --- |
| `capture.json` | before the first check | the candidate and the declared checks |
| `check-NNN/stdout`, `check-NNN/stderr` | as each check ends, before decoding | the raw bytes |
| `check-NNN.json` | with them | command, candidate, times, how it ended, and the size and SHA-256 of each stream |
| `admission.json` | after the packet decision | `packet-persisted` with its hash and path, or `refused` with the `problem` |
| `critic-started.json` | before the critic call | reviewer, version and packet hash |
| `critic/stdout`, `critic/stderr`, `critic/output` | when it returns, before parsing | the raw bytes; `output` is the answer file, which only Codex writes |
| `critic.json` | with them | execution status, and the size and SHA-256 of each stream |
| `unpersisted-receipt.json` | only if the receipt could not be written | the receipt value, not verified |

Checks are numbered from `000` in declared order. A declared check without a
record did not finish or did not run. `critic-started.json` without
`critic.json` means the call was entered and its return was not kept: treat it
as `indeterminate`.

`evidenceCapture.state` is `persisted` when everything obtained was stored, and
`incomplete` otherwise. `evidenceCapture.entries` gives each record's `state`:

- `persisted`: stored whole.
- `truncated`: a limit left bytes out. A check stream over 64 MiB keeps its
  first 16 MiB and last 48 MiB as `.head` and `.tail`, with the size and
  SHA-256 of the whole. The critic's stdout and stderr stop at 64 MiB together,
  and what came after was never read.
- `missing`: the output was never obtained.
- `failed`: some or all of it could not be stored in the capture directory.
  `temporaryPath`, when present, names a directory with a copy, in the system's
  temporary directory. That copy is not durable: collect it first.
  `partialFiles` names files that the failed write left behind; each may be
  incomplete. A failed critic entry with a `path` has its record and the other
  streams stored: only the answer file is not, because it was a link, was not a
  regular file, or could not be read or stored. A runtime that wrote no answer
  file is not a failure.

When a check's output cannot be stored, TORTURE removes its own partial copy,
cuts each raw file over 64 MiB in place to the same first 16 MiB and last 48
MiB, and writes the record once more. The check does not run again. If that
write works, the entry is `persisted` or `truncated` and `detail` gives the
first error. If not, the cut files stay at `temporaryPath`, and the entry says
what no record does:

- `check`: what `check-NNN.json` would have held about the run: the command,
  candidate, times, `outcome` and `exitStatus`. `torture review` saves it with
  the result; `torture run` only prints it.
- `temporaryStreams`: for each stream, the size and SHA-256 of the whole, the
  bytes left out, which range the file holds at which `fileOffset`, and a
  `state`. `whole` and `truncated` describe what is left. `missing` means the
  check had replaced its file. `unmeasured` means the file could not be read:
  nothing is claimed about it, and it may be over the limit. An `error` on
  another state means that cutting the file failed. It then keeps its full
  length, over the limit, because shortening it would drop the end of the
  output. `parts` lists the ranges that are still the original output, and
  leaves out what the failed cut overwrote.

After `check-processes-not-contained`, a process that is still running can write more.
Up to 128 MiB can stay per check, and more when a cut failed, so on a nearly
full disk a later check or the packet can still fail for lack of space.

An `incomplete` capture does not change a verified route. If the artifact
directory cannot hold a capture at all, the run stops before the first check
with `capture-storage-unavailable`.

Code that calls the kernel with its own artifact store and no `outDir` gets no
capture, and its result has no `evidenceCapture`. The commands never do this.

Not covered: output still in memory when TORTURE itself is killed, a critic's
output during the call, files a check wrote elsewhere, and output a runtime
never sent. TORTURE records no environment variables, but raw output can hold
whatever a check or the critic printed, including a secret.

### Collecting the records

The records are on this machine only. Before the machine or session goes away,
make a checksummed archive and move it somewhere you are allowed to keep it.
For `torture review` one directory holds everything:

```sh
umask 077
run=<artifacts.directory>
name=$(basename "$run")
(cd "$run" && find . -type f -exec sha256sum {} +) > "$name.SHA256SUMS"   # macOS: shasum -a 256
tar -czf "$name.tar.gz" -C "$(dirname "$run")" "$name"
sha256sum "$name.tar.gz" "$name.SHA256SUMS"
```

Run it outside the source repository. For `torture run`, archive both the run
directory and `evidenceCapture.directory`. Add any `temporaryPath`. An archive
on the same machine is still a local copy; it is durable only once it is
stored elsewhere. The archive holds source, diffs and raw output, so TORTURE
never uploads it, and an agent needs your permission to.

## Interruption and recovery

On SIGINT or SIGTERM the command stops at the next safe point and runs
guarded cleanup. At the `--interactive` scope prompt, Ctrl-C rejects the
scope. A declared check or critic call that is already running is not
interrupted by TORTURE: those stages are synchronous, so the stop happens
when they return, and cleanup never races them. An interrupted command
never starts a second cycle. It reports `operational-failure` (exit 24)
with `problem: "aborted"`. If the review was already verified, `route`
still shows it and the receipt is kept.

SIGKILL, a crash or a power loss can leave the disposable subject behind.
Its saved `preparation.json` supports the existing guarded recovery:

```sh
torture cleanup-subject --preparation <lifecycle-directory>/preparation.json
```

It removes the subject only when the ownership record matches, and refuses
otherwise. Never delete the subject by name or path.

## Low-level commands

`torture doctor`, `prepare-subject`, `run`, `verify`, `handoff` and
`cleanup-subject` remain available unchanged for harness authors who need
to own individual stages. `torture review` composes those same stages and
adds no new review engine, packet, receipt or protocol. See the
[CLI integration contract](calling-torture.md) and the
[integration protocol](integration-protocol.md). `torture doctor` is still
useful on its own to discover which reviewer runtimes are installed and
admitted.
