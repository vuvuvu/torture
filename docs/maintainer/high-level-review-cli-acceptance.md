# High-level review CLI: implementation and acceptance

Date: 4 November 2026. Starting point: merged RC12 `6ee103ae589eb08e3981d4ee90fbbaf55b718fe4`.
Branch: `codex/high-level-review`. Status: local implementation and acceptance
validated; new PR and remote CI require explicit push permission. This is not
merge or publication approval.

## Result

`torture review` removes the caller's lifecycle choreography while retaining
caller-owned meaning and authority. The human path is one explicit interactive
invocation. The noninteractive path uses the same entry point twice: inspect
the prepared scope, then accept its token. The command owns readiness,
preparation, exact intent binding, paths, one kernel cycle, verified handoff,
guarded cleanup and retained records.

A fresh coding agent completed a genuine shipping-change review using only
public candidate guidance and a disposable repository. It invoked no low-level
lifecycle command, needed no human intervention, obtained a verified LOOP
receipt and reported the adverse finding accurately. LOOP is the observed
review outcome, not an execution failure or an approval.

The successful PR #31 comparison shows fewer mechanical operations, not fewer
total tool calls or a general speed/cost improvement. Semantic input and scope
judgment still require work.

## Implementation and boundaries

New modules are `src/review.ts`, `src/review-cli.ts` and shared command types.
The existing CLI gets one dynamically imported dispatch. Existing doctor,
subject preparation, intent validation, cycle, verifier, handoff and cleanup
functions remain the authorities. Tests exercise the coordination boundary;
the installed-package gate exercises the emitted command.

There is no kernel, adapter, critic-prompt, packet/receipt schema, verifier,
route-derivation, dependency, lockfile or publishing-workflow change. Low-level
commands remain available. Package and skill versions stay `0.2.0-rc.12` on
this unpublished feature branch. Artifacts are distinguished by hash.

The [design decision](../proposals/high-level-review-cli.decision.md) records
the bounded scope-token gate, opt-in interaction, failure exits, existing API
reuse and the reconciled design challenge. A scope token detects changed
selection/content/omissions; it is not authenticated identity or a general
grant of authority. No new receipt/provenance structure was added.

The caller must still supply the original obligation, truthful intent source,
genuine worker claims, meaningful checks and evidence, explicit reviewer,
scope/omission acceptance and outcome decisions. Shape validation cannot prove
meaningfulness or authorship. Declared checks retain ordinary machine access.

## Automated and installed-package evidence

Final corrected workspace on macOS 26.5.2 arm64:

| Check | Observed result |
| --- | --- |
| Full `npm run check`, Node 26.0.0 | PASS, exit 0 |
| Full `npm run check`, Node 24.19.0 | PASS, exit 0 |
| Existing protocol, evidence, doctor, preparation and adversarial suites | PASS in both full runs |
| New coordinator suite | 33 passing cases; real kernel with stub runtimes, no live critics |
| New CLI suite | 28 passing cases/groups, including real CLI and pseudo-terminal cases |
| Separate `npm run check:concurrency` | PASS, 20 rounds |
| Exact corrected tarball consumer gate | PASS, exit 0 |
| Scoped offline install, CLI/skill matching, emitted imports | PASS |
| Local documentation file targets | 40 checked, none missing |
| `git diff --check` and unchanged kernel/adapter/schema/prompt/lockfile paths | PASS |

Coverage includes current and committed candidates, clean/dirty sources,
missing semantic fields, reviewer failures, token/content/base/untracked/
omission drift, all verified routes, failed checks, unpersisted receipts,
tampered artifacts, post-preparation stage/writer failures, cleanup refusal,
source preservation, cancellation and retained records. Existing receipt
compatibility and low-level command tests still pass.

Separate real pseudo-terminal subprocess checks observed the actual scope
prompt and real coordinator: rejecting scope exited 23; SIGINT at the prompt
exited 24. Both removed the owned subject and invoked no critic. The corrected
human readiness output also displayed the actual unknown-reviewer problem
without presenting a review route.

Corrected retained package: 44 files, SHA-256
`7ede4278ed371821455b5275f968a0d320b920c07c84d2cc38b7e9637990fb12`.
It is kept under `torture-runs/high-level-review-20261104/package-final/`.
The earlier tested package has SHA-256
`85144319e369bc6a4ca5e501e9b73ad3a45515d75b4699ef4cc90ff347e0cef1`
and is retained separately under `package/`. Never substitute one hash for
the other. Exactly one packaged file differs: `dist/review-cli.js`, for
human-only readiness-problem rendering. The lifecycle core and every other
packaged byte are identical. Final package tests cover that correction; the
fresh-agent JSON journey below used the earlier package and was not rerun
after this human-only reporting change.

