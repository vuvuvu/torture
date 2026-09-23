# Recovered governance

Status: recovered from current and historical evidence on 2026-09-21.

This document is an index of decisions TORTURE has already made. It does not
create new product behavior. Current source, schemas, fixtures, and public
contracts remain authoritative for exact behavior.

## Classification

- **Explicit** means an accepted historical record or current public contract
  states the decision directly.
- **Corroborated** means independent historical, implementation, test, schema,
  or documentation evidence agrees, but no single accepted statement was found.
- **Implemented only** means the current repository behaves that way without
  enough evidence to freeze it as governance.
- **Unresolved** means the record deliberately leaves the question open or
  contains evidence that cannot be reconciled without an owner decision.

The historical references below use these pinned checkouts:

- `tmb-core-public@c09b832`, the public predecessor line at TORTURE
  `0.4.0-rc.1`;
- `tmb-core@790c00f`, the private predecessor line after the CONTEST naming
  migration; and
- `torture@3fc1c15`, the current committed `0.1.0` baseline inspected for this
  recovery.

These predecessor checkouts are local archives and are not published with this
repository. The citations are preserved as provenance for the recovery audit; a
reader without access to those archives should treat the summarized decisions
below and the enforced commitments in the current tree as the public record.

## Established commitments

### GOV-01: one bounded cycle, no workflow authority

Classification: **Explicit**.

TORTURE owns one review cycle for one intent, one evidence packet, one fresh
critic invocation, and one receipt. Repair, retry, merge, deployment, approval
reuse, and multi-cycle orchestration belong to the caller. `APPROVED`, `LOOP`,
`BLOCKED`, and `ESCALATE` report review state. No route grants authority to take
the next action, and changed evidence requires a fresh review.

The boundary keeps a receipt tied to one question and prevents a route from
silently becoming workflow permission.

Current enforcement:

- `src/run.ts:275-277,406-415,572-628` composes one cycle and emits one receipt;
- `src/core/derive-route.ts:3-7,26-51` defines the four routes and exit codes;
- `docs/calling-torture.md:165-225` states the caller authority boundary; and
- `docs/trust-model.md:160-168` keeps repair and orchestration outside the kernel.

Provenance:

- `tmb-core-public@c09b832:CHARTER.md:61-114,146-155,174-185`;
- `tmb-core-public@c09b832:docs/adr/ADR-0005-reviewer-completion-and-route-precedence.md:106-109`; and
- `tmb-core-public@c09b832:docs/adr/ADR-0007-persist-or-return-receipts.md:41-53,186-188`.

Coverage gap: no kernel gap found. Correct callers still need to honor the
documented authority boundary.

### GOV-02: exact subject, admitted evidence, and bounded packet

Classification: **Explicit**.

A review is about an exact Git `(base, candidate)` pair, mission, acceptance
criteria, declared checks, selected supporting content, known risks, and stated
omissions. The packet is the critic's evidence boundary. It is canonically
hashed and size-bounded. Evidence outside the packet is not treated as reviewed.
An approval is therefore scoped judgment, not proof of whole-project correctness.

The boundary makes later verification refer to the same subject and bytes the
critic saw. The size limit prevents the kernel from pretending that an
unbounded packet received one coherent review.

Current enforcement:

- `src/core/canonical.ts:3-44` defines canonical form and packet hashing;
- `src/core/packet-schema.ts:143-211` validates shape, subject fields, hashes,
  content bindings, and canonical byte count;
- `src/run.ts:303-370` validates the range, captures evidence, and applies the
  packet budget;
- `src/core/validate-judgment.ts:6-18` binds the judgment to `packetSha256`; and
- `fixtures/check-plan.json:26-36` covers canonicalization, packet tampering,
  content binding, commit binding, budget, and intent parity.

Provenance:

