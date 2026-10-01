# TORTURE Integration Protocol

## Purpose and scope

This document is normative. It defines what every integration of TORTURE must
preserve, whether that integration is the bundled skill, a harness, a CI job,
or another agent workflow. "Must" and "must not" state protocol requirements.

The protocol covers one TORTURE operation: preparing one review subject,
running one review cycle on it, verifying the result, handing it off, and
cleaning up. It does not cover what happens after handoff.

The protocol states requirements, not encodings. Command names, flags, JSON
fields, exit codes and file layouts are defined elsewhere and may change
without changing this protocol as long as the requirements hold:

- CLI mechanics, `intent.json` and exit codes: [calling-torture.md](calling-torture.md);
- product guarantees and their enforcement: [governance.md](governance.md);
- roles and trust limits: [trust-model.md](trust-model.md);
- route derivation: [routes.md](routes.md);
- executable rules: the source, schemas and fixtures.

Where this document and an executable rule disagree, the executable rule
describes what TORTURE does today and the disagreement is a defect to be
resolved, not a licence to follow either silently.

## Actors and authority

The governing rule: **the caller chooses meaning; TORTURE owns mechanics.**

| Actor | Owns | Has no authority to |
| --- | --- | --- |
| Human or authorized owner | The originating request, and every decision after handoff: repair, re-review, merge, deploy | — |
| Caller (agent or harness invoking TORTURE) | Subject selection, base choice, mission and acceptance criteria, declared checks, supporting files, disclosures, the scope gate, and the decision to request a review | Narrow the owner's obligation; treat a route as workflow permission |
| Worker (produced the change; may be the same agent as the caller) | Its explicit claims about what it did | Approve its own work; narrow caller obligations through its claims |
| TORTURE preparation, verification and cleanup tooling | Mechanical construction of the review subject, zero-model verification, and removal of TORTURE-owned disposable state | Choose meaning; run a review |
| TORTURE kernel | One bounded review cycle: evidence capture, declared checks, packet, one critic invocation, judgment validation, route, receipt | Prepare, clean, repair or delete the review workspace; retry the critic |
| Critic | A proposed semantic judgment of the packet | Validate its own judgment; see anything outside the packet; edit the candidate |
| Deterministic validator (part of the kernel) | Admissibility of the judgment and the final route | Make the semantic judgment |

Caller obligation and worker claims are different authority classes. Worker
claims are required and recorded, but untrusted, and cannot narrow the
caller's obligation. A worker's restatement of the requirement keeps its
provenance and never silently becomes the original intent.

## Protocol artifacts

These are the things that cross the review boundary. Each has one producer,
and its authority is limited to what it records.

| Artifact | Producer | What it establishes | What it does not establish |
| --- | --- | --- | --- |
| Source state | Human or worker | The work the human wants reviewed | Anything about the review subject until preparation binds it |
| Prepared review subject | Preparation | An exact `(base, candidate)` pair and candidate tree in a disposable repository outside the source, plus what was included and what was omitted | That the scope matches the request; the caller decides that |
| Intent | Caller | The question: caller obligation, worker claims, requested evidence, disclosures, and their declared provenance | Who actually wrote the obligation; TORTURE records the declaration only |
| Packet | Kernel | Exactly what the critic was shown, bound by its hash | That the selected evidence is complete |
| Judgment | Critic | The critic's proposed findings, verdicts and route | Its own admissibility |
| Receipt | Kernel | The bounded review that occurred under a named kernel, including how far it got and why it stopped | That the candidate is correct; that a critic necessarily ran |
| Command result | TORTURE tooling | The operational state of one command, including state that has no durable artifact | Anything durable by itself |
| Verification result | Verifier | That a persisted receipt is consistent with its packet under the verifier's rules | Authenticity, semantic correctness, or authority to replay |
| Handoff | Caller | The review state, reported to the owner | Any authority beyond the route's information |

The packet is the critic's evidence boundary. Evidence outside the packet was
not reviewed, and a review is bounded to deliberately admitted evidence.

## Canonical lifecycle

One TORTURE operation proceeds in this order. A stage may stop the operation;
it may not be skipped or reordered.

