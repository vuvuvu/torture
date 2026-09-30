# Integration lifecycle contract

This page is for harness authors and other programmatic callers who run TORTURE
as one step of a larger workflow. It fixes the order of that step, who decides
what, what a failure at each point means, and when another critic call needs
new authority. The [CLI integration contract](calling-torture.md) covers
`intent.json` and invocation details; [routes](routes.md) covers route
derivation.

Parts of this contract are not implemented yet. Each phase below says what is
true **today** and, where it differs, what the **target** is. Until a target is
implemented, today's behaviour is the behaviour. Nothing here changes a review
route, a receipt, or a packet.

## Two separate questions

A **route** answers: what was the outcome of the bounded review? There are four
routes, `APPROVED`, `LOOP`, `BLOCKED` and `ESCALATE`, and there will not be a
fifth. A route grants no authority to repair, merge, deploy, or call another
critic.

A **lifecycle phase** answers: how far did the operation get, and what failed
or remains? Usage errors, preparation failures, storage failures, verification
failures and cleanup are lifecycle facts. They are never expressed as new
routes, and none of them is `ESCALATE`, which stays reserved for a material
decision the critic assigns to a human or authorized owner.

## Who decides what

The caller chooses meaning. TORTURE owns mechanics.

Caller decisions, which TORTURE records but does not make:

- which source state is reviewed, and whether it is current work or a
  committed candidate;
- the base commit that represents the intended comparison;
- mission, acceptance criteria, intent source and worker claims;
- which checks materially test the requirement, and which supporting files
  help;
- whether a reported omission, or unrelated work swept into a current-state
  candidate, is acceptable for the requested scope;
- what happens after the route, including whether another critic call is
  authorized.

Mechanics TORTURE owns, which a caller should not have to invent: where
preparation lives, how its success or failure is reported, the order of the
steps, when output location and reviewer availability are checked, how
operational failures are reported, whether the critic was invoked, whether
verification is required before handoff, and how TORTURE-owned temporary
workspaces are removed.

## Phases

### 0. Select subject (caller)

The caller picks the source repository, the source state, and the base. No
TORTURE command runs. Missing information here is the caller's to resolve, not
a kernel failure.

### 1. Prepare (TORTURE)

Creates a disposable review repository outside the source and makes the
candidate exact and clean there. It never modifies the source, builds intent,
judges an omission, runs declared checks, or calls a reviewer.

- **Today:** the bundled script `skills/torture/scripts/prepare-review.mjs`
  (`--source`, `--base`, and `--current` or `--candidate`). On success it prints
  one JSON object with `prepared: true`, `repo`, `temp`, `base`, `candidate`,
  `candidateTree`, `originalCandidate`, `temporaryCommit`, `includedUntracked`
  and `omittedEvidence`, and writes the same object to `preparation.json` in the
  temporary root. When current work has no reviewable superproject change but
  a submodule omission exists, it prints `prepared: false` with
  `problem: "no-reviewable-superproject-change"` and exits 0. Other failures
  throw, print a Node stack trace, and exit 1; the partial temporary root is
  removed.
- **Target:** a public `torture prepare` command with the same modes and
  results, emitting a versioned prepare result for every expected failure,
  exit 0 when prepared, 64 for a usage error, and 1 for a structured failure
  (`ok: false`), including the no-reviewable-change case.

### 2. Scope gate (caller)

The caller reads `includedUntracked`, `omittedEvidence` and the candidate scope
and chooses one of: accept the scope; prepare again with a different base,
mode or source state; or narrow the claim so omitted material is not presented
as reviewed. This is never automated.

### 3. Construct intent (caller)

The caller writes `intent.json` **outside** the review repository, using the
full `base` and `candidate` from preparation, `repo` pointing at the prepared
review repository, and every `omittedEvidence` entry copied verbatim. At least
one meaningful check is required.

### 4. Preflight (TORTURE, inside `torture run`)

Establishes that the run can proceed before any repository-controlled check
runs or any reviewer is paid for. Preflight never runs checks or the critic.

