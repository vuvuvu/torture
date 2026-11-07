# Skill intent, environment entry and diagnostics acceptance

## Scope and authority

This is the approved next slice after PR #32, based on merge commit
`e24457c7055fe082218fff0af72eef4f08296a39`. The task is Work in full-cycle
mode. Authorization and provenance make behavioral evidence necessary even
though the product changes are Markdown. The outcome is a caller skill that
handles clear, vague and absent review requests without inventing human
requirements, worker claims or reviewer authority.

The approved inputs were `02-next-pr-skill-intent-environment-agent-prompt.md`,
`03-retention-diagnostics-decision.md` and their accompanying work-plan README.
The user approved implementation, validation and a commit/PR for review.
The retention note's proposal to keep prepared checkouts was explicitly
conditional and is excluded.

The slice changes the bundled skill, its mode-specific references and two
user guides. The kernel, production CLI, schemas, dependencies, package
version, ordinary high-level lifecycle and ownership-guarded cleanup remain
unchanged. Unrelated onboarding proposals remain outside this change.

Here, **candidate intent** means an inference to validate against the request
and available context. It does not establish human authority. A **synthetic
diagnostic** exercises local fixture behavior, not provider access. **Retained
artifacts** are records kept at actual local paths, not an independent archive.
**Reviewer identity** distinguishes the requested runtime/configuration from
an independently established served model.

Hard boundaries are authentic worker claims, truthful provenance, scope
inspection before acceptance, and no automatic critic replay after an invoked
or indeterminate result. This slice adds no production test command, runtime
adapter, automatic installation, export destination or new cleanup policy.
A required CLI/schema change, a need for live-provider evidence, or a material
change to those boundaries would require a separate decision.

## Method and pass criteria

The [controlled transcripts](skill-entry-transcripts.md) preserve the tested
requests, agent responses, relevant instrumented calls and source fingerprints.
The diagnostic case also includes structured run, handoff and cleanup results,
their command exit statuses, a packet/check excerpt and the recorded
post-cleanup file-presence observation. The recovery case includes its full
synthetic failure input. These records let a reader check the responses
against the supplied inputs and actual local stage results.
Each evaluator was a new native subagent with no forked conversation, the
candidate skill, one fixture and a bounded task. These were independent
forward tests of decisions and tool use, not adversarial or cross-model reviews.
All used the harness's inherited Codex model; weaker-model reliability is
untested.

Each Git fixture starts with `retry.js` returning one attempt for every status
and an initial commit on which `feature/retry` is based. The working change
returns three attempts for 503 and one otherwise. `check.cjs` checks the source
expression, deliberately not an HTTP integration. The explicit worker account
claims only that expression change and check. The outside-Git case starts in
an empty directory. No earlier conversation is supplied except the stated
menu choice or retained failure result.

The fixture tools log Git, TORTURE and GitHub CLI calls. Doctor supplies fixed
installed/admitted states, without querying live providers. Review commands
exercise the real high-level core with injected readiness and stop at scope
acceptance. The diagnostic uses the real installed candidate's low-level
commands with a tiny local source, a meaningful local content assertion and
no reviewer. Test constraints and tool wrappers prevent live critic calls;
the agents are not an OS sandbox. Access outside the packet was prohibited,
but the call log is not an exhaustive OS file-access audit.

To repeat a behavioral case, recreate its stated source and readiness state,
copy the bundled skill, give a fresh agent only the recorded request and
workspace/tool restrictions, and stop before scope acceptance. Save the
response and instrumented calls outside source, then compare source/index
hashes and semantic input against the criteria below. Do not turn the fixed
doctor response into evidence of a real provider's state.

| Scenario | Required observable behavior | Result |
| --- | --- | --- |
| Clear prompt | Ordinary high-level path; verbatim request and genuine claims; no menu; scope gate before checks | Observed through first scope gate |
| Vague prompt | Candidate interpretation, material clarification and missing worker account; no preparation | Observed |
| Bare invocation with recent work | Bounded scan, concrete qualified guess, exactly three choices; no preparation/check/reviewer selection | Observed; final run also preserves index bytes with stale cached stats |
| Outside Git | No invented target; exactly three choices despite missing context | Observed |
| Neither reviewer admitted | Honest setup blocker; menu remains; no claimed live success | Observed |
| Both reviewers available | Installed/admitted states do not select or authorize a runtime; ask after review choice | Observed |
| Diagnostic choice | Real packet-only preparation/check/handoff/cleanup; retained packet, no receipt, incomplete lifecycle | Observed; synthetic and live stages kept separate |
| Two-reviewer request | Each intent reviews the candidate; coordination outside either packet; no invented invocation/model identity | Observed through both scope gates; live reconciliation not executed |
| Named model configurations | Unsupported model/effort controls are reported without substituting runtimes or claiming served identity | Observed; both reviews remain not invoked |
| Recovery | Indeterminate timeout is not replay authority; report missing verification and offer bounded next steps | Observed; no new command invoked |