- `tmb-core-public@c09b832:CHARTER.md:19-31,47-59,211-227`;
- `tmb-core-public@c09b832:docs/adr/ADR-0001-tmb-core-is-an-authorized-separate-experiment.md:26-33`; and
- `docs/trust-model.md:48-74`.

Coverage gap: the caller chooses the intent and selected evidence. TORTURE does
not prove that the caller selected every relevant fact.

### GOV-03: separate critic, deterministic validator

Classification: **Explicit**.

The worker does not approve its own change. A fresh critic makes the semantic
judgment from the packet. Deterministic kernel code validates structure,
binding, contradictions, execution facts, and route admissibility. The critic
does not validate its own output and cannot edit reviewed source.

This separation prevents worker narrative or critic confidence from replacing
evidence and deterministic admission rules.

Current enforcement:

- `src/run.ts:453-560` invokes one critic from a scratch directory, then
  validates and derives the route;
- `src/core/validate-judgment.ts:21-103` rejects contradictory route content;
- `schemas/judgment.schema.json` defines the critic output contract;
- `prompts/critic.md` forbids edits and requires packet-hash binding; and
- `fixtures/check-plan.json:5-25,37-40` covers fail-closed judgment rules,
  reviewer invocation, and source invariants.

Provenance:

- `tmb-core-public@c09b832:CHARTER.md:19-45,47-59,146-153`;
- `docs/architecture.md:1-10,83-106`; and
- `docs/trust-model.md:28-46`.

Coverage gap: deterministic validation can establish protocol consistency. It
cannot prove that the critic reasoned correctly.

### GOV-04: model-agnostic, honestly bounded reviewer isolation

Classification: **Explicit**.

Reviewer CLIs sit behind `ReviewerRuntimePort`. Adapters use the installed
runtime's authenticated default and must not pass a model identifier or
reasoning override. They request fresh, non-editing, structured execution and
record the boundary they actually used. `strongIsolationEquivalent: false`
must remain honest unless a stronger boundary is demonstrated.

This avoids coupling the kernel to model availability and prevents a CLI flag
contract from being advertised as operating-system isolation.

Current enforcement:

- `src/ports/reviewer-runtime.ts:9-48` defines the runtime port;
- `src/adapters/reviewer/codex.ts:76-100,152-175` records the Codex boundary and
  invocation flags;
- `src/adapters/reviewer/claude.ts:10-34,119-163` records the Claude boundary
  and invocation flags; and
- `check.ts:326-355` forbids model pins and requires non-editing, hash-bound,
  schema-enforced invocation.

Provenance:

- `tmb-core-public@c09b832:docs/adr/ADR-0002-model-agnostic-reviewer-runtimes.md:10-38,40-51`;
- `tmb-core-public@c09b832:CHARTER.md:118-144`; and
- `docs/trust-model.md:92-104`.

Coverage gap: ambient credential access and network policy are not controlled
by the direct adapters. Fresh and non-editing do not imply stronger process,
filesystem, or network isolation.

### GOV-05: fail closed on missing or contradictory review facts

Classification: **Explicit**.

Approval requires an admitted reviewer, successful process completion, a usable
and valid packet-bound judgment, acceptable workspace observations, no material
findings, no unsupported or ambiguous claims, passing checked evidence, and a
return to `Landing`. Missing, invalid, contradictory, failed, or unobservable
required state cannot become approval.

This rule was adopted after reproduced paths allowed approval despite failed
reviewer execution or incomplete verification.

Current enforcement:

- `src/core/derive-route.ts:26-51` centralizes route precedence;
- `src/core/validate-judgment.ts:36-99` enforces approval and route
  contradictions;
- `src/run.ts:538-560` combines validation, execution, and workspace facts; and
- `fixtures/check-plan.json:5-25,43-47` freezes judgment, cycle, persistence,
  verification, and resolver outcomes.

Provenance:

- `tmb-core-public@c09b832:docs/adr/ADR-0005-reviewer-completion-and-route-precedence.md:21-58,60-73,94-120`;
- `docs/trust-model.md:106-126`; and
- `docs/routes.md:16-27,83-92`.

