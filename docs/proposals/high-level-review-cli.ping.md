---
decision_id: 20261104-high-level-review-cli
kind: ping
version: 1
status: frozen_for_review
created_at: 2026-11-04
active_model_reported: gpt-6.1-sol
preferred_pong_family: Claude Opus
review_depth: standard
---
# PING: one review command over the existing lifecycle

## Decision and user intent

Add a small TypeScript coordination layer and CLI entry point. TORTURE owns
review mechanics; the caller continues to own meaning and authority. A fresh
agent should supply genuine review inputs and consume an accurate result
without sequencing or managing the low-level lifecycle. Implementation is
authorized after design review under the user's feature task; remote push,
merge, tags and publication are not authorized.

## Observed baseline

Merged RC12 is commit `6ee103ae589eb08e3981d4ee90fbbaf55b718fe4`, inspected
4 November 2026. `src/doctor.ts`, `prepare-subject.ts`, `run.ts`, `handoff.ts`,
`verify.ts` and `cleanup-subject.ts` already export the necessary mechanics.
The bundled skill currently makes the caller persist preparation, construct
intent, invoke one cycle, save its output, assemble a handoff and clean up.
Only packet and receipt persistence are currently owned by the kernel.

`ReviewIntent` v2 already separates mission/criteria from worker claims.
`validateIntent` validates shape, not authorship or meaningfulness. Handoff
verifies durable artifacts and continuity but can relay an unverified route;
its route alone is not sufficient to headline a verified result. Cleanup
requires the complete preparation result and ownership checks, including
on early failures. Ignored files are not enumerated by preparation.

## Proposed interface

```sh
torture review --current --reviewer claude
torture review --base main --reviewer claude --input review-input.json --accept-scope --json
torture review --current --base main --reviewer claude --input - --accept-scope --json
```

`--current` defaults its comparison base to HEAD and preserves current
tracked/nonignored untracked preparation behavior. Without `--current`,
`--base` selects committed review, with candidate HEAD unless explicitly
provided by `--candidate`. No guessed base, merge-base substitution, or
clean-current fallback. Source is the invocation repository root, optionally
selected with `--source`. Existing budget and reviewer-timeout flags forward
to the existing cycle. Low-level commands remain unchanged.

Input is the semantic portion of existing v2 intent: mission, criteria,
intentSource, optional verbatim callerRequest, genuine workerClaims, checks,
and optional supportingFiles, knownRisks and omittedEvidence. TORTURE binds
intentVersion, prepared repo and exact base/candidate. Caller-supplied binding
fields must not override those identities. No new protocol/provenance schema.
Semantic JSON via file or explicit stdin is allowed; it is not an intermediate
lifecycle artifact. Never read stdin implicitly.

When terminal input is available, the command can ask for missing semantic
fields and the prepared-scope decision. `--json` disables prompts, and a
nonterminal caller without required meaning receives an actionable
`needs-input` response immediately. No generated criteria, claims or checks.
Syntax checks do not establish that caller inputs are true or meaningful.

## Scope authority

After preparation, show exact source/base/candidate/tree, temporary-commit
status, included untracked paths, reported omissions and the ignored-file
limitation. Terminal callers explicitly accept or reject that scope. Narrowing
means the caller supplies revised semantics rather than the CLI rewriting them.

For a single noninteractive invocation, `--accept-scope` explicitly delegates
acceptance of the prepared scope for the selected source/base/mode, including
nonignored untracked files and the fact that ignored files are not enumerated.
Its help must require the caller to assess material out-of-candidate evidence.
It does not accept any reported preparation omission. Each omission requires
an exact `--accept-omission <reported text>` acknowledgement, or an explicit
terminal decision after disclosure. All reported omissions are preserved
verbatim in intent regardless of acceptance. Unexpected omissions stop before
checks or critic, preserve results and clean up. No general `--yes` bypass.
Caller-declared omissions remain disclosed, without being invented by the CLI.

## Coordination and ownership