| # | Stage | Owner | Requirement |
| --- | --- | --- | --- |
| 1 | Select subject | Caller | Choose the source state, current work or a committed candidate, and a base that represents the intended comparison. No TORTURE state changes. |
| 2 | Prepare | Preparation | Create an exact, clean, disposable review subject outside the source. Never modify the source workspace. Report what was included and what was omitted. |
| 3 | Scope gate | Caller | Accept the prepared scope, prepare a different subject, or narrow the claim. Never present omitted or unrelated material as reviewed. Never automated. |
| 4 | Construct intent | Caller | Write the obligation, worker claims, requested evidence and disclosures, outside the review subject, with truthful provenance and every reported omission carried forward. |
| 5 | Review cycle | Kernel | Check what can be checked before work with side effects, capture evidence and run declared checks, build and persist the packet, invoke at most one critic, validate the judgment, derive the route, persist the receipt. |
| 6 | Verify | Caller, using the verifier | Verify every persisted receipt against its packet before treating it as a handoff. |
| 7 | Hand off | Caller | Report the review state to the owner. |
| 8 | Clean up | Caller, using cleanup tooling | Remove TORTURE-owned disposable state only after stages 6 and 7. |

Within stage 5:

- Work whose failure is already knowable must fail before declared checks run
  or a reviewer is paid for.
- A declared check that exits non-zero, times out, or cannot find its program
  is evidence. It is recorded and the critic sees it. It can make approval
  inadmissible; it does not stop the cycle.
- A failure that prevents a trustworthy packet (the candidate cannot be
  extracted, the diff cannot be captured, requested supporting content
  cannot be read, the packet exceeds its budget or cannot be persisted and
  re-read intact) stops the cycle before the critic.
- The review workspace is observed before evidence capture and again after
  the critic boundary. An unacceptable or unavailable observation prevents
  approval.

## Route vs lifecycle semantics

A **route** answers: what did the bounded review conclude? There are exactly
four: `APPROVED`, `LOOP`, `BLOCKED`, `ESCALATE`. There is no fifth route.

A **lifecycle state** answers: how far did the operation get, what stopped it,
and what remains? Usage errors, preparation failures, scope decisions,
storage failures, verification failures and cleanup are lifecycle facts. They
are never encoded as new routes and never as `ESCALATE`.

- `APPROVED`: the bounded approval contract held for this intent, these
  claims, this evidence and this critic invocation. It grants no authority to
  merge or land.
- `LOOP`: concrete, repairable findings. It grants no authority to repair or
  to re-review.
- `BLOCKED`: an admissible normal decision could not be reached. Useful
  critic content may still be present.
- `ESCALATE`: a material human-owned decision (architecture, policy, safety
  or specification) belongs to a human or authorized owner. Missing binaries, permission errors, malformed
  input and unsupported options are not escalations.

The route and the persistence of the receipt are separate facts. A receipt
whose persistence failed keeps its route (it may still read `APPROVED`), but
the operation is not actionable until that exact receipt is durably stored
and verifies against its packet.

## Retry and re-review authority

**One admitted critic invocation is one semantic review cycle.** TORTURE never
retries, re-reviews, repairs, merges or deploys on its own.

- **Before the critic is invoked,** no semantic review has happened. A
  correctable operational failure may be fixed and the operation run again
  as the same authorized review, provided the subject, intent, scope and
  reviewer authority are materially unchanged.
- **After the critic is invoked,** another critic call is another review. It
  needs authority from outside TORTURE, whatever the cause: timeout, process
  failure, unusable or invalid judgment, workspace observation failure,
  receipt persistence failure.
- **A changed candidate or changed admitted evidence needs a new review.** An
  earlier receipt does not transfer.
- **Verification never authorizes replay.** A failed verification means the
  artifacts are not a valid handoff; it is not a reason to call the critic
  again.

## Verification and handoff

A persisted receipt becomes a valid TORTURE handoff only after zero-model
verification against its packet succeeds. Verification checks consistency;
it does not repeat the review, authenticate the reviewer, or prove the
candidate correct.

A handoff reports, from structured results and artifacts rather than
inference: the source state requested; base, candidate and candidate tree;
whether the candidate commit was temporary; route and its reason; findings or
blocker; declared check outcomes; omissions and known risks; the reviewer
runtime and whether the critic was invoked; the kernel that produced the
receipt; artifact locations; receipt persistence state; verification state;
and any TORTURE-owned disposable state still present.

A handoff grants no repair, re-review, merge or deploy authority. Those belong
to the surrounding task.

## Cleanup

- Cleanup happens only after verification and handoff, because the review
  subject may still be needed for diagnosis.
- Cleanup acts only on state positively identified as created by TORTURE
  preparation. Location, name or naming pattern alone is not identification.