- **Today, before checks:** intent validity, kernel version, base/candidate
  range, and that the review repository is Git-clean at the declared candidate.
- **Today, after checks:** packet budget from `TORTURE_MAX_PACKET_BYTES`,
  supporting-file resolution, artifact-directory containment, reviewer
  admission, reviewer timeout from `TORTURE_REVIEWER_TIMEOUT_MS`, and judgment
  schema and critic prompt availability.
- **Target:** all of the above before checks. For `--prepare-only`, reviewer
  admission is skipped; every other item still applies. A preflight failure
  produces a structured result with no packet and no receipt. When `--out` is
  omitted the artifact directory is `torture-runs` beside the intent file
  rather than under the current directory, and an intent file inside the
  review repository is refused.

### 5. Evidence and declared checks (TORTURE)

Reads Git evidence and runs each declared check in a fresh extraction of the
candidate. A check that exits non-zero, times out, or cannot find its program
is **evidence**, recorded in the packet's check evidence; the review continues
and the critic sees it. A failed check makes `APPROVED` inadmissible under the
maintained judgment rules; it does not stop the cycle.

An **infrastructure** failure is different: the candidate cannot be indexed or
extracted, the diff cannot be captured, or requested supporting content cannot
be read. Those prevent a trustworthy packet, so the run is `BLOCKED` and the
critic is not invoked. This is true today.

### 6. Build and persist packet (TORTURE)

Assembles the packet, enforces the byte budget, self-validates, creates
`packet.json` exclusively, and re-reads and re-validates the persisted bytes
through the artifact store before any reviewer spend. With `--prepare-only`
the run stops here: `route` is `null` because no review occurred.

- **Today:** a packet collision or verification failure is a structured
  `BLOCKED` result. An operating-system failure while creating the directory
  or writing the file (for example permission denied) escapes as an uncaught
  exception.
- **Target:** those failures are structured results too.

### 7. Reviewer invocation (TORTURE)

Builds the invocation once, records the effective prompt and schema identity
and runtime evidence, and runs exactly one fresh critic in a scratch
directory. TORTURE never retries it.

- **Today:** whether the critic was called must be inferred from the receipt.
- **Target:** the run result carries `reviewerInvocation.state`,
  `"not-invoked"` or `"invoked"`, set by TORTURE to `"invoked"` exactly when the
  runtime was called. A failure while building the invocation is
  `"not-invoked"` even though its receipt carries runtime provenance. There is
  no "started" state: the command is synchronous, so a returned result is never
  mid-call, and a process killed mid-call returns nothing.

### 8. Post-review workspace observation (TORTURE)

Observes the review repository again and compares cleanliness and `HEAD` with
the entry observation. A change, or an observation that cannot complete,
prevents approval. This is evidence about two points in time, not continuous
monitoring.

### 9-10. Judgment validation and route (deterministic kernel)

Validates the judgment's shape, packet-hash binding, obligation coverage and
contradiction rules, then derives the route. The critic does not validate
itself. An invalid judgment is `BLOCKED`.

### 11. Receipt persistence (TORTURE)

Writes the receipt exclusively. The review route and the persistence state are
separate facts. If persistence fails, the exact receipt value is returned with
`receiptPersistence.state: "unpersisted"`, its route is unchanged (it may still
read `APPROVED`), the command exits 21, and the result is not actionable until
that same receipt is durably stored and verifies. This is true today.

### 12. Verify (caller runs `torture verify`)

Re-derives the persisted receipt from its artifacts with zero model calls. A
normal integration verifies every persisted receipt before handoff. A failed
verification means the artifacts are not a valid TORTURE handoff; it is not a
new route and does not justify another critic call.

- **Today:** `verify` prints `command`, `verified`, `receiptPath`,
  `packetPath` and `violations`, and exits 0 or 21.
- **Target:** the same fields in a versioned envelope.

### 13. Handoff (caller)

A handoff states: the source state requested, base, candidate, candidate tree,
whether the candidate commit was temporary, route and route reason, findings or
blocker, declared check outcomes, omissions and known risks, the reviewer
runtime and whether it was invoked, packet path and hash, receipt path,
receipt persistence state, verification state, and the temporary workspace
path. It never says to merge, deploy, repair, or call the critic again unless
something outside TORTURE authorizes that.