Coverage gap: fatal defects outside the caught reviewer boundary can still end
the process without a structured receipt. TORTURE does not claim crash-proof
completion.

### GOV-06: caller-prepared workspace, bounded Git observation

Classification: **Explicit**.

The caller supplies a Git-backed review workspace that is clean and checked out
at the declared candidate. TORTURE observes it before evidence collection and
after the critic boundary. It never cleans, checks out, repairs, commits, or
deletes the workspace. Packets and receipts stay outside the reviewed
repository. The observation covers Git-visible cleanliness and candidate
identity at two points only.

The design protects the review subject without turning workspace selection and
lifecycle into kernel responsibilities.

Current enforcement:

- `src/run.ts:303-330,372-404` checks the range, entry state, artifact location,
  and persisted packet;
- `src/run.ts:542-560` performs the exit observation; and
- `docs/trust-model.md:76-90` states the exact observation limit.

Provenance:

- `tmb-core-public@c09b832:docs/adr/ADR-0006-prepared-review-workspace.md:18-53,64-76,104-133`.

Coverage gap: the checks are not continuous monitoring and do not cover ignored
files, transient restored changes, or actor attribution.

### GOV-07: receipt authority, write-once persistence, and recovery boundary

Classification: **Explicit**.

The packet records what was presented. The receipt records the bounded review.
Artifacts are created write-once. After constructing a complete receipt,
TORTURE must either persist it or return that exact value as `unpersisted`.
Persistence failure does not rewrite the review route or authorize critic
replay. An unpersisted receipt is operationally non-actionable until the same
value is persisted and verifies against its packet.

This separates review judgment from storage state without discarding paid
review work or inventing a recovery subsystem.

Current enforcement:

- `src/adapters/fs-artifact-store.ts:8-46` uses exclusive `wx` creation;
- `src/ports/artifact-store.ts:3-22` makes write-once storage and packet
  read-back part of the port contract;
- `src/run.ts:88-143,572-628` preserves receipt identity and distinguishes
  persisted from unpersisted outcomes; and
- `check.ts:337-346` plus `fixtures/check-plan.json:40,45-46` enforce exclusive
  creation, port-owned read-back, persist-or-return, zero replay, and
  verification.

Provenance:

- `tmb-core-public@c09b832:docs/adr/ADR-0007-persist-or-return-receipts.md:18-58,69-86,112-145`;
- `docs/trust-model.md:130-150`; and
- `docs/routes.md:7-14`.

Coverage gap: successful writes are not a promise of transactions, `fsync`,
crash recovery, or permanent retention.

### GOV-08: zero-model verification is consistency checking, not authentication

Classification: **Explicit**.

`torture verify` revalidates supported packet and receipt shapes, subject and
evidence bindings, current judgment rules, and route derivation without a model
call or access to the reviewed repository. Receipt versions have explicit
structural interpretations. Unknown versions fail. Verification does not
authenticate the reviewer, prove recorded events occurred, or repeat semantic
review.

Versioned interpretation avoids inventing facts that older receipts never
recorded while keeping rule disagreement visible.

Current enforcement:

- `src/verify.ts:50-220` re-derives packet, subject, evidence, judgment, and
  route consistency;
- `src/core/receipt-schema.ts:221-252` admits receipt versions `1.0` through
  `1.3` and rejects unknown versions; and
- `src/cli.ts:26-34,134-163` exposes zero-model verification and its exit code.

Provenance:

- `tmb-core-public@c09b832:docs/adr/ADR-0004-versioned-receipt-verification.md:21-43,45-59,80-103`;
- `docs/trust-model.md:152-158`; and
- `src/verify.ts:50-52`.

Coverage gap: no separate validation-policy version exists. Historical evidence
deferred it until a real rule migration demonstrates the need.

### GOV-09: deterministic core behind ports

