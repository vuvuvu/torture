# Decision: compose one high-level review command

Date: 4 November 2026. Baseline: merged RC12 `6ee103a`.
Status: proceed to implementation under the user's feature-task authority.

## What is added, reused and retained

Add `torture review`, a small coordination module, a terminal/input adapter,
and tests. Reuse doctor, subject preparation, existing v2 intent validation,
one `runCycle`, receipt verification/handoff and ownership-guarded cleanup.
Low-level commands, kernel semantics, adapters, packet/receipt formats and
reviewer protocol stay unchanged. The caller still supplies the obligation,
genuine worker claims, meaningful checks, evidence and reviewer/scope authority.

The command owns intermediate paths and records. Callers no longer sequence
five low-level command kinds or maintain preparation/intent/run/handoff files.
The tradeoff is a small amount of lifecycle persistence and presentation code.
A general workflow engine, resumable database, new LLM layer and new protocol
are rejected as unnecessary for one bounded cycle.

## Review and reconciliation

The proposal (PING, SHA-256
`39e5d0ecab1690c06a934fb5f4e45421a3d884b6c96963fcf8affdf408a3254d`)
and the independent challenge to it (PONG) are no longer kept beside this
decision. They remain in Git history at `ccadf14`, in `docs/proposals/`.
Requested/host-reported models were GPT-6.1-Sol High and Claude Opus 5.5 High.
Provider-served identities are not independently attested; record this as
`PONG_RETURNED_UNATTESTED_MODEL_IDENTITY`, not attested model independence.
The PONG is advisory; implementation authority comes from the user's task.

| Finding | Decision and evidence |
| --- | --- |
| P-01 unbounded preaccepted scope | Accept. Replace bare acceptance with a token for the scope actually prepared and shown. Explicit interactive acceptance remains one invocation. |
| P-02 omission string acknowledgments | Accept. Bind reported omissions into that token rather than add fragile per-string command options. |
| P-03 shared exit 21 | Accept for the new command. Keep verified route exits 0/20/21/22, use 23 for needs-input and 24 for operational failure. JSON status remains authoritative. Existing low-level exits do not change. |
| P-04 interrupts and partial preparation | Partial. Add signal-aware prompt cancellation and guarded cleanup tests. Existing prepareSubject catch already disposes partial preparation; verify it without changing kernel semantics. Hard termination remains a documented limitation. |
| P-05 prompting in agent PTYs | Accept. Prompt only with explicit `--interactive`, usable stdin and stdout TTYs, and no `--json`. Default never prompts. |
| P-06 input exposure | Accept. New directories 0700, files 0600 where supported, retained until user removal, and no automatic pruning. |
| P-07 summary drift | Accept. Test summary equality against verified packet/handoff for every route, plus tampered-artifact refusal. |

## Public command and scope gate

```sh
# Human: supplies missing semantics and accepts the displayed scope.
torture review --current --reviewer claude --interactive

# Agent: semantic input is caller-owned; all lifecycle files are tool-owned.
torture review --base main --reviewer claude --input review-input.json --json
# Inspect the returned scope, then authorize that exact scope:
torture review --base main --reviewer claude --input review-input.json --accept-scope <token> --json
```

`--current` defaults base to HEAD and includes current tracked/nonignored
untracked state. `--current --base main` intentionally includes committed
branch changes plus working changes against main. Without current, base is
required and candidate defaults to HEAD. An unchanged current tree stops with
needs-input, even if an older base differs. No implicit mode/base fallback.
`--source` defaults to the repository containing the working directory.

The scope token is a change-detection value in command output, not a new
receipt/provenance schema, authenticated identity or grant of general authority.
Use existing canonical/hash helpers over canonical source, base,
originalCandidate, candidateTree, current/committed mode, sorted changed paths,
included-untracked paths and reported omissions. Do not bind temporary paths,
preparation UUIDs or current-mode temporary commit timestamps. Repreparing
unchanged current content must produce the same token; changed content/base,
source, selected committed candidate, untracked membership or omissions must
invalidate it. Exact candidate commit still appears in each result/receipt.

No token, a mismatched token or rejected scope means no checks/critic, a
structured needs-input/scope stop, saved evidence and guarded cleanup. A token
accepts the disclosed omissions together with the actual scope. The caller must
first decide their materiality and whether the original obligation can honestly
be reviewed. Ignored files are not enumerated or included; always disclose this
limit. Narrowing requires caller-revised semantics with truthful disclosure,
never automatic rewriting of requirements/claims. No `--yes` or bare acceptance.