Logs, public tool traces, source fingerprints, comparison data and independent
verification outputs are kept in the ignored
`torture-runs/high-level-review-20261104/evidence/` archive. They are local
retained evidence, not published package contents or remote CI results.

## Live implementation review and corrections

One real Claude cycle reviewed temporary candidate
`dc1eee64949666b4432d24530b1d9635eb7ba6b6` through the installed high-level CLI.
Requested critic configuration was Claude Opus 5.5 High via documented inherited
environment controls; the receipt attests runtime/version/flags, not served
model or effective effort. The runtime was Claude Code 2.1.317.

Receipt `ea7ddde5b654c92980bc4953f283a838`, packet
`8010cec964b74dce0917d00d8acbd982e76be751be3f2c4f4d8faa93a0463389`,
returned LOOP with valid judgment. Both declared full-suite/concurrency checks
passed. Lifecycle and receipt verification passed; independent verify passed;
cleanup removed the subject. Records remain in the durable TORTURE run
directory `~/.torture/runs/review-ur9UZ1/`.

Findings and disposition:

1. Major evidence/scope gap: the checkpoint did not yet include the full
   acceptance/comparison/final-report and remote CI obligations. The coordinator
   also labelled a checkpoint restatement `verbatim-request`; the correct
   declared provenance for that reformulation is `worker-reformulation`, with
   the original request retained verbatim. This review is not whole-task
   approval. The original packet/verdict is preserved. The local reports and
   cross-version evidence now exist; remote CI remains pending push authority.
2. Minor regression: the new installed-skill assertion covered the review
   version literal but dropped the still-present doctor-discovery literal.
   Both actual command literals are now asserted and the gate passes.
3. Minor documentation defect: the guide wrongly said every invalid selection
   writes no records. It now distinguishes pre-directory refusal from invalid
   refs/no-change/preparation failures after retained records exist.

No automatic critic retry or replacement judgment was made. A further small
reporting correction exposes actual doctor problems in human output and has a
regression test. These fixes do not turn the earlier LOOP into approval.

## Fresh-agent journey

The caller was a new Claude Opus 5.5 High delegated conversation with no parent
history. It received the shipping task, public docs/skill, candidate executable,
fixture and reviewer environment configuration, with no implementation briefing
or scripted lifecycle sequence. It was told to preserve the source and use at
most one critic cycle. This establishes supplied-context separation, not proof
of training unfamiliarity, provider model identity or OS confinement.

The fixture's genuine author changed shipping threshold/validation behavior
and supplied a worker report. Requirements covered standard shipping 5 below
50 and free at/above 50, expedited shipping 15, finite nonnegative numeric
subtotals, TypeError for invalid values on both paths, and the named export.
The baseline was `3d7d3fee25b20158d2ad7916c93d67b919efab39`; current work
contained modified `quote.js` and untracked `worker-report.md`. Ignored cache
and public skill files were present.

Observed journey:

1. Read public guidance, requirements, changes, worker statement and ignored
   cache. Discover the high-level entry point.
2. Write one caller-owned semantic JSON document outside source. The agent
   split requirements/claims into independent items, selected `npm test`,
   and disclosed unavailable evidence for the worker's earlier test run.
3. Invoke `review --current ... --json`, receive exit 23 with actual scope
   and token, judge untracked/ignored files and omissions. No check/critic ran;
   the first temporary subject was removed automatically.
4. Invoke the same entry point with the accepted token. Exactly one critic
   cycle ran. Candidate `673a83ded85a58eedf185d053900eaae215b743d` ran
   `npm test`: exit 0, 2/2 tests, no timeout.
5. Read the structured result and optional per-obligation receipt details.
   No low-level lifecycle command or manual handoff/cleanup was used.

Receipt `0609600107752fe426b352b29cd7e337`, packet
`787ee23bbfa924e22eb4a34cb6aafa9275b76db2b1729004580012d4ad029b57`,
returned LOOP/valid-judgment. Six criteria passed; six worker claims passed,
and the claim about the worker's own earlier test run was unsupported because
its output was not in the packet. The review's own successful check was not
misrepresented as proof of that past worker run. The coordinator's fixture
setup did run the tests, but that outside observation does not retroactively
change the critic's evidence or verdict.