- Cleanup never touches the source workspace, and never removes packets or
  receipts.
- The kernel never cleans or deletes the review workspace. Cleanup is a
  lifecycle operation outside the kernel.

## Protocol invariants

Every integration must preserve all of these.

1. **I1 Source untouched.** Preparation and review never change the source
   branch, index, HEAD or working files. The reviewed subject is a disposable
   copy.
2. **I2 Exact subject.** A review concerns one exact `(base, candidate)` pair
   and candidate tree. A changed candidate or changed admitted evidence needs
   a new review.
3. **I3 Admitted evidence only.** The packet is the critic's evidence
   boundary. Omissions are disclosed, never silent.
4. **I4 Separate authorities.** Caller obligation and worker claims are
   different authority classes. Worker claims are untrusted and cannot narrow
   the obligation. Provenance of the obligation is declared truthfully.
5. **I5 Separate judgment and admission.** The critic proposes; deterministic
   code decides admissibility and the route.
6. **I6 One invocation, one cycle.** Nothing retries a critic. After
   invocation, another call needs outside authority.
7. **I7 Four routes, no authority.** Routes are review information only.
   Operational state is reported separately from the route.
8. **I8 Durable before actionable.** A route is actionable only once its
   exact receipt is persisted and verified. Persistence failure never causes
   a critic call.
9. **I9 Artifacts outside the subject.** Intent, packets and receipts never
   live inside the review subject.
10. **I10 Knowable invocation state.** A caller can tell from structured
    results, without parsing free-form stderr, how far the operation got,
    why it stopped, and whether the critic was invoked.
11. **I11 Owned cleanup.** Only positively identified TORTURE-owned
    disposable state is removed, and only after verification and handoff.

## Conformance boundaries

The protocol does not claim:

- that the caller selected every relevant fact, or chose the right question;
- that the critic reasoned correctly;
- that reviewer isolation is stronger than what the adapter records;
- structured output after a catastrophic host or process failure;
- immutable storage, transactions or crash recovery.

Known places where the current implementation does not yet meet a protocol
requirement. Each is a defect against this protocol; how to fix it is left to
separate design.

- **Stage 5 ordering.** Some failures that are knowable before checks are
  discovered only after declared checks have run (for example artifact
  location, reviewer admission, prompt and schema availability, supporting
  file resolution).
- **I10.** Whether the critic was invoked cannot always be read from the
  result; a receipt can carry runtime provenance for a call that never
  started. Some expected failures (preparation errors, artifact directory
  creation failures) surface as stack traces. Equivalent invalid inputs
  reach different outcomes depending on the path (a rejected flag, a
  `BLOCKED` result after checks, or silent acceptance).
- **Preparation** is reachable only through the bundled skill script.
- **I11.** No cleanup mechanism exists; prepared subjects are left behind.

## Open owner decisions

These are unresolved. Nothing in this protocol decides them, and no
integration may act as if it had.

### D1 Intent provenance

Three different requests can stand behind one review:

- the originating request that caused the change;
- the current request to review it, which may be a dogfood or check-up
  request rather than a statement of what the change had to do;
- a caller reconstruction, when the originating request is unavailable.

Intent records a provenance label and, optionally, a verbatim caller request,
but it does not say which of these that request is, and the labels do not
distinguish a caller reconstruction from a worker reformulation. Open:
whether a reconstructed obligation is allowed; how it is labelled; and
whether a review of a reconstructed obligation can support an actionable
`APPROVED`.

### D2 Reviewer and policy identity

Today the receipt identifies the reviewer by runtime, version, invocation
flags and the hashes of the effective prompt and output schema. Adapters pass
no model or reasoning-effort setting (GOV-04). Allowing a caller to select a
model or reasoning effort raises a semantic question this protocol leaves
open: whether runtime, model, reasoning effort, prompt and schema each form
part of the reviewer or policy identity that a receipt attests to, and so
whether two receipts that differ in any of them are reviews by the same
reviewer. Changing or documenting a hash does not settle it, and adding
caller selection would also revisit GOV-04.

### D3 TORTURE reviewing TORTURE

Two cases give different evidence:

- a trusted, released TORTURE reviewing a candidate TORTURE;
- a candidate TORTURE reviewing itself, where the kernel, validator and
  verifier under review also produce and check the receipt.

They are not equivalent. Open: what claims each may support, and whether a
self-review can support an actionable route at all. Until decided, a handoff
must identify which kernel produced the receipt and must not present a
self-review as independent.