Classification: **Explicit**.

The core owns deterministic review rules and the interfaces for evidence
snapshots, reviewer runtimes, and artifact storage. Adapters perform Git,
process, and filesystem work. Git is the current evidence adapter, not the
definition of evidence. Refactoring may change files and helpers, but it must
preserve the dependency direction and the three capability boundaries.

The boundary keeps review policy testable without live models or infrastructure
and stops adapter details from becoming policy.

Current enforcement:

- `src/ports/` defines the three capability interfaces;
- `docs/architecture.md:37-74` records core, port, and adapter ownership; and
- `check.ts:281-323,356-375` forbids core access to filesystem, process,
  network, adapter, and CLI modules, including nested files.

Provenance:

- `tmb-core-public@c09b832:CHARTER.md:118-134`; and
- `tmb-core-public@c09b832:docs/adr/ADR-0002-model-agnostic-reviewer-runtimes.md:24-38`.

Coverage gap: a non-Git snapshot adapter would need an equivalent prepared-state
contract. History did not settle that contract in advance.

### GOV-10: compatibility is explicit, versioned, and bounded

Classification: **Explicit**.

The kernel is a behavioral extraction, not a compatible rewrite of the older
TrustMeBro product. Old workflow machinery is not inherited by lineage alone.
Within TORTURE's own artifact family, receipt-version compatibility is explicit:
new fields whose meaning cannot be derived from older versions require a schema
bump and coordinated producer, verifier, fixture, and documentation changes.
The current package publicly supports Node 24 and 26.

This prevents historical machinery from returning through cleanup work and
prevents schema meaning from changing silently.

Current enforcement:

- `src/core/receipt-schema.ts:227-252` enforces package type and supported
  versions;
- `src/verify.ts:123-218` keeps modern and legacy route interpretation explicit;
- `package.json` declares supported Node lines; and
- `scripts/installed-package-check.ts` tests the packed consumer artifact.

Provenance:

- `tmb-core-public@c09b832:docs/adr/ADR-0001-tmb-core-is-an-authorized-separate-experiment.md:19-42`;
- `tmb-core-public@c09b832:docs/adr/ADR-0004-versioned-receipt-verification.md:31-40,97-103`; and
- `tmb-core-public@c09b832:CHARTER.md:229-246`.

Coverage gap: the record makes no compatibility promise for old TrustMeBro CLI,
workflow, or artifact shapes beyond the receipt versions the current verifier
explicitly accepts.

## Permanent enforcement map

| Commitment | Source/runtime | Schema or fixture | Public contract | Gap |
| --- | --- | --- | --- | --- |
| One cycle and caller authority | `src/run.ts`, `derive-route.ts` | Cycle and route fixtures | `calling-torture.md`, `trust-model.md` | Caller compliance is outside kernel control |
| Exact evidence and packet binding | Packet construction and validation | Packet, canonical, budget, and intent fixtures | `trust-model.md` | Selection completeness is not proven |
| Critic/validator separation | Runtime port, validator, route derivation | Judgment and reviewer fixtures | `architecture.md`, `trust-model.md` | Semantic correctness is not proven |
| Model-agnostic, non-editing critic | Reviewer adapters | Source invariant and invocation fixture | `trust-model.md` | No strong isolation guarantee |
| Fail-closed routing | `derive-route.ts`, `validate-judgment.ts` | Judgment and cycle fixtures | `routes.md` | No crash-proof receipt guarantee |
| Prepared workspace | `run.ts`, Git adapter | Git and cycle scenarios | `calling-torture.md`, `trust-model.md` | Two-point Git observation only |
| Write-once receipt persistence | Artifact store and `run.ts` | Source invariant, store cycle, concurrency test | `routes.md`, `trust-model.md` | No transaction or crash recovery |
| Zero-model verification | `verify.ts`, receipt validator | Verify scenario and receipt corpus | CLI help, `trust-model.md` | Consistency, not authentication |
| Core/ports/adapters boundary | Ports and composition | Recursive core-purity invariant | `architecture.md` | Non-Git state contract remains open |
| Versioned compatibility | Receipt validator and verifier | Legacy/current receipt cases, installed consumer | Package engines and CLI | No broad v1 compatibility |