Add `src/review.ts` to compose existing stage functions and private lifecycle
file writes. Add `src/review-cli.ts` for argument/input/prompt adapters and
readable output. `src/cli.ts` adds one dispatch branch. No framework, database,
daemon, plugin, runtime rewrite, adapter/protocol change or dependency.

Ordering: acquire/validate semantic fields; require explicit reviewer; doctor;
resolve a private durable lifecycle directory outside source; prepare subject;
persist complete preparation immediately; obtain scope acceptance; bind and
validate existing intent; run one cycle; save complete run output; assemble
and save handoff while subject exists; cleanup through existing ownership
checks in a finally path; save terminal command result. Never retry the critic.

Use existing default artifact-root resolution and path-resolution helpers.
The lifecycle directory and kernel artifacts must be outside source and the
entire temporary subject root, including symlink-aware comparisons. Records
include supplied semantics, preparation, intent, run result, handoff, cleanup
and terminal output. These are ordinary command files, not new receipt formats.
If persistence fails, retain in-memory state in the structured failure output,
attempt ownership-guarded cleanup, report the failed write and never claim
durability or verified completion that was not established. SIGKILL cannot
guarantee cleanup; any such limitation must be documented rather than hidden.

## Result and failure contract

Separate command status, existing lifecycle/verification state, route,
invocation state, cleanup, blocker/needs-input and durable artifact locations.
Promote review route/findings only from artifacts verified by existing APIs;
preserve unverified/unpersisted values as explicitly unverified stage output.
Read check outcomes from the verified packet, not from invented summaries.
Do not infer a critic ran from a route: use reviewerInvocation.

A verified LOOP/BLOCKED/ESCALATE can complete normally. Preserve existing
route exits 0/20/21/22; needs-input or operational failure uses 21, usage 64,
unexpected internal failure 1. Cleanup refusal remains separate from a verified
review outcome and prevents an unqualified operational-success report. No
verified state is reconstructed by a second implementation of kernel rules.

## Alternatives and tradeoffs

Keep the existing skill: lowest code cost, fails the requested usability goal.
Shell out to low-level commands: reuses CLI syntax but adds parsing/process
boundaries and leaves more error sequencing to manage. Prefer direct exported
APIs with a small terminal adapter. A resumable workflow engine would avoid
some repeated preparation but adds persistent coordination state and recovery
contracts that are unnecessary here; do not build it.

This adds lifecycle-sidecar persistence and summary maintenance. It cannot
judge input meaning or make arbitrary checks safe; checks retain ordinary
process authority and no OS confinement is claimed. Missing-input reruns may
prepare a new candidate, but never automatically reinvoke an invoked critic.

## Evidence, assumptions and falsifiers

- Observed: existing APIs and independent Codex mapping support direct reuse.
- Inferred: explicit scope delegation plus per-omission acknowledgment is a
  small enough gate without transferring semantic authority.
- Unknown: exact prior PR #31 command/manual-operation counts until retained
  transcript measurement. Do not invent a quantitative baseline.
- Falsifier: any success path requires callers to save lifecycle JSON or issue
  low-level commands; any omitted scope is silently accepted; any failure
  permits a second critic call; verified summaries differ from durable artifacts.
- Acceptance: automate current/committed/clean/dirty sources, missing semantics,
  reviewer errors, scope/omission refusal, failed checks, all routes,
  post-preparation failures, verification/storage/cleanup failures and durable
  evidence. Run existing full/protocol/concurrency and installed-package gates.
- Real-agent test: public docs plus disposable fixture and genuine worker
  statement, no lifecycle script. Observe exact commands, manual artifact
  operations, questions, interventions, failures, verified receipt and cleanup.

## Questions for PONG

1. Is delegated scope authority sufficiently bounded, especially for ignored
   files, material omissions and unrelated untracked work?
2. Does sidecar persistence/finally cleanup introduce an avoidable failure mode
   or duplicate a responsibility already handled by existing APIs?
3. Can accurate output be derived without weakening verification or conflating
   a completed non-approved route with an execution failure?
4. Is there a smaller interface that still removes the caller's mechanical work?
