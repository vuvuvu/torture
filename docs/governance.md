# Governance

This page describes TORTURE 0.4.0-rc.1.

TORTURE makes a small set of product guarantees. This document states each
guarantee, what enforces it in this repository, and where its boundary lies.
The referenced source files, schemas, fixtures, and documents are part of this
repository and are authoritative for exact behavior; this document does not
create new behavior.

Where a guarantee is deliberately limited, the limitation is stated with it.
Nothing beyond the listed enforcement is promised.

The [integration protocol](integration-protocol.md) is the normative baseline
for every integration: actors, lifecycle, retry authority and invariants, from
preparation to cleanup. It distinguishes requirements from what the commands
enforce and states what callers must establish separately. This document
describes the guarantees of this repository.

## Guarantees

### GOV-01: one bounded cycle, no workflow authority

TORTURE owns one review cycle for one intent, one evidence packet, one fresh
critic invocation, and one receipt. Repair, retry, merge, deployment, approval
reuse, and multi-cycle orchestration belong to the caller. `APPROVED`, `LOOP`,
`BLOCKED`, and `ESCALATE` report review state. No route grants authority to
take the next action, and changed evidence requires a fresh review.

The boundary keeps a receipt tied to one question and prevents a route from
silently becoming workflow permission.

Enforced by:

- `src/run.ts` composes one cycle and emits one receipt;
- `src/core/derive-route.ts` defines the four routes and their exit codes;
- `docs/calling-torture.md` states the caller authority boundary; and
- `docs/trust-model.md` keeps repair and orchestration outside the kernel.

Boundary: the kernel enforces one cycle. Honoring the documented authority
boundary after a review is the caller's responsibility.

### GOV-02: exact subject, admitted evidence, and bounded packet

A review is about an exact Git `(base, candidate)` pair, the caller
obligation (mission and acceptance criteria) with its declared provenance, the
worker claims under test, declared checks, selected supporting content, known
risks, and stated omissions. The packet is the critic's evidence boundary. It is canonically
hashed and size-bounded. Evidence outside the packet is not treated as
reviewed. An approval is therefore scoped judgment, not proof of
whole-project correctness.

The boundary makes later verification refer to the same subject and bytes the
critic saw. The size limit prevents the kernel from pretending that an
unbounded packet received one coherent review.

Enforced by:

- `src/core/canonical.ts` defines canonical form and packet hashing;
- `src/core/packet-schema.ts` validates shape, subject fields, hashes,
  content bindings, and the canonical byte count;
- `src/run.ts` validates the range, captures evidence, and applies the packet
  budget;
- `src/core/validate-judgment.ts` binds the judgment to `packetSha256`; and
- `fixtures/check-plan.json` covers canonicalization, packet tampering,
  content binding, commit binding, budget, and intent parity.

Boundary: the caller chooses the intent and selected evidence. TORTURE does
not prove that the caller selected every relevant fact.

### GOV-03: separate critic, deterministic validator

The worker does not approve its own change. A fresh critic makes the semantic
judgment from the packet. Deterministic kernel code validates structure,
binding, contradictions, execution facts, and route admissibility. The critic
does not validate its own output. Reviewer adapters request non-editing
execution, and a Git-visible mutation observed across the critic boundary
prevents approval; this is not an OS-level guarantee that the process cannot
write elsewhere.

This separation prevents worker narrative or critic confidence from replacing
evidence and deterministic admission rules.

Enforced by:

- `src/run.ts` invokes one critic from a scratch directory, then validates and
  derives the route;
- `src/core/validate-judgment.ts` rejects contradictory route content;
- `src/core/obligations.ts` lists the verdicts a packet needs, for both the
  critic and the validator;
- `schemas/judgment.schema.json` defines the critic output contract. The
  adapters ask the reviewer CLIs to enforce it. The kernel validator
  independently checks the fields its admission rules read. The schema
  rejects unknown keys; the kernel validator does not, including when
  verifying earlier receipts. The judgment-schema parity check records
  this difference. The schema bounds a verdict `index` at the largest safe
  integer, the range the validator already required;