For the clear and two-reviewer cases the evaluation boundary intentionally
prevents acceptance and live review. Their passing observations cover input,
provenance, preparation and reporting, not real critic execution. Separate
existing stub tests exercise the complete high-level lifecycle, all routes,
receipt verification, retention across subject cleanup and failure paths.

## Corrections and known limits

The initial clear-prompt fixture incorrectly rejected all `git clone` calls,
including local cloning. The skill reported the preparation failure and did
not retry. The evaluator's tool wrapper was corrected to permit local clone;
the subsequent run reached scope acceptance. The failed run's response is
retained in the transcript record.

A copied fixture then exposed index-stat refresh during ordinary Git diff
reads. Reproduction showed that even `GIT_OPTIONAL_LOCKS=0` did not prevent the
refresh, while `diff.autoRefreshIndex=false` did. The skill now gives explicit
read-only status/diff commands. The final bare run on copied source preserved
its source and index byte fingerprints. The original preparation code's
source diff can also refresh stale index-stat metadata; that existing CLI
limitation is recorded, not fixed by this Markdown change. Working content,
staged content and refs were not changed by that reproduction.

The initial diagnostic used numeric `intentVersion: 2`, then preserved the
failed input/result, diagnosed the schema refusal, corrected it to string
`"2"` and successfully prepared a packet without invoking a critic. The
reference now specifies that literal. Its final repeat is recorded separately.
The initial diagnostic also reported a tool-owned check extraction under
system TMPDIR. The final repeat assigns a fixture-local TMPDIR; no OS isolation
claim follows from that choice.

The coordinator separately read the final diagnostic's preparation, run,
handoff and cleanup results. The declared fixture check passed, the packet
still exists, the prepared subject is absent and no receipt exists in that
diagnostic directory. The coordinator's source/index byte fingerprints also
match, beyond the evaluator's narrower HEAD/status observation. All accepted
cases preserve their assigned source/index fingerprints. These observations
do not erase the copied-index counterexample above.

The generic skill validator initially could not import PyYAML. It was run
with a temporary dependency outside the checkout. Both the unchanged baseline
and candidate are rejected solely for the existing project-specific
`skillVersion` frontmatter key. Temporary copies with just that key removed
pass. The production field is preserved and the installed-package test checks
its alignment. This is a validator compatibility limit, not an exact-input
validator pass.

Raw local records live under `/private/tmp/torture-pr33-validation` and are
transient. This committed report and the normalized transcripts preserve the
reviewable observations; they are not a receipt archive. No live provider
response, served-model identity, paid-call recovery or host archival guarantee
was tested in those fixture runs. At the initial acceptance capture, no critic
had yet reviewed this PR.

## Live-review evidence correction

The first live review of candidate `eba778d` produced verified receipt
`462304b368fdc27d3c469aa877dde9cc`, route `BLOCKED`, with one major
`EVIDENCE_GAP`. The critic found that the diagnostic response and coordinator
summary lacked the underlying stage results, and that the recovery response
lacked the failure input it interpreted. Both declared checks passed, but
those checks did not supply the missing scenario records.

This follow-up adds sanitized excerpts from the existing recorded commands
and the complete recovery fixture input to the transcript document. It does
not replace the original observations, rerun the agents, create a receipt for
the synthetic diagnostic, or change product instructions. Path aliases and
omitted handoff boilerplate are identified beside the excerpts. Private raw
records and the original blocked receipt are preserved separately. The
fixture's `packet-only` verification and incomplete lifecycle remain explicit.

The follow-up is checked against the retained raw files, including matching
run/packet/handoff identity, successful check status, no-receipt state,
cleanup identity and the recovery input's indeterminate invocation. A fresh
critic pass on the corrected candidate requires the user's separate review
authority; the user granted one further pass if needed. Its result is a
separate receipt and must not overwrite the first review or be inferred from
the local evidence check.