## Semantics, lifecycle and presentation

Input is the semantic subset of ReviewIntent v2: mission, acceptanceCriteria,
intentSource, optional verbatim callerRequest, genuine workerClaims, nonempty
checks, and optional supportingFiles/knownRisks/omittedEvidence. File or explicit
stdin `--input -` is supported. Never read stdin implicitly, infer claims,
create placeholder checks or promote syntax admission into semantic proof.
Binding fields from input cannot override the prepared identities.

Prevalidate semantics with the existing validator before preparation. Require
reviewer and mode/base decisions. Doctor retains its runtime/authentication/
feature limits and does not choose a replacement reviewer. Forward existing
packet-budget and reviewer-timeout options; add no retry policy.

Resolve a unique private lifecycle directory using existing artifact-root and
real-path helpers. Reject artifacts inside source or the entire temporary
subject root, including symlinked placement, before creating them. Persist
complete preparation immediately; bind/validate intent after scope acceptance;
run once; save complete run output; assemble handoff while the subject exists;
save handoff; clean up with the complete preparation in a finally path; save
cleanup and final result. Packet/receipt persistence remains with the kernel.
All records remain accessible after subject cleanup. Write failures preserve
recoverable in-memory stage output in JSON and prevent false durability claims.

Headline route/findings require verified durable artifacts and matching handoff
continuity. Check outcomes come from the verified packet. Existing verifier
calls may be reused for the exact packet/receipt objects used by a summary;
never reimplement verification or route derivation. A completed verified
BLOCKED after reviewer failure is still a review; report invocation state and
never retry. Cleanup refusal is separate and makes command operation incomplete
even when its verified review route is preserved. Retain raw stage results for
unverified/unpersisted outcomes without promoting them to verified headlines.

SIGINT/SIGTERM cancellation should unblock an interactive scope prompt and
reach guarded cleanup; never race cleanup against an active kernel stage or
create an automatic second invocation. The synchronous kernel/subprocess work
cannot promise immediate signal handling. SIGKILL/process crashes may leave an
owned subject; retained preparation supports existing manual guarded recovery.
Do not add unsafe deletion or change subprocess/kernel semantics to hide this.

## Implementation ownership and shared contract

Coordinator owns this decision, shared type definitions, integration, package
script wiring, evidence, critic/acceptance runs, vault logging and final review.
Codex owns `src/review.ts` and `tests/review.ts`. Claude owns
`src/review-cli.ts`, its minimal `src/cli.ts` dispatch, `tests/review-cli.ts`,
public README/getting-started/high-level guide and bundled skill guidance.
Workers preserve each other's changes and do not recursively delegate.

`src/review-types.ts` defines ReviewRequest, ReviewScope, ReviewDependencies,
ReviewOutcome. The core exports `review(request, dependencies)` asynchronously
and `reviewInputViolations(input)` using existing intent validation. The CLI
exports `runReviewCommand(argv, dependencies?)`, returns the exit code and owns
printing. Prompt interactions use the core's async `acceptScope(scope)` callback.
Core tests inject named existing stages or a file-writer fault seam, not a new
runtime framework. Both workers test only their owned slice initially.

Core result fields: command=`review`; status=`needs-input`, `review-completed`,
`operational-failure` or `internal-error`; exitCode; route/routeReason/findings;
lifecycle, verification, invocation; checks; scope; cleanup; needsInput entries
with field/detail; problem/detail where applicable; artifact locations;
authority; nextAction; raw stage results as available. `--json` prints one JSON
document without prompt/log noise. Human output prioritizes blockers/findings,
failed checks, verification, receipt and cleanup rather than intermediate logs.

## Completion evidence and limits

Test current/committed and clean/dirty sources, source preservation, token drift
including new untracked work/omissions, missing semantics, invalid reviewer,
all routes, failed checks, stage/storage/verification failures, signal/prompt
cancellation, guarded cleanup and retained records. Preserve existing full,
protocol, concurrency and installed-package checks. Conduct a genuine live
review and a naive fresh-agent journey from public docs, measuring actual
commands, semantic-input creation, lifecycle-file operations, questions,
interventions and failures. Do not invent missing historical counts.

No dependency, kernel, adapter, receipt/provenance schema, protocol, version
release, Bun, daemon or unrelated feature is authorized. Keep RC12 version
metadata unchanged during this feature development and identify test artifacts
by exact source/digest. Remote Linux/macOS CI and a real PR require the user's
explicit push permission after local work is reviewable. No merge/publication.