### 14. Cleanup (TORTURE mechanism, caller decides when)

Removes the TORTURE-owned temporary root after verification and handoff, never
before, because the review repository may still be needed for diagnosis.
Packets and receipts live outside it and survive.

- **Today:** nothing removes the prepared temporary root.
- **Target:** a `torture cleanup` command that removes only a directory
  carrying the ownership marker written by preparation, whose token matches
  the prepare result. It refuses the source repository, any directory
  containing it, and any unmarked path. It never relies on a name prefix,
  because the kernel's own scratch directories share the `torture-review-`
  prefix.

## Retry boundary

This rule decides whether a failed run may simply be retried.

**Before the critic is invoked,** no semantic review has happened. The caller
may correct the environment or configuration and run again as the same
authorized review, provided the subject, scope, claims and reviewer authority
are materially unchanged. Examples: preparation failure, invalid intent, dirty
review repository, bad artifact location, no admitted reviewer, invalid
timeout or budget, packet over budget, evidence extraction failure, packet
write failure.

**After the critic is invoked,** another critic call is another review and
needs authority from outside TORTURE. Nothing retries automatically. Examples:
reviewer timeout, reviewer process failure, malformed or invalid judgment,
output extraction failure, workspace observation failure after the call,
receipt persistence failure. Preserve any receipt returned.

## Exit codes

| Command | Code | Meaning |
| --- | --- | --- |
| `run` | 0 | `APPROVED`, or `--prepare-only` finished with a persisted packet |
| `run` | 20 | `LOOP` |
| `run` | 21 | `BLOCKED`, or any receipt that did not persist |
| `run` | 22 | `ESCALATE` |
| `run`, `verify` | 64 | malformed command line; no review request was formed |
| `verify` | 0 / 21 | receipt re-derives / does not |
| `prepare` (target) | 0 / 1 / 64 | prepared / structured failure / usage error |
| `cleanup` (target) | to be fixed with the command | |

## Structured errors (target)

Every expected operational failure is reported in stdout JSON, so a machine
caller never needs to parse stderr or a stack trace. The error object keeps
today's terse codes and adds explanation:

```json
{
  "code": "artifact-dir-inside-review-workspace",
  "phase": "preflight",
  "message": "The artifact directory resolves inside the prepared review repository.",
  "detail": "run directory /work/review/repo/torture-runs/... lies inside /work/review/repo",
  "remediation": "Choose an output directory outside the review repository. No critic was invoked; the same authorized review may be retried."
}
```

- `code`: stable identifier; today's `problem` and `routeReason` values are
  reused, not renamed.
- `phase`: one of `cli`, `prepare`, `preflight`, `evidence`, `packet`,
  `reviewer`, `workspace-observation`, `judgment`, `persistence`, `verify`,
  `cleanup`.
- `message`: what failed, in one sentence.
- `detail`: optional, bounded concrete facts (paths, stderr, violations).
- `remediation`: the safe next step when one is known, including whether the
  critic ran.

Catastrophic host or process termination can still prevent structured output.

## Result envelopes (target)

Each command's JSON gains `packageType` and a `version` that is independent of
the packet, receipt, judgment and intent versions. Adding these envelopes does
not bump those artifact versions, and an incompatible change to an envelope
bumps only that envelope's version. Existing run fields stay; v1 adds to them.

| Command | `packageType` | Added fields |
| --- | --- | --- |
| `prepare` | `torture-prepare-result` | `ok`, `phase`, `warnings`, `error`, cleanup token |
| `run` | `torture-run-result` | `command`, `phase`, `reviewerInvocation`, `error` |
| `verify` | `torture-verify-result` | `error` |
| `cleanup` | `torture-cleanup-result` | `command`, `cleaned`, `workspace`, `error` |

Each envelope's JSON Schema ships in the npm package with the command that
emits it, and the maintained checks validate real command output against it.