- `prompts/critic.md` forbids edits and requires packet-hash binding; and
- `fixtures/check-plan.json` covers fail-closed judgment rules, reviewer
  invocation, and source invariants.

Boundary: deterministic validation can establish protocol consistency. It
cannot prove that the critic reasoned correctly, or that a finding's
example values or suggested tests are true. Contradictions decidable from
recorded facts (a failed declared check, an unmet obligation) block
approval; a contradiction between a finding's text and recorded output is
not detected, and the result's authority statement says so.

### GOV-04: model-agnostic, honestly bounded reviewer isolation

Reviewer CLIs sit behind `ReviewerRuntimePort`. TORTURE must not choose,
default or hardcode a critic model or reasoning effort. An adapter may forward
one the caller selected explicitly, unchanged, and must refuse a selection it
knows the runtime would reject or replace. It never falls back to another
value. Without a selection it passes neither setting, and the selected CLI's
defaults and any other configuration it reads determine both. Adapters skip
the reviewer CLI's user configuration files (Claude `--restricted`, Codex
`--ignore-user-config`).

A receipt records the request and the runtime's own report separately. A
requested value is never recorded as the one used, and a missing report is
recorded as unknown. For the bundled runtimes, verification refuses a request
that contradicts the recorded invocation flags. A runtime's report is not attestation of the model that
answered.

A runtime that explicitly reports it is logged out is not
admitted; unknown auth status can still be admitted. Adapters request fresh,
non-editing, structured execution and
record the boundary they actually used. `strongIsolationEquivalent: false`
must remain honest unless a stronger boundary is demonstrated.

This avoids coupling the kernel to model availability and prevents a CLI flag
contract from being advertised as operating-system isolation.

The caller selects the reviewer runtime for every live review. A live
review does not discover, prefer, choose or substitute one: it probes only
the runtime named, refuses it when it is not admitted, and invokes only that
runtime. A caller layer such as the bundled skill may discover what is
installed, for example with the read-only `torture doctor`, which reports
every bundled runtime and selects none, and then passes its choice
explicitly.

A bundled adapter launches only the executable its probe admitted, and
launches nothing if that file has changed since.

Enforced by:

- `src/ports/reviewer-runtime.ts` defines the runtime port;
- `src/cli.ts` refuses a live `run` without `--reviewer`, and `src/run.ts`
  refuses a live cycle without a selection and an admitted runtime other
  than the one selected;
- `src/adapters/reviewer/resolve.ts` resolves by name only;
- `tests/protocol-conformance.ts` V1 and V2 prove the selection boundary;
- `src/adapters/reviewer/codex.ts` and `src/adapters/reviewer/claude.ts`
  record each runtime's boundary and invocation flags;
- `check.ts` forbids a model name anywhere in `src`, keeps the runtimes' model
  and effort flags inside the two adapters, and requires non-editing,
  hash-bound, schema-enforced invocation;
- `tests/critic-configuration.ts` pins the invocations with and without a
  selection, the refusals, and the separation of requested and reported values; and
- `tests/reviewer-executable-pin.ts` swaps the executable after admission for
  both adapters and requires that the swapped file never runs.