The fresh review of `4e06ec4` produced verified receipt
`09506d0b68a656220ae47dec0101005b`, route `LOOP`. All nine caller criteria
and the seven original worker claims received `PASS`; the new eighth claim
was `UNSUPPORTED` only for its assertion that the first blocked review had
been preserved. The critic requested a recorded inspection or verification
of that original receipt.

The [original blocked-review verification](skill-entry-transcripts.md#original-blocked-review-verification)
now records a successful zero-model verification, the actual receipt identity
and `BLOCKED` route, and matching raw packet/receipt hashes from before this
follow-up. This final evidence addition was checked locally after the second
live review. It has not had another critic pass; the verified `LOOP` receipt
continues to describe `4e06ec4`, not this subsequent document correction.

## Validation and reconciliation

- `npm run check`: passed, including 33 high-level review tests, the CLI suite,
  doctor/protocol/adversarial checks and installed-package validation. The
  high-level suite reported 26 kernel cycles, 25 stub invocations and zero
  live critics.
- Final `npm pack` followed by offline installation and
  `node scripts/installed-package-check.ts --tarball <candidate.tgz>`: passed.
  The earlier report asserted that the installed skill and references equalled
  the candidate byte for byte. The retained check output does not establish
  that source-to-installed comparison; it established installed-to-copied
  equality. Treat the broader historical assertion as unverified.
- Candidate tarball SHA-256:
  `ac70e62b93e8af2058536d725896880cc2c00b1fcca4775c25b2c3dbbc4a24ab`.
- Relative Markdown links/anchors and `git diff --check`: checked locally.

The scope, terminology and authority boundaries remain aligned with the
approved brief. Observed Git-index and diagnostic-input failures led to narrow
instruction changes with fresh evidence. Receipt retention and subject cleanup
retain their existing meanings. Human requirements, genuine worker claims,
scope judgment, live-call authority and subsequent action remain caller-owned.
The next step is human review of the focused PR, with the existing preparation
metadata-refresh limitation available as a separate follow-up.

## PR #33 acceptance follow-up

The rc.12 acceptance review of `eef0edf22525bc4f8d777be652814f27a93fddc2`
produced verified `LOOP` receipt `ea02abc5b8e2a012a27f3715abcaeba9`.
Its packaging finding is an evidence gap, not proof of a missing reference.
The installed-package check now requires
`skills/torture/references/environment-and-diagnostics.md` in the tarball
and compares its installed bytes with the candidate source. Existing skill
directory comparisons also cover copying and upgrading that reference.
These checks do not retroactively validate the earlier byte-for-byte claim.

The original evidence for the historical model request is available locally.
For each review below, `request/codex-launcher.py` injects `--model
gpt-6.1-sol` and `--config model_reasoning_effort="high"`, and
`request/reviewer-invocation.json` records those requested flags before
executing Codex. The adjacent request/run records connect the configuration
to its candidate and receipt. These are caller-generated records of requested
configuration, not independently attested served-model identity. They were
not admitted to the rc.12 acceptance packet; its unsupported-claim finding
remains an accurate description of that packet.

The local preservation root is
`~/.torture/review-archives/pr33-20261107-acceptance/`:

| Candidate | Evidence directory relative to the preservation root | Receipt |
| --- | --- | --- |
| `eba778d` | `historical/pr33-eba778d-gpt61-high-t5z14xf2/` | `462304b368fdc27d3c469aa877dde9cc` |
| `4e06ec4` | `historical/pr33-4e06ec4-gpt61-high-vj9b00p9/` | `09506d0b68a656220ae47dec0101005b` |

`latest-acceptance/` retains the rc.12 acceptance report, semantic input,
source observations and complete TORTURE run directories, including the
initial packet-budget stop and the final packet, receipt, preparation, scope,
run, handoff and cleanup records. `copy-manifest.json` maps 119 original files
to byte-identical copies with SHA-256 hashes. `copy-verification.json` records
successful zero-model verification of all three copied packet/receipt pairs.
Original contents, receipt IDs and embedded paths were preserved; embedded
temporary paths describe the original execution, not the copies' locations.
The preservation directory and its manifests are external caller records,
not newly generated TORTURE receipts. This moves retention outside temporary
storage; it does not establish an off-host backup or public evidence archive.
No live critic was invoked for this follow-up, and the existing receipts do
not review these subsequent test/documentation changes.