Independent verification reproduced the receipt, matched reported route,
findings and checks to its artifacts, counted one receipt and confirmed both
temporary subjects absent. Complete source fingerprints match exactly,
including ignored working files, HEAD, branch, refs, stash, status and raw
index bytes. The agent reported the result and limits without claiming source
writes were impossible. No human assistance or clarification was needed.

The trace contains one incidental zsh separator error during documentation
reading, corrected by the agent without help. Its final statement that nothing
failed is therefore too broad; there were no TORTURE operational failures.
It also listed the shared scratch parent to observe cleanup, exposing unrelated
directory names, but read/deleted none of their contents. Access was instructed,
not OS-confined. The agent described its intent-source classification as a
judgment call; authorship/provenance remains a caller-declared semantic limit.

## Missing worker claims

A separate fresh Codex Sol 6.1 High conversation received an equivalent fixture
without the worker report. It read public guidance, requested the missing
worker's own account and stopped. It did not infer claims or invoke readiness,
checks, TORTURE or a critic. One clarification was requested; no response was
needed because this was the expected negative case.

Working files including ignored files, HEAD/branch/refs/stash/status and staged
entries are unchanged. The raw index file hash changed during this agent/host
session, although entries still exactly match the unchanged HEAD. No TORTURE
command ran, so the change is not attributable to high-level preparation.
The actor behind index metadata refresh is not independently established.
Do not claim raw-index byte preservation for this separate session.

## Measured comparison with PR #31

The baseline is the successful corrected cycle 3, not the earlier failed
seven-command attempt. Its retained transcript has 12 unique tool-use IDs:
10 Bash, one Skill and one Write. The new public activity has 10 shell
executions, one Read and one semantic-input write. Both boundaries exclude
installation, harness setup and coordinator independent verification.

| Observed metric | PR #31 corrected journey | High-level journey |
| --- | ---: | ---: |
| TORTURE invocations | 5 | 2 |
| Direct low-level lifecycle invocations | 5 | 0 |
| Caller-managed preparation/run/handoff JSON files | 3 | 0 |
| Caller-authored semantic document | 1 full intent with copied identities | 1 semantic-only input |
| Actual caller-directory JSON files | 4 | 3 |
| Captured command-output files, including stderr | 4 | 2 |
| Shell tool calls | 10 | 10 |
| Total tool calls | 12 | 12 |
| Human interventions during successful journey | 0 | 0 |
| Clarification requests during successful journey | 0 | 0 |
| Critic invocations / automatic retries | 1 / 0 | 1 / 0 |

The new agent optionally captured two complete high-level stdout results to
files to inspect structured fields. These captures are counted in the three
actual JSON files, but are not required internal preparation/run/handoff
records. TORTURE itself persisted every such record and did all cleanup.
The old journey additionally captured a separate stderr file, so observed
caller file writes were five versus three when semantic input is included.
The missing-claims variant separately requested one genuine clarification.

Mechanical invocation count fell 60%, and manual record passing disappeared.
Total observed tool calls did not fall: reading documentation, choosing
semantics, inspecting scope and reporting still cost work. These are two
small journeys in different caller harnesses, not a general performance or
review-quality benchmark.

## Problems, limits and next gate

Recorded errors also include the first integrated stale-label assertion,
default npm-cache EPERM resolved by an isolated cache, sandbox-only artifact
write readiness failure resolved by a read-only outside-sandbox check, and a
CommonJS probe fixture corrected to ESM for real terminal tests. The original
logs/results are kept. No user cache ownership or global installation changed.

Registering a separate T3 fixture project was denied by host capability policy.
Fresh conversations used explicitly scoped fixture paths within the shared
registered project instead. During the implementation review only additional
`refs/t3/orchestration-v2/checkpoints` refs appeared from shared-host activity;
source HEAD/branch/index and tracked/nonignored files matched. The successful
shipping journey had complete byte-identical source preservation.

The new maintenance costs are command-sidecar persistence, scope-token
invalidation/repreparation, input/prompt handling and summary projection.
Tests cover writer/verification failures and equality to existing artifacts.
Synchronous stages can delay signals; SIGKILL/crashes can leave an owned
subject requiring existing guarded recovery. Sensitive records remain retained
until the user removes them. No automatic retry or pruning is introduced.

The workflow is meaningfully easier and suitable as a locally validated
feature candidate for TORTURE 0.2.0. It preserves tested existing protocol
behavior and removes mechanics, not semantic responsibility. Full completion
still requires an isolated PR and Linux/macOS Node 24/26 CI on its exact head.
The task explicitly prohibits pushing without permission, so the next action
is human review and authorization to push/create the draft PR. No merge,
release tag or npm publication is authorized or performed.