## Deliberately excluded from governance

These are **Implemented only** and may change without a governance decision as
long as the commitments above still hold:

- automatic reviewer preference currently tries Codex before Claude;
- exact timeout, output-limit, and packet-budget default values;
- run-directory naming and receipt filename truncation;
- helper names, function boundaries, and file layout inside the owned layers;
- exact diagnostic wording where schemas or public machine contracts do not
  freeze it; and
- the current method used to summarize runtime usage.

The predecessor's TypeScript ESM, erasable-syntax, and no-runtime-dependency
choice is an **Explicit** implementation decision in
`tmb-core-public@c09b832:docs/adr/ADR-0003-typescript-erasable-no-build.md`.
It remains relevant to the current package and release gate, but this recovered
kernel layer does not turn folder layout, helper structure, or build mechanics
into behavioral governance.

The following historical material is also excluded:

- proposed positioning and agent-guided-review plans;
- archived reports and session handoffs;
- run manifests, aliases, coverage ledgers, approval reuse, worker briefs,
  monitors, bundled orchestration, and other removed v1 machinery; and
- naming migrations by themselves. Product names changed from TrustMeBro to
  tmb-core to CONTEST to TORTURE, but a rename is not evidence of a new kernel
  guarantee.

## Unresolved questions

No unresolved question blocks the recovered layer above. History deliberately
left these owner decisions open:

1. **Approval or claim reuse.** Historical evidence does not settle identity,
   invalidation, composition, or cumulative-review triggers. The current kernel
   performs whole-cycle review only. Reuse could reduce review cost, but it could
   also transfer approval across changed evidence. No reuse should be inferred
   without a separate decision.
2. **Prepared state for non-Git evidence adapters.** The port permits another
   evidence source, but the accepted entry and exit contract is Git-specific.
   A new adapter needs an equivalent observable-state decision before it can
   support approval.
3. **Stronger durability.** Current persistence is write-once and verified at
   the application level. Transactions, `fsync`, crash recovery, and permanent
   retention were explicitly not promised. A concrete consumer requiring one
   of them needs a new decision.
4. **Separate validation-policy versioning.** Receipt schema versions exist,
   but the installed kernel revalidates judgments under current rules. History
   deferred a second policy-version system until an actual rule migration shows
   why schema versioning is insufficient.

These questions require owner input only when work proposes crossing the
current boundary. They are not missing implementation tasks.

## Historical conflicts and evolution

- ADR-0001 described two durable artifacts per attempt. Later accepted behavior
  introduced `--prepare-only`, which intentionally writes a packet without a
  critic or receipt. Current source and public contracts govern this narrower
  exception.
- The private predecessor recorded the CONTEST name at
  `tmb-core@790c00f:docs/adr/ADR-0008-contest-naming-migration.md`. The current
  repository and public package use TORTURE. This is a naming-lineage change,
  not a kernel behavior conflict.
- No accepted historical kernel rule was found that conflicts with current
  TORTURE behavior at `3fc1c15`.

## Recovery baseline and verification

The current checkout was `main` at `3fc1c157ff40fd5cee37b614fd58111976c84ce8`
before this document was added. Pre-existing uncommitted work was preserved:

- modified `README.md`;
- modified `src/ports/snapshot-reader.ts`; and
- untracked `docs/walkthrough.md`.

`npm run check` passed after baseline inspection: strict type checking, all
`43/43` deterministic checks, and the offline packed-package consumer scenario.
The command made no additional tracked changes. `git diff --check` passed, and
the focused artifact-store concurrency check produced exactly one winner in all
`20/20` rounds.