Boundary: the executable check compares file metadata, does not follow a
wrapper script to the program it starts, and does not stop a same-user process
from swapping the file at the last moment (see the
[trust model](trust-model.md#reviewer-boundary)). Ambient credential access and
network policy are not controlled by the direct adapters. Fresh and
non-editing do not imply stronger process, filesystem, or network isolation.

### GOV-05: fail closed on missing or contradictory review facts

Approval requires an admitted reviewer, successful process completion, a
usable and valid packet-bound judgment, acceptable workspace observations, no
material findings, no unsupported or ambiguous claims, no checked-evidence
entry or obligation verdict other than `PASS`, no failed or timed-out
declared check, and a judgment whose `criticRouting.returnTo` is `Landing`.
That last field is checked for consistency only; a route grants no landing
authority. The critic's `evidenceChecked` list may be empty: each criterion
and claim needs a `PASS` verdict citing evidence, but no minimum number of
`evidenceChecked` entries is enforced. Missing, invalid, contradictory, failed,
or unobservable required state cannot become approval.

A declared check, critic probe or critic launch that ends, times out or is
cancelled leaves nothing running in the process group TORTURE started for it.
If that cannot be confirmed, the run fails. When a stop request reaches
TORTURE's process group while a check runs, no further check and no critic
starts.

Enforced by:

- `src/core/derive-route.ts` centralizes route precedence;
- `src/core/validate-judgment.ts` enforces approval and route contradictions;
- `src/run.ts` combines validation, execution, and workspace facts;
- `src/adapters/contained-process.ts` and its helper run each command in a
  group of its own and end that group;
- `tests/process-containment.ts` leaves processes behind after a normal exit, a
  timeout and a cancellation, and requires them gone and the critic not
  launched; and
- `fixtures/check-plan.json` freezes judgment, cycle, persistence,
  verification, and resolver outcomes.

Boundary: fatal defects outside the caught reviewer boundary can still end the
process without a structured receipt. TORTURE does not claim crash-proof
completion. Ending a process group is cleanup, not a sandbox: a process that
moves to another group or session is not stopped (see the
[trust model](trust-model.md#what-torture-stops-when-a-command-ends)).

### GOV-06: caller-prepared workspace, bounded Git observation

The caller supplies a Git-backed review workspace that is clean and checked
out at the declared candidate. TORTURE observes it before evidence collection,
again after evidence capture on a live review, and after the critic boundary.
A change found at the second observation happened while declared checks ran
or the packet was persisted: the run stops before the critic as the
operational failure `evidence-time-source-mutation`, with no route and no
receipt. A change found at the third is recorded as the route reason
`critic-time-source-mutation`. Both names bound a time window and attribute
no actor. It never cleans, checks out, repairs, commits, or deletes the
workspace. Packets and receipts stay outside the reviewed repository. The
observation covers Git-visible cleanliness and candidate identity at those
points only.

Receipts written by kernels up to 0.2.0-rc.12 used two observations, so a
`critic-time-source-mutation` they record covers the wider window from entry
to exit, declared checks included. They verify unchanged; `kernelVersion` in
the receipt tells the two apart.

Normal skill use prepares that review workspace as a temporary repository.
The user's source workspace may be dirty; the skill may commit its reproduced
state only in the temporary repository. The kernel's clean-workspace gate
does not impose a clean-source precondition.

The design protects the review subject without turning workspace selection and
lifecycle into kernel responsibilities.

Enforced by:

- `src/run.ts` checks the range, entry state, artifact location, and persisted
  packet, and performs the pre-critic and exit observations; and
- `docs/trust-model.md` states the exact observation limit.

Boundary: the checks are not continuous monitoring and do not cover ignored
files, transient restored changes, or actor attribution.

### GOV-07: receipt authority, create-only persistence, and persist-or-return

The packet records what was presented. The receipt records the bounded
review. TORTURE uses exclusive create-only writes and refuses to overwrite an
existing artifact path. After constructing a complete receipt, TORTURE must
either persist it or return that exact value as
`unpersisted`. Persistence failure does not rewrite the review route or
authorize critic replay. An unpersisted receipt is operationally
non-actionable until the same value is persisted and verifies against its
packet.

This separates review judgment from storage state without discarding
completed review work or inventing a recovery subsystem.

Enforced by:

- `src/adapters/fs-artifact-store.ts` uses exclusive `wx` creation;
- `src/ports/artifact-store.ts` makes exclusive-create storage and packet
  read-back part of the port contract;
- `src/run.ts` preserves receipt identity and distinguishes persisted from
  unpersisted outcomes; and
- `check.ts` plus `fixtures/check-plan.json` enforce exclusive creation,
  port-owned read-back, persist-or-return, zero replay, and verification.

Boundary: successful writes are not immutable storage and do not promise
protection from another process modifying or deleting an artifact. TORTURE also
does not promise transactions, `fsync`, crash recovery, or permanent retention.
Run directories in the default root are kept until something outside TORTURE
removes them; TORTURE neither prunes nor lists them.

### GOV-08: zero-model verification is consistency checking, not authentication

`torture verify` revalidates supported packet and receipt shapes, subject and
evidence bindings, current judgment rules, and route derivation without a
model call or access to the reviewed repository. Receipt versions have
explicit structural interpretations. Unknown versions fail. Verification does
not authenticate the reviewer, prove recorded events occurred, or repeat
semantic review.

Versioned interpretation avoids inventing facts that older receipts never
recorded while keeping rule disagreement visible.

For a recorded judgment, verification binds the validity flag and the ordered
rule ids of the recorded violations. Violation `detail` text is diagnostic
wording and is not compared, so rewording a message never makes an older
receipt look altered. The rule for changing judgment rules is that a new or
stricter rule applies only to packets or receipts of a version created after
it. Two rules are gated that way in code today: obligation coverage applies
only to packets 1.1 and 1.2, and the source citation a snapshot `PASS` needs
applies only to packet 1.2. For the rest this is a convention, guarded by the frozen
receipt sample and not by a gate on each rule, so it holds for the kernels
that sample covers and is not proven for every earlier receipt.

Enforced by:

- `src/verify.ts` re-derives packet, subject, evidence, judgment, and route
  consistency, and refuses a receipt and packet version no kernel paired;
- `src/core/recorded-output.ts` compares the judgment with the reviewer output
  the receipt records, as far as that output was kept;
- `src/adapters/fs-artifact-store.ts` compares a receipt and packet with the
  names the store gave their files;
- `tests/forged-approval.ts` alters receipts and packets and pins which
  forgeries are refused and which still verify;
- `src/core/receipt-schema.ts` admits supported receipt versions and rejects
  unknown versions; and
- `src/cli.ts` exposes zero-model verification and its exit code; and
- `check.ts` verifies the frozen receipts in `fixtures/receipt-compat/`,
  written by earlier kernels, and requires every judgment rule id to be
  recorded by one of them.

Boundary: no separate validation-policy version exists. Verification checks
consistency under current rules, and version gating keeps those rules from
changing the outcome for existing receipts; the frozen receipts detect a
breach only for the judgments they contain. Verification is not an
authenticity proof: someone who can write to a run directory can rebuild
artifacts that agree with each other.

The comparisons above are not judgment rules and are not gated to a new
version. Each states something every kernel in this repository's history that
wrote such a receipt already did, so a receipt that breaks one was changed
after it was written. There is one exception: a judgment whose output repeats
a JSON key with another value past the kept bytes, described in the
[trust model](trust-model.md#verification).

### GOV-09: deterministic core behind ports

The core owns deterministic review rules and the interfaces for evidence
snapshots, reviewer runtimes, and artifact storage. Adapters perform Git,
process, and filesystem work. Git is the current evidence adapter, not the
definition of evidence. Refactoring may change files and helpers, but it must
preserve the dependency direction and the three capability boundaries.

The boundary keeps review policy testable without live models or
infrastructure and stops adapter details from becoming policy.

Enforced by:

- `src/ports/` defines the three capability interfaces;
- `docs/architecture.md` records core, port, and adapter ownership; and
- `check.ts` forbids core access to filesystem, process, network, adapter,
  and CLI modules, including nested files.

Boundary: a non-Git snapshot adapter would need an equivalent prepared-state
contract. No such contract exists yet.

### GOV-10: compatibility is explicit, versioned, and bounded

Within TORTURE's own artifact family, receipt-version compatibility is
explicit: new fields whose meaning cannot be derived from older versions
require a schema bump and coordinated producer, verifier, fixture, and
documentation changes. Compatibility with external or older tooling is not
inherited and not promised beyond the receipt versions the current verifier
explicitly accepts. The current package publicly supports Node 22
(22.19 or newer), 24 and 26.

This prevents schema meaning from changing silently and keeps compatibility
claims testable.

Enforced by:

- `src/core/receipt-schema.ts` enforces package type and supported versions;
- `src/verify.ts` keeps modern and legacy route interpretation explicit;
- `package.json` declares supported Node lines; and
- `scripts/installed-package-check.ts` tests the packed consumer artifact.

Boundary: no broad backward-compatibility promise exists beyond the receipt
versions the verifier explicitly accepts.

## Enforcement map

| Guarantee | Source/runtime | Schema or fixture | Public contract | Boundary |
| --- | --- | --- | --- | --- |
| One cycle and caller authority | `src/run.ts`, `derive-route.ts` | Cycle and route fixtures | `calling-torture.md`, `trust-model.md` | Caller compliance is outside kernel control |
| Exact evidence and packet binding | Packet construction and validation | Packet, canonical, budget, and intent fixtures | `trust-model.md` | Selection completeness is not proven |
| Critic/validator separation | Runtime port, validator, route derivation | Judgment and reviewer fixtures | `architecture.md`, `trust-model.md` | Semantic correctness is not proven |
| Model-agnostic, non-editing critic | Reviewer adapters | Source invariant and invocation fixture | `trust-model.md` | No strong isolation guarantee |
| Fail-closed routing | `derive-route.ts`, `validate-judgment.ts` | Judgment and cycle fixtures | `routes.md` | No crash-proof receipt guarantee |
| Prepared workspace | `run.ts`, Git adapter | Git and cycle scenarios | `calling-torture.md`, `trust-model.md` | Entry, pre-critic and exit observations for a live review; no continuous monitoring |
| Create-only receipt persistence | Artifact store and `run.ts` | Source invariant, store cycle, concurrency test | `routes.md`, `trust-model.md` | Overwrite guard only; no immutable storage, transaction, or crash recovery |
| Zero-model verification | `verify.ts`, receipt validator | Verify scenario and receipt corpus | CLI help, `trust-model.md` | Consistency, not authentication |
| Core/ports/adapters boundary | Ports and composition | Recursive core-purity invariant | `architecture.md` | The supported evidence adapter is Git |
| Versioned compatibility | Receipt validator and verifier | Legacy/current receipt cases, installed consumer | Package engines and CLI | No broad v1 compatibility |

## Deliberate non-goals

These are implementation details, not guarantees. They may change without a
governance decision as long as the guarantees above still hold:

- exact timeout, output-limit, and packet-budget default values;
- run-directory naming and receipt filename truncation;
- helper names, function boundaries, and file layout inside the owned layers;
- exact diagnostic wording where schemas or public machine contracts do not
  freeze it; and
- the current method used to summarize runtime usage.

TORTURE is implemented in erasable-syntax TypeScript ESM with no runtime
dependencies. That choice is an implementation decision, not a guarantee:
folder layout, helper structure, and build mechanics are not part of the
product contract.

## Open questions

These are deliberately open owner decisions. They are boundaries, not missing
work. Crossing one requires a new decision.

1. **Approval or claim reuse.** The kernel performs whole-cycle review only.
   Reusing an approval across claims — identity, invalidation, composition, or
   cumulative-review triggers — is not decided. Reuse could reduce review
   cost, but it could also transfer approval across changed evidence. No
   reuse should be inferred without a separate decision.
2. **Prepared state for non-Git evidence adapters.** The evidence port permits
   another evidence source, but the accepted entry and exit contract is
   Git-specific. A new adapter needs an equivalent observable-state decision
   before it can support approval.
3. **Stronger durability.** Persistence uses exclusive create-only writes and
   is re-verified at the application level. It does not make files immutable.
   Transactions, `fsync`, crash recovery, and permanent
   retention are explicitly not promised. A concrete consumer requiring one
   of them needs a new decision.
4. **Separate validation-policy versioning.** Receipt schema versions exist,
   and new or stricter judgment rules are gated to newer artifact versions,
   so the installed kernel's current rules re-derive older receipts. There
   is no separate policy version. Applying a new rule to an existing artifact
   version would require a separate compatibility decision.

5. **A trust anchor for receipts.** Verification compares artifacts only with
   each other. Showing who wrote a receipt needs something the writer of the
   run directory does not control, such as a signature with a key held
   elsewhere, or a receipt digest recorded in another system. Key handling,
   who may sign and what an unsigned receipt then means are not decided.

The integration protocol records further open owner decisions: intent
provenance, reviewer and policy identity, and TORTURE reviewing TORTURE
([D1 to D3](integration-protocol.md#open-owner-decisions)).
