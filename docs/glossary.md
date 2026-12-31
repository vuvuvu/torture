# Glossary

This page describes TORTURE 0.4.0-rc.2.

What TORTURE's words mean, for people and for agents. It explains the contracts and adds none. If it disagrees with the source, a schema or a document listed under [where the rules are written](#where-the-rules-are-written), those win and this page needs fixing.

`Code-formatted names` are real commands, JSON fields or values. Other terms describe ideas and may have no field or stage of their own.

To understand a result, read [reading a result](#reading-a-result) first.

## Reading a result

Four different things get mixed up. Read them in this order.

| Read | Set by | Question it answers |
| --- | --- | --- |
| `status` | The command | Did `torture review` finish? |
| `route` with `routeReason` | The kernel | If a review was verified, how did it come out, and why? |
| Findings and unsupported items | The critic | What exactly did the critic report? |
| `problem` with `detail` | The command | If something stopped or failed, what was it? |

### The four routes

The codes read like orders to an agent. They are not. The names are older than their present meaning and are kept so that receipts, exit codes and tools keep working. Each one describes how a review came out and starts nothing. What happens next belongs to whoever asked for the review.

| Code | Meaning | What it does not say |
| --- | --- | --- |
| `APPROVED` | No material issue found in this review. The approval conditions were met for this candidate, these obligations and this packet. | That the work is correct, or that anyone may merge it. |
| `LOOP` | Repairable findings. Every remaining material issue has a concrete repair: a change to the candidate, a corrected claim, or evidence to add. | That the code is wrong, since the repair can be missing evidence. Nothing is repaired or retried automatically. |
| `BLOCKED` | No admissible review decision. `routeReason` says why. | That the work is wrong. The record can still hold a useful judgment and findings. |
| `ESCALATE` | Human decision required. Identify the decision and who owns it. | That anyone was contacted. It is not an order to contact someone. |

When `route` is `null` there is no route at all. The command stopped or failed, or this was not a review. `problem` names a stop's cause. Do not call that `BLOCKED`.

### Outcomes that look alike

| What happened | `status` | `route` (`routeReason`) | Read it as |
| --- | --- | --- | --- |
| The evidence contradicts a claim, and the critic names the fix | `review-completed` | `LOOP` (`valid-judgment`) | Verdict `FAIL` with a finding. The critic says something is wrong. |
| The packet does not show whether a claim holds, but shows where the evidence is | `review-completed` | `LOOP` (`valid-judgment`) | Verdict `UNSUPPORTED` with an `EVIDENCE_GAP` finding. The work may be right. |
| Something needed to decide is missing, and the packet shows no way to get it | `review-completed` | `BLOCKED` (`valid-judgment`) | The critic answered and its answer was accepted. Read the unsupported items, even with no findings. |
| The critic's answer broke an admission rule | `review-completed` | `BLOCKED` (`invalid-judgment`) | The answer was refused. Any findings it held are still recorded. |
| The reviewer failed or timed out | `review-completed` | `BLOCKED` (`reviewer-...`) | The review ended without a usable answer. It says nothing about the work. |
| A stop before the critic, such as a packet over its size limit | `operational-failure` | `null` | Not a review outcome. `problem` names the stop. Check output may still be in the [capture](#scope-and-evidence). |
| The review was verified, then cleanup was refused | `operational-failure` | `APPROVED` (`valid-judgment`) | Two facts. The review result stands, and the command did not finish. Report both. |
| The review ended, but its receipt could not be saved | `operational-failure` | `null` | No verified result, even if a raw `APPROVED` appears inside `stages`. |

This table is for `torture review`. The low-level `torture run` keeps the route of a receipt it could not save and exits `21`, so its exit code alone never proves `BLOCKED`.

## Roles and authority

| Term | Meaning and limit |
| --- | --- |
| **Authorized human, or surrounding task** | Decides what work is wanted and what happens after a review. |
| **Caller** | The person, agent or harness that asks for the review. It owns the obligation, the choice of reviewer, scope acceptance and what happens next. Caller and worker can be the same agent. |
| **Worker** | Produced the candidate and makes claims about it. It cannot redefine the obligation or approve its own work. |
| **Critic** | The separate model-based reviewer. It tries to defeat the obligations and claims using the packet. |
| **Kernel** | The deterministic code that builds packets, checks judgments, derives routes and writes receipts. It does not judge the code under review. |
| **Validator** | The part of the kernel that checks whether a judgment is admissible. It does not check whether a finding is true. |
| **Verifier** | Checks a saved receipt against its packet later, without a model. |
| **Authority** | Permission to act, which comes only from the human or the surrounding task. No route, receipt, token or passing check grants it. |
| **Trust boundary** | A separation of context, access or authority between worker, caller, critic and tools. Say whether a boundary is only declared or technically enforced. |

## The question under review

| Term | Meaning and limit |
| --- | --- |
| **Intent** (`intent.json`) | The caller's input for one cycle. Version `"2"` reviews a change. Version `"3"` reviews a pinned snapshot. `torture review` builds it from the caller's input file. |
| **Mission** (`mission`) | The overall goal the candidate must meet. It is not evidence that the goal was met. |
| **Acceptance criterion** (`acceptanceCriteria`) | One condition the candidate must meet. Each needs its own verdict. |
| **Caller obligation** | The mission plus the criteria. It stays binding when the worker claims less. |
| **Intent provenance** (`intentSource`) | Who wrote the obligation, as declared: `verbatim-request`, `harness` or `worker-reformulation`. TORTURE records it and cannot prove it. |
| **Caller request** (`callerRequest`) | The caller's own words. Required with `verbatim-request`. It shows when a restated obligation has become narrower. |
| **Worker claim** (`workerClaims`) | What the worker says it achieved. Untrusted until tested. |
| **Base** (`base`) | The commit the candidate is compared with. The caller chooses it. |
| **Candidate** (`candidate`) | The exact commit under review. For uncommitted work, preparation makes a temporary commit outside the source repository. |
| **Candidate tree** (`candidateTree`) | The Git identity of the candidate's content. It stays the same when a temporary commit is made again from the same content. |
| **Pinned snapshot** (`snapshot`) | A review of what one existing commit says, with selected files and quoted claims instead of a diff and worker claims. |

## Scope and evidence

| Term | Meaning and limit |
| --- | --- |
| **Prepared review subject** | A disposable, Git-clean copy outside the source repository. It is not an operating-system sandbox. |
| **Scope** | What preparation actually included, with the omissions it could see. It can differ from what was asked for. |
| **Scope gate, or scope acceptance** | The caller's decision to accept or reject that scope before any check or critic runs. It approves the question's coverage, not the work. |
| **Scope token** | Detects changes to the scope and input that were shown. It is not an identity, a signature or permission. |
| **Declared check** (`checks`) | A command the caller chose. It runs in a fresh copy of the candidate with the caller's normal machine access. Exit `0` does not show that it tested anything relevant. |
| **Observed evidence** | What was recorded about the candidate: `diff`, `changedFiles`, `diffStat`, `checkEvidence` and `supportingContents`. A snapshot has no diff fields. |
| **Declared review context** | `knownRisks` and `omittedEvidence`. Evidence that something was disclosed, not that a risk is real or an omission harmless. |
| **Supporting material** (`supportingFiles`, `supportingContents`) | Extra candidate files the caller asked for, and their recorded content. A change review can select part of a file. |
| **Omitted evidence** (`omittedEvidence`) | Relevant material that is known to be missing. Disclosing it does not make the gap safe. Ignored files are never listed automatically. |
| **Capture** (`evidenceCapture`, `artifacts.capture`) | The raw output of the checks and the critic, saved on this machine before anything is decoded or judged. It survives most later failures, up to a size limit. `incomplete` means something was cut, missing or not stored. Captured does not mean the critic saw it. |
| **Capture privacy** | The files are owner-only and TORTURE never uploads or deletes them. Nothing is redacted, so they can hold a secret that a check printed. |
| **Evidence admission** | What gets into the packet, and whether the packet is allowed at all. Text that is not valid UTF-8 or a packet over its limit is refused. Choosing relevant evidence is still the caller's job. |
| **Evidence packet** (`packet.json`) | Everything the critic is authorized to use, at most 180,000 bytes by default. It also holds obligations and claims, which are not evidence. |
| **Packet identity** (`packetSha256`) | A hash of the packet's contents. It identifies the packet and does not show that it is complete or who made it. |
| **Packet inspection** (`--inspect-packet`) | An optional pause to read the packet after the checks and before the critic. A pinned snapshot requires it. |

## Judgment

| Term | Meaning and limit |
| --- | --- |
| **Judgment** | The critic's whole structured answer: verdicts, findings, unsupported claims and a proposed route. It cannot admit itself. |
| **Obligation verdict** (`obligationVerdicts`) | The critic's answer for one criterion or claim, such as `criterion:0`, counted from 0. A verdict is not the route. |
| **`PASS`** | The critic found nothing against the item, and the packet positively supports all of it. Not proof. |
| **`FAIL`** | The packet contradicts the item. |
| **`UNSUPPORTED`** | The packet lacks what is needed to tell. It does not mean false. |
| **Obligation results** (`obligationResults`) | Every obligation verdict, with the number of `PASS`, `FAIL` and `UNSUPPORTED` for criteria and claims apart. The counts are not a score and do not choose the route. |
| **Critic's verdict** (`criticVerdict`) | The critic's proposed status and its reason. The kernel decides the route, which can differ. |
| **Unsupported claim** (`unsupportedClaims`) | The critic's list of what the packet does not establish, with what would settle it. These are not findings. |
| **Finding** (`findings`) | A material problem the critic reports. Its examples and suggested tests can be wrong. Any finding, even `minor`, rules out approval. |
| **Evidence gap** (`EVIDENCE_GAP`) | A finding that asks for specific missing evidence. It does not say the work is wrong. |
| **Review-relevant** | Connected to an obligation, a claim, the change or the evidence offered for it. An unrelated old defect or a style preference is not. |
| **Material** | If true, approval would need a change, a corrected claim or more evidence. Severity grades a problem that is already material. |
| **Unclaimed problem** | A material, relevant problem that no claim or criterion mentions. The critic is told to look for these. |
| **Admissibility, or judgment validation** | Fixed rules that check whether a judgment is complete and consistent. They cannot tell whether the critic missed something. |
| **`criticRouting.returnTo`** | `Worker`, `Planner`, `Human` or `Landing`, inside the critic's judgment. The validator checks only that it fits the critic's proposed route. `Landing` is not permission to merge, and `Human` contacts nobody. |

## Result, receipt and stops

| Term | Meaning and limit |
| --- | --- |
| **Status** (`status`) | How the `torture review` command ended: `review-completed`, `needs-input`, `operational-failure`, `internal-error` or `usage-error`. |
| **Route** (`route`) | How the review came out, derived by the kernel: `APPROVED`, `LOOP`, `BLOCKED` or `ESCALATE`. See [the four routes](#the-four-routes). |
| **Route reason** (`routeReason`) | What decided the route. `valid-judgment` means the critic's accepted answer did. |
| **Operational failure, or operational stop** | Setup, preparation, evidence, storage, verification or cleanup did not complete. It is not a route. `problem` names it. |
| **Finalization failure** | A failure after the review was verified, such as refused cleanup. The verified route stays, and the command still failed. |
| **Receipt** (`receipt-<id>.json`) | The record of what one cycle did: packet identity, reviewer, judgment if any, validation and route. A receipt can exist without a usable judgment. |
| **Receipt verification** (`torture verify`) | Checks that a saved receipt and packet agree with each other and with the rules. It does not show who wrote them, whether a finding is true or whether the code is correct. |
| **Handoff** | The report of a review back to the surrounding task. `torture handoff` assembles the facts for it. |
| **Actionable result** | A result whose saved records verified, so it can be used as review information. It is not permission to act. |

## Commands and mechanics

| Term | Meaning and limit |
| --- | --- |
| **Review cycle** | One evaluation of one intent and one packet, with at most one critic call. It never retries or repairs. |
| **`torture review`** | The normal command. It checks readiness, prepares, waits for scope acceptance, runs one cycle, verifies and cleans up. |
| **`torture run`** | The low-level command for one cycle on a subject that is already prepared. |
| **`run --prepare-only`** | Runs the checks and builds the packet, then ends. No critic, no route, not a review. |
| **`torture prepare-subject`** | Makes the disposable review copy and its ownership record. It does not review anything. |
| **`torture cleanup-subject`** | Removes that copy only when its ownership record matches. Packets, receipts and captures stay. |
| **Preflight** | Checks made before any declared check runs, such as settings and reviewer readiness. Some failures can still appear only later. |
| **Reviewer invocation** (`invocation.state`) | Whether TORTURE entered the reviewer adapter: `not-invoked`, `invoked` or `indeterminate`. `invoked` does not prove that a critic process started. |
| **Retry, or replay** | Another attempt. After `invoked` or `indeterminate` it is a new review and needs its own authority. |
| **Workspace observation** | Git checks of the review copy at fixed points. They are not continuous and do not show who made a change. |
| **Artifact store, or run directory** | Where records are kept: `$TORTURE_HOME/runs`, else `~/.torture/runs`, or `--out`. TORTURE never prunes it. |
| **Port** | An interface the kernel uses for something outside it, such as a reviewer or storage. |
| **Adapter** | The code behind a port, such as the Git reader or the Codex and Claude launchers. |
| **Skill** | The instructions that tell an agent how to run a review. They grant no authority. |

## Reviewer identity and isolation

| Term | Meaning and limit |
| --- | --- |
| **Reviewer runtime** | The installed CLI the caller chose, `codex` or `claude`. It is not a model name. |
| **Critic model and effort** (`reviewerConfiguration`) | What the caller requested and, separately, what the CLI reported. Either can be unknown, and the CLI's report does not prove which model answered. |
| **Policy identity** (`effectiveCriticPromptSha256`) | A hash of the instructions given to the critic. It does not show that the critic followed them. |
| **Critic isolation** | The critic starts fresh, without the worker's conversation, and is told to use only the packet. The adapters ask the CLI not to edit. This is not a sandbox, and a Codex critic can read other local files. |
| **Provenance** | Where something is said to come from. A recorded origin is a statement, not independent proof. |

## Ideas behind the design

These are not guarantees that TORTURE checks mechanically.

| Term | Meaning and limit |
| --- | --- |
| **Falsification, or adversarial review** | Looking for evidence that would defeat a claim. Finding none does not prove the claim. |
| **Corroboration** | Evidence that supports a claim, for what was actually examined. |
| **Semantic correctness** | Whether the code really does what was wanted. The critic judges it. Verification cannot establish it. |
| **Deterministic** | The same inputs give the same result, with no model involved. The inputs can still be wrong or incomplete. |
| **Fail closed** | Refusing approval when required facts are missing or contradictory. An undiscovered defect is not blocked. |
| **Critic diligence** | How well a critic searches. This has to be measured, and a valid receipt does not show it. |
| **Proof, or verified correctness** | More than any TORTURE result claims. |

## Commonly confused

| Do not mix up | Why |
| --- | --- |
| Verdict and route | The critic gives a verdict per criterion or claim. The kernel derives one route for the review. `UNSUPPORTED` and `FAIL` are never routes. |
| `status` and `route` | One describes the command, the other the review. A command can fail after a verified `APPROVED`. |
| `LOOP` and an instruction to repeat | `LOOP` reports repairable findings. Another review is a new cycle and needs its own authority. |
| `BLOCKED` and an operational stop | `BLOCKED` is a review outcome with a `routeReason`. A stop has `route: null` and a `problem`. |
| `FAIL` and `UNSUPPORTED` | One is contradicted, the other is not shown either way. |
| Obligation and worker claim | Claiming less does not reduce what was asked for. |
| Observed evidence and narrative | A summary, confidence or private reasoning is not evidence. |
| Finding and proven defect | A finding is the critic's claim, and its example can be wrong. |
| Captured and admitted | The capture holds raw output. The critic was authorized to use only the packet. |
| Judgment validation and receipt verification | One checks the critic's answer, the other checks saved records. Neither shows that the code is correct. |
| Scope acceptance and approval | Accepting what will be reviewed is not accepting the work. |
| Packet-only policy and sandboxing | The critic is told to use only the packet. The CLI may be able to read more. |
| `APPROVED` and permission to merge | A route grants nothing. |
| Model and reviewer runtime | Knowing which CLI ran does not show which model answered. |

## One example, start to finish

A user asks: "Retry HTTP 503 responses at most twice, and never retry HTTP 200." The caller records both conditions as the obligation. The worker changes the code and claims both are done. TORTURE prepares a disposable copy, and the caller accepts its scope. The checks run, their raw output is captured, and the packet is built.

The packet's tests cover 503 but never send a 200. The critic gives the second condition `UNSUPPORTED` and records an `EVIDENCE_GAP` finding naming the test that would settle it. The judgment is admissible, so the route is `LOOP`: repairable findings. Here the repair is evidence, and the code may already be right.

The receipt is saved and verified. That shows that the records agree, not that the critic is right. The caller then decides what to do. A new test file changes the candidate, and new evidence alone changes the packet. Either one takes a new review, and this result does not carry over.

## Where the rules are written

The npm package includes this page, the [critic policy](../prompts/critic.md) and the skill's [result reference](../skills/torture/references/results-and-follow-up.md). The guides below are in the source repository.

- [Routes](routes.md): what each route needs, and which facts override a judgment.
- [Integration protocol](integration-protocol.md): the normative lifecycle, authority and invocation rules.
- [Governance](governance.md): the guarantees and how each is enforced.
- [Trust model](trust-model.md): evidence, isolation and what verification cannot show.
- [Review guide](high-level-review.md): scope, results and [what is captured](high-level-review.md#what-is-captured).
- [Low-level contract](calling-torture.md): intent fields, `torture run` results and artifacts.
- [Reviewer setup](reviewer-setup.md): the runtimes, and model and effort selection.
- [Architecture](architecture.md): the kernel, ports and adapters.
