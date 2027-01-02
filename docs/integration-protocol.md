# TORTURE Integration Protocol

This page describes TORTURE 0.4.0-rc.4.

Status: normative baseline. Integrations must meet the requirements below.
[What integrations must account for](#what-integrations-must-account-for)
describes what the commands provide and what callers must establish separately.

## Purpose and scope

This document defines what a conforming TORTURE review lifecycle means: who
owns meaning, who owns mechanics, what state must exist before review, the
order of the lifecycle, where retry authority ends, what counts as a critic
invocation, what the four routes mean, when a review result becomes
actionable, what is handed back to the caller, and who owns surviving
disposable state. "Must" and "must not" are protocol requirements.

It applies to every integration: the bundled skill, a harness, a CI job, or
an external caller that does not know the conventions in `SKILL.md`, the
scripts, or past discussion.

The protocol specifies **required states and authority**. It prescribes a
mechanism only where interoperability or safety depends on that mechanism.
Commands, flags, JSON fields, exit codes and file layouts live elsewhere and
may change while these requirements hold:

- CLI mechanics, `intent.json` and exit codes: [calling-torture.md](calling-torture.md);
- product guarantees and their enforcement: [governance.md](governance.md);
- roles and trust limits: [trust-model.md](trust-model.md);
- route derivation: [routes.md](routes.md);
- executable rules: the source, schemas and fixtures.

Where this document and executable behaviour disagree, the executable
behaviour is what TORTURE does today and the disagreement is a defect to
resolve, not a licence to follow either silently.

## Actors and authority

**Caller owns meaning; TORTURE owns review mechanics.**

| Actor | Owns | Must not silently |
| --- | --- | --- |
| Surrounding task or authorised human | Ultimate task authority, including what happens after handoff | Be impersonated by TORTURE |
| Caller | The caller obligation, subject selection, reviewer runtime selection, the scope gate, and continuation and replay authority | Delegate semantic authority implicitly |
| Worker | The work product, worker claims, and evidence supplied for those claims | Redefine the caller obligation |
| TORTURE tooling | Mechanical preparation, invocation and artifact operations | Decide project meaning |
| Kernel | Review mechanics, deterministic admission and route derivation | Choose or substitute the reviewer runtime, repair work, replay itself, merge or deploy |
| Critic | Judgment over the authorised evidence boundary | Edit the work, orchestrate another review, or alter intent |
| Validator and verifier | Deterministic structural and receipt verification | Make model-based judgments |

The judgment contract carries a `criticRouting.returnTo` label (`Worker`,
`Planner`, `Human`, `Landing`). Those words are not actors of this protocol
and name no stage of it. The validator checks the label for consistency
with the status only, and it grants no authority to land, merge or continue.

Caller obligation and worker claims are different authority classes. Worker
claims are required and recorded, but untrusted, and cannot narrow the caller
obligation. A worker's restatement of the requirement keeps its provenance
and never silently becomes the caller obligation.

A harness or agent may perform caller duties, including the scope gate, when
that authority has actually been delegated to it. **No component may silently
accept an omission or change task meaning without delegated authority.**

**Reviewer selection is caller authority; TORTURE executes it faithfully.**
Every live review cycle needs an explicit reviewer runtime selection from the
caller. A live review cycle must not discover, prefer, choose, or substitute
a reviewer runtime for the caller: it admits or refuses the selected runtime
and invokes only that runtime. A live
review without a selection is a usage or input failure, not a review, and no
reviewer is probed or invoked. Discovery for convenience belongs to a caller
or integration layer, such as the bundled skill, which then passes its choice
explicitly. A prepare-only operation needs no selection. The selection names
a reviewer runtime. The caller may also select a model and a reasoning effort
for it. TORTURE forwards them unchanged, never supplies or substitutes one, and
refuses a selection the adapter knows the runtime would not honour before any
declared check or critic call. Without a selection the model and effort are
whatever the runtime uses: its defaults and any configuration it still reads,
including environment variables, since the runtime inherits the caller's
environment. The bundled adapters do not load the runtime's user configuration
files. The receipt records the request and, separately, what the runtime
reported. Of that environment it names only `CLAUDE_CODE_EFFORT_LEVEL`, and it
does not attest the model that answered (D2).

## Protocol artifacts

| Artifact | Producer | Establishes | Does not establish |
| --- | --- | --- | --- |
| Source state | Human or worker | The work the human wants reviewed | Anything about the review subject until a prepared subject binds it |
| Prepared review subject | TORTURE preparation or an equivalent mechanism | An exact, clean, disposable subject outside the source, with what was included and the omissions observable under the preparation rules | That the scope matches the request; the caller decides that |
| Intent | Caller | The question: caller obligation, worker claims, requested evidence, disclosures, and declared provenance | Who actually wrote the obligation; TORTURE records the declaration only |
| Packet | Kernel | Exactly the evidence the critic was authorised to use, bound by its hash | That the selected evidence is complete |
| Judgment | Critic | Proposed findings, verdicts and route | Its own admissibility |
| Receipt | Kernel | The bounded review cycle that occurred under a named kernel, including how far it got | That the candidate is correct; that a critic necessarily ran |
| Command result | TORTURE tooling | Operational state of one operation, including state with no durable artifact | Anything durable by itself |
| Verification result | Verifier | That persisted artifacts are consistent under the verifier's rules | Authenticity, semantic correctness, or authority to replay |
| Handoff | Caller | The disposition of the operation, reported to the surrounding task | Any authority beyond the route's information |

### Critic evidence boundary

The **normative boundary**: the packet defines the evidence the critic is
authorised to use for its judgment. Evidence outside the packet was not
reviewed.

The **enforcement boundary**: whether the critic can technically observe
anything else depends on the reviewer adapter, and must be recorded or
described honestly. Where an adapter's read isolation has not been
established, packet-only visibility is not a verified runtime guarantee and
must not be presented as one.

## Canonical lifecycle

The successful progression is:

| # | Stage | Owner | Required state or action |
| --- | --- | --- | --- |
| 1 | Select subject | Caller | Source state, current work or a committed candidate, and a base that represents the intended comparison. |
| 2 | Establish prepared review subject | TORTURE preparation or an equivalent mechanism | A subject that is exact, clean, disposable, outside the source workspace, unambiguously identified, and accompanied by enough preparation information for the caller to see what was included and which omissions were observable. Preparation reports what it included and every omission it can observe under its preparation rules. The source workspace is never modified. |
| 3 | Scope gate | Caller | Accept the prepared scope; narrow worker claims or claimed coverage to match the evidence; or reject the preparation and start again. The caller obligation itself is never silently narrowed or altered; changing it needs authority from the surrounding task. |
| 4 | Establish intent | Caller | Caller obligation, worker claims, requested evidence and disclosures, with truthful provenance, every reported omission carried forward, and placement outside the prepared subject. |
| 5 | Review cycle | Kernel | Preflight, capture evidence and run declared checks, build and persist the packet, invoke zero or one critic, validate the judgment, derive the route, persist the receipt. |
| 6 | Verify | Caller, using the verifier | Verify every persisted packet and receipt that exists. |
| 7 | Hand off | Caller | Report the disposition to the surrounding task. |
| 8 | Dispose of the prepared subject | Caller, using a cleanup mechanism | Dispose of the surviving prepared subject when safe. |

**Terminal diagnostic progression.** A failure at any stage prevents the
review work that depends on it. It does not remove the need to report what
happened, retain appropriate diagnostics, hand control back to the caller,
and dispose of caller-owned disposable state when safe. Verification applies
when persisted artifacts exist. A failure before any receipt exists still
produces a handoff, marked incomplete or unverified, and still permits
cleanup; successful verification is not required for either.

**Prepare-only.** A prepare-only operation produces preparation artifacts
only. It invokes no critic, derives no route, is not a TORTURE review, and
must not be handed off as though a review occurred.

**Readiness.** A caller may inspect readiness before the lifecycle, for
example with `torture doctor`. Readiness is optional and is not a lifecycle
stage: the lifecycle still starts at subject selection, and nothing requires
a readiness result.

- The reviewer runtime used is the one the caller selected, and the run
  result and the receipt name it. A caller that wants to confirm before a
  live review can inspect readiness first.
- Expected-version enforcement is caller-owned. A caller that declares the
  TORTURE version it expects decides what a mismatch means. No caller is
  required to declare or match a version.
- No readiness result may be presented as proving live provider access,
  reviewer invocation compatibility, model identity, or that a later review
  will admit the same reviewer runtime.
- A caller-invoked readiness inspection may enumerate the supported reviewer
  runtimes and their state. It selects none and grants no authority to a
  later review: a review cycle never consumes its result as a selection, and
  admits the runtime the caller selects again.

### Within the review cycle

- **Preflight ordering.** Failures that are deterministically knowable
  before repository-controlled checks must be resolved before those checks
  execute. Where knowable at that point, this includes malformed
  configuration, strict parsing of required numeric inputs, invalid artifact
  destinations, resolution of required supporting content, reviewer
  availability and admission, and prompt and schema availability. Failures
  that inherently depend on check output, such as the final packet size, are
  not required to occur earlier. A packet that would exceed its limit without
  any check results does not depend on them, and is refused before they run.
  *This is a new protocol requirement, not a recovered historical invariant,
  and the current implementation does not fully meet it.*
- **Checks are evidence.** A repository-controlled check that exits
  non-zero, times out, or cannot find its program is review evidence, not a
  preflight failure. It is recorded, the critic sees it, and it can make
  approval inadmissible.
- **Untrustworthy packet.** A failure that prevents a trustworthy packet
  (the candidate cannot be extracted, the diff cannot be captured, required
  supporting content cannot be read, the packet exceeds its budget or cannot
  be persisted and re-read intact) stops the cycle before any critic
  invocation.
- **Workspace observation.** The prepared subject is observed before
  evidence capture, after evidence capture on a live review, and again after
  the critic boundary. An unacceptable or unavailable observation prevents
  approval. A change found before the critic stops the cycle with no route;
  a change found after it is recorded as a route reason. Each names the
  window in which the change was seen, never an actor.

## Routes and operational failure

TORTURE has exactly four review routes: `APPROVED`, `LOOP`, `BLOCKED`,
`ESCALATE`. They describe admitted review outcomes and are never a generic
error enum. The [glossary](glossary.md#the-four-routes) puts each in plain words.

- `APPROVED`: the bounded approval contract held for this intent, these
  claims, this evidence and this critic invocation. No authority to merge or
  land.
- `LOOP`: every remaining material issue has a concrete, feasible repair within
  the task as stated: a change to the candidate, a correction to a claim the
  evidence contradicts, or specific evidence to admit. No authority to repair or
  re-review.
- `BLOCKED`: the review could not reach an admissible normal decision under
  the required evidence or execution state, as defined in
  [routes.md](routes.md). Useful critic content may still be present.
- `ESCALATE`: a material human-owned decision (architecture, policy, safety
  or specification) belongs to an authorised owner.

Failures in CLI usage, preparation, configuration, storage, verification,
handoff mechanics and cleanup are **operational or lifecycle failures**. They
are not additional routes and are never collapsed into `ESCALATE`. A failure
before a valid route exists produces a diagnostic handoff, not a fabricated
review route.

Route derivation, receipt persistence and receipt verification are separate
operations. A receipt whose persistence failed keeps its route (it may still
read `APPROVED`); no further critic is invoked because of the failure.

## Invocation and retry authority

**A review cycle invokes zero or one critic.**

- **Before critic invocation begins,** retry of the same authorised review is
  permitted when the subject, intent, scope and reviewer authority are
  materially unchanged.
- **Once invocation has crossed the invocation boundary,** TORTURE must not
  invoke another critic for that cycle. Another invocation is another review
  and needs authority from outside the cycle, whatever the cause: timeout,
  process failure, unusable or invalid judgment, workspace observation
  failure, persistence failure.
- **It must be possible to determine** whether critic invocation definitely
  did not occur, definitely occurred, or cannot safely be determined. An
  undeterminable state is never treated as permission to retry.
- **A changed candidate or changed admitted evidence needs a new review.** An
  earlier receipt does not transfer.
- **Verification never authorises replay.**

## Verification and handoff

Verification is deterministic and model-free. It checks consistency; it does
not repeat the review, authenticate the reviewer, or prove the candidate
correct.

**A persisted review result is not actionable until its required durable
artifacts verify successfully.**

A successful handoff makes clear:

- the selected subject and its preparation status;
- the scope-gate outcome: prepared scope accepted as is, or worker claims or
  claimed coverage narrowed;
- the caller obligation or a reference to the intent available to the caller;
- the derived route and its reason, with findings or blocker, and, for a
  refused judgment, the admission rules the persisted receipt records as
  broken, together with what verification confirmed of that record;
- packet and receipt identity, and verification status;
- critic invocation state;
- relevant kernel and reviewer provenance;
- remaining disposable state;
- that TORTURE grants no authority to repair, replay, merge, deploy or
  otherwise continue the surrounding workflow.

On a failure path where some of these do not exist, the handoff carries the
subset that is actually known and is explicitly marked **incomplete or
unverified**.

## Disposal of the prepared subject

- The lifecycle cleanup stage concerns the **surviving prepared review
  subject**. Internal scratch resources (check extraction directories,
  critic scratch directories, failed partial preparation state) have
  implementation-local lifetimes and may be disposed of earlier by the
  component that created them.
- The caller owns disposition of a successfully prepared subject, and its
  timing. On a successful review path the subject is disposed of after
  verification and handoff. On a terminal-failure or no-review path it may
  be disposed of without successful verification or handoff. Disposition
  may be delayed where diagnostic retention is required.
- Cleanup grants no review authority and cannot make an unverified result
  actionable.
- The kernel must not delete the prepared subject.
- Any cleanup mechanism acts only on positively identified, owned disposable
  state. It must not infer ownership from a naming convention, path shape or
  directory location alone.
- Packets and receipts are durable artifacts and survive subject cleanup.
  The source workspace is never touched.

## Review contract

The critic's role is adversarial. It tries to defeat the worker's claims and
test the caller's obligation against the packet's evidence, rather than
confirm that the work looks plausible. The bundled critic policy
([`prompts/critic.md`](../prompts/critic.md)) states the contract in full;
each receipt records the identity of the effective policy the reviewer was
handed (`effectiveCriticPromptSha256`). The policy states every admission
rule the validator applies to a judgment's content, and a source check keeps
the two lists in step, so a critic is not refused for a rule it was never
given. That check shows a sentence is present; it does not show that a
critic follows it.

Packet content falls into three categories with different authority:

- **Observed evidence**: `diff`, `diffStat`, `changedFiles`, `checkEvidence`
  as recorded, and `supportingContents`. Evidence about the candidate and
  the recorded review execution. A pinned snapshot packet has no `diff`,
  `diffStat` or `changedFiles`.
- **Declared review context**: `knownRisks` and `omittedEvidence`. Evidence
  only that something was disclosed or unavailable; not evidence that a
  declared risk is real, that an omission is harmless, or that the
  candidate behaves correctly.
- **Obligations and claims**: `mission`, `acceptanceCriteria`,
  `callerRequest` and `workerClaims`, or `snapshot.claims` in a pinned
  snapshot packet. What must hold or what is claimed; not evidence that it
  holds.

A changelog, wherever its text appears in the packet, is evidence of what it
says. It supports neither a `PASS` nor a `FAIL` about behaviour on its own;
other observed evidence can confirm or refute it. It stays in the packet and can
be the subject of review. The kernel does not check this: the packet does not
mark changelog text, and a verdict that rests on it alone is admitted like any
other.

Terms:

- **Actively falsify.** For each acceptance criterion and worker claim, the
  critic decides what observed evidence would show it false or untested and
  looks for it. A passing check supports a claim only if its recorded
  command and output exercise the claimed behaviour.
- **Verdicts.** `PASS` means the critic looked, found no falsifier, and
  relevant observed evidence positively supports the whole obligation within
  its stated scope. `FAIL` means the evidence contradicts it. `UNSUPPORTED`
  means the packet lacks what the critic would need; it does not mean false.
- **Sufficient evidence.** Individual examples do not by themselves support a
  universal claim; exhaustive evidence or an invariant shown to hold for every
  case can. Separate parts do not support a claim that they are connected. An
  obligation that depends on something the packet does not show is
  `UNSUPPORTED`, even when the gap was disclosed or a nearby line can be cited.
  An omission no obligation depends on does not prevent `PASS`.
- **Evidence gap.** Recorded as an unsupported claim. It is also a finding when
  the packet shows a concrete repair: which evidence is missing, and where it is
  or which check would produce it.
- **Mixed cases.** The critic is told to choose `ESCALATE` when a necessary human
  decision prevents resolution, otherwise `BLOCKED` when something indispensable
  is missing with no established way to get it, otherwise `LOOP`, and to report
  every finding and gap either way. This guides the critic. The kernel does not
  check the choice.
- **Narrowing.** The critic may propose a narrower claim that the evidence
  supports. That does not establish the original claim, repair its missing
  evidence, or allow approval of the narrower one in its place.
- **Review-relevant.** Visible in observed evidence and connected to the
  review: it bears on a criterion, a claim or the caller's request; it lies
  in the change or in behaviour the change relies on or alters; or it
  undermines the evidence offered. A pre-existing problem in code the change
  neither touches nor relies on, a style or design preference, and anything
  needing evidence outside the packet are not review-relevant.
- **Material.** A review-relevant problem is material when, if true, the
  review cannot support approval without changing the candidate, narrowing
  or correcting a stated claim, or supplying additional evidence.
  Materiality decides whether a problem is recorded at all; severity grades
  a problem that is already material.
- **Unclaimed problem.** A material, review-relevant problem that no worker
  claim asserts and no criterion names. It is recorded as a finding.
- Cosmetic cleanup, optional refactoring and stylistic preference are not
  findings. Non-blocking notes have no output channel, and every recorded
  finding blocks approval.

### What is enforced and what is measured

The contract has three layers, kept separate:

1. **Contract.** What the critic is required to do, above. A policy can
   require falsification; it cannot make a particular critic perform it.
2. **Deterministic admission.** TORTURE deterministically refuses an
   approval that contradicts what the critic recorded or violates directly
   observable packet rules. It cannot detect a material problem the critic
   failed to record. Almost every admission rule acts only on what the
   critic surfaced through findings, obligation verdicts, unsupported or
   ambiguous claim entries, or `evidenceChecked`. The exception is recorded
   packet evidence the kernel can assess on its own: a failed or timed-out
   declared check blocks approval whatever the critic recorded. Admission
   does not review source code semantics.
3. **Critic diligence.** Whether the critic searched hard enough, found the
   material problems and avoided immaterial ones is a property of the
   critic. It is measured empirically against the recorded reviewer
   configuration and provenance (runtime, runtime version, requested and
   reported model and effort, kernel version, effective policy identity), and is never protocol conformance. The
   underlying model identity may be unknown: current measurements do not
   attest it (D2), and results may depend on the model even when it is not
   observable through the reviewer boundary.

That admission cannot detect an unrecorded problem is a limit of what the
validator currently knows, not behaviour this protocol requires TORTURE to
keep.

## Protocol invariants

1. **I1 Source untouched.** Preparation and review never change the source
   branch, index, HEAD or working files.
2. **I2 Exact subject.** A review concerns one exact `(base, candidate)` pair
   and candidate tree. Changed candidate or admitted evidence needs a new
   review.
3. **I3 Authorised evidence.** The packet is the critic's authorised evidence
   boundary. Omissions the preparation can observe are disclosed, never
   silent.
4. **I4 Separate authorities.** Worker claims cannot narrow the caller
   obligation; provenance is declared truthfully.
5. **I5 No silent meaning changes.** No component silently accepts an
   omission or changes task meaning without delegated authority.
6. **I6 Separate judgment and admission.** The critic proposes;
   deterministic code decides admissibility and the route. Admission
   governs what the critic recorded and what the packet records about
   declared checks, not whether the critic looked (see Review contract).
7. **I7 Zero or one invocation.** Nothing invokes a second critic within a
   cycle. Invocation state is determinable, and an undeterminable state is
   not permission to retry.
8. **I8 Four routes, no authority.** Routes are review outcomes only and grant
   no workflow authority. Operational failures are never routes.
9. **I9 Verified before actionable.** A persisted review result is actionable
   only after its required durable artifacts verify. Persistence failure never
   causes a critic invocation.
10. **I10 Artifacts outside the subject.** Intent, packets and receipts never
    live inside the prepared subject, and lifecycle artifacts respect
    separation from the source workspace.
11. **I11 Owned disposal.** Only positively identified, owned disposable state
    is removed. Cleanup timing is caller-owned: successful review paths
    dispose of the prepared subject after verification and handoff;
    terminal-failure or no-review paths may dispose of it without
    successful verification or handoff. Cleanup grants no review authority
    and cannot make an unverified result actionable.

I1 is an integration requirement, not isolation supplied by the kernel.
Preparation issues no source writes. Declared checks and reviewer CLIs run
under their own access rules and may be able to write to the source. The
kernel observes the prepared workspace, not the source; an integration
must not infer source preservation from a verified review. A source write
by an invoked command would violate I1, not relax it.

## Conformance

The protocol does not claim:

- that the caller selected every relevant fact or chose the right question;
- that the critic reasoned correctly, searched adequately, or recorded
  every material problem;
- reviewer isolation stronger than what the adapter records;
- structured output after a catastrophic host or process failure;
- immutable storage, transactions or crash recovery.

Green CI on the existing test suite demonstrates current implementation
behaviour. It is **not** evidence of conformance to the requirements above.
Protocol-conformance evidence lives only in
[`tests/protocol-conformance.ts`](../tests/protocol-conformance.ts), and
each case there names the requirement it proves. It covers only the rows
narrowed below and the deterministic side of the Review contract: that the
bundled critic policy reaches each bundled adapter's invocation while the
generic policy-identity mechanism records the effective prompt identity, and
that admission refuses an approval that contradicts the recorded judgment or
a failed or timed-out declared check.
Those cases prove admission, not critic diligence. They also cover the
reviewer-selection boundary: a live cycle without a caller selection probes
and invokes no reviewer, and TORTURE admits and invokes only the runtime
selected. They cover readiness inspection: it never substitutes a
reviewer runtime for the one named, never reports a differing expected
version as ready, creates or changes nothing TORTURE owns, invokes no
critic, and grants a later review no reviewer authority; and an
incompatible reviewer CLI, which fails at invocation, never yields approval
and is never invoked twice. It also covers the
composed lifecycle: complete, independent lifecycles from preparation
through the public `verify`, `handoff` and `cleanup-subject` commands,
with a stub reviewer and no external critic, for each review route, a stop
before the critic, a reviewer failure after the packet, prepare-only and a
receipt that fails verification. They check that the source is unchanged
at every stage boundary, that the packet and receipt survive cleanup and
still verify, and that consuming a failed review never invokes another
critic. They prove that the stages compose, not that a live critic
behaves; the installed-package check exercises the same lifecycle through
the packed CLI on critic-free paths only.

### What integrations must account for

The requirements above govern the integration. These boundaries describe
what the commands provide and what the caller must establish separately.

| Area | Current behavior and caller responsibility |
| --- | --- |
| Preflight | `run` checks configuration, artifact placement, required supporting content and, for a live review, reviewer admission and the prompt and schema before declared checks. It measures the final packet after evidence capture and detects write failures when it writes the packet. Admission is a point-in-time probe; invocation can fail later. See [preflight](calling-torture.md#preflight). |
| Invocation state | Retain the structured `run` result or handoff for `not-invoked`, `invoked` or `indeterminate` at the `runtime.invoke` boundary. The receipt alone does not carry that state. A host or process failure can leave no structured result. |
| Route and exit | Input, preflight, evidence, packet and pre-critic workspace stops report no route or receipt. An adapter failure before `runtime.invoke` can yield `BLOCKED` with `reviewerInvocation: "not-invoked"`. Exit `21` alone does not identify a route. An internal failure after derivation keeps the route with no receipt (`internal-error`, exit `1`). |
| Preparation | `prepare-subject` records Git identities, paths, observable omissions and ownership. Current mode refuses entries Git marks assume-unchanged or skip-worktree. Ignored untracked files are not enumerated. Inspect the actual scope and include or disclose material exclusions. Preparation exit `21` is not a review route. |
| Handoff | Persisted packet and receipt determine the verified route; a disagreeing run result cannot override it. Declare scope acceptance explicitly. Verification rechecks recorded judgment validity and rule IDs when there is a judgment, not diagnostic wording; without a judgment it checks the validity flag, not the recorded rule IDs. Verify preparation continuity before disposal. The caller retains and delivers the handoff. See [handoff](calling-torture.md#handoff). |
| Cleanup | Use the complete preparation result to establish ownership. Refusal removes nothing. A missing ownership marker is not permission to remove a directory, and cleanup checks are not atomic against a concurrent same-user path change. Extra artifacts inside the subject can cause refusal. See [cleanup](calling-torture.md#cleanup). |
| Readiness | `doctor` reports installed and admitted runtimes, not a selection or a live invocation test. The review admits the named runtime again. `doctor` writes no TORTURE files; probe CLIs run with their own behavior. |
| Intent and artifact placement | Low-level `run` knows the review repository, not its enclosing subject or the original source workspace. It rejects an artifact destination inside the review repository. Keep intent, packet and receipt outside the prepared subject and separate from the source as required by I10. See [where artifacts go](calling-torture.md#where-artifacts-go). |
| Critic behavior | The critic must use the packet as evidence and test the claims. Adapter flags do not supply an OS isolation guarantee, and Codex reads are not confined to the packet. The [review contract](#review-contract) separates enforced admission from measured critic diligence. |
| Source preservation | I1 requires source preservation. The kernel observes the prepared workspace, not the original source, and cannot prevent invoked commands from writing to source paths. Establish preservation separately; a verified receipt is not evidence of it. |

## What this protocol does not introduce

An orchestration framework, an autonomous repair loop, a workflow engine,
model-routing policy, new packet or receipt schemas, cloud execution, formal
proof claims, or merge and deployment authority. Commands are not protocol
primitives where a state contract is sufficient.

## Open owner decisions

These remain unresolved. Nothing in this protocol decides them, and no
integration may act as if it had.

### D1 Intent provenance

Established: caller and worker authority are separate, and a caller
obligation cannot be silently replaced by worker claims. The request that
originated a change, the request to review it, and a caller reconstruction
made when the original is unavailable are different things.

Unresolved: **can a reconstructed caller obligation support an actionable
approval, and under what disclosure or confirmation conditions?** Packet
schemas and approval policy do not change until this is decided. Meanwhile,
a reconstruction must not be represented as original caller authority.

### D2 Reviewer and policy identity

Established: the effective prompt and schema hashes identify important review
configuration; they do not prove which model a remote runtime actually used.
Decided: the caller may select the critic's model and effort, TORTURE never
does (GOV-04), and receipt 1.6 records the request apart from the runtime's
report (see Actors and authority). A difference between them is shown and does
not change the route.

Unresolved: **what attestation of the model that answered, if any, belongs in
TORTURE's trust claim, and should a difference ever affect a route?** Existing governance stands until this is
deliberately decided.

### D3 TORTURE reviewing TORTURE

Established: a candidate TORTURE reviewing itself must be disclosed as a
self-review and must not be represented as independent evidence. A released
TORTURE reviewing a candidate TORTURE is a different case.

Unresolved: **under what conditions, if any, may a self-review contribute to
an actionable acceptance decision?**
