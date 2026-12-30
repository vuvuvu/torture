# Architecture

This page describes TORTURE 0.4.0-rc.1.

TORTURE implements one bounded review cycle for one Git change, one mission, and one evidence set.

The public product includes the bundled `skills/torture` directory. In normal use a coding agent follows that skill and runs one command, `torture review`, which prepares an isolated temporary review repository, runs the review cycle on it, verifies the result and removes the repository. The stages it composes (`prepare-subject`, `run`, `verify`, `handoff`, `cleanup-subject`) remain public commands for harness authors. The source workspace may contain uncommitted work. The kernel observes the clean review repository, not the user's active source worktree.

The kernel design separates three different jobs:

- a **caller** defines what is being reviewed;
- a **critic** makes the substantive review judgment;
- deterministic **kernel code** decides whether that judgment is admissible and records the result.

The worker that produced the change is not the component that approves it.

## Review cycle

A normal run follows this sequence:

```text
intent
  │
  ▼
validate intent
  │
  ▼
observe review workspace
  │
  ▼
preflight artifact placement and admit the selected reviewer, prompt and schema
  │
  ▼
read exact Git subject + run declared checks
  │
  ▼
build and persist packet
  │
  ▼
invoke one fresh non-editing critic
  │
  ▼
observe workspace again
  │
  ▼
validate judgment deterministically
  │
  ▼
derive route
  │
  ▼
build and persist receipt
```

A `--prepare-only` run stops after the packet is written and validated from disk.
It skips reviewer, prompt and schema admission; it still runs declared checks.

## Core

`src/core/` contains the deterministic review rules.

Its responsibilities include:

- intent validation;
- canonical representation and hashing;
- packet construction and validation;
- judgment validation;
- route derivation;
- receipt construction and receipt-schema handling;
- review-budget rules.

The core does not invoke Git, spawn reviewer CLIs, write files, or implement workflow repair loops.

## Ports

`src/ports/` defines interfaces owned by the kernel for capabilities that live outside the pure core.

Current ports cover:

- evidence snapshots;
- reviewer runtimes;
- artifact persistence.

This keeps the review rules separate from particular infrastructure.

## Adapters

`src/adapters/` implements the current external capabilities.

### Git snapshot reader

The current evidence adapter binds a review to an exact `base` and `candidate` commit pair.

Source evidence is read from Git objects rather than inferred from a worker summary.

### Declared check runner

Each check from the intent is executed against its own fresh extraction and private index, so filesystem mutations within one check's extraction do not carry into later check extractions. This is execution-state separation, not an OS sandbox; a check can still modify shared host state accessible to its user. Their command, completion state, bounded output, and commit binding become packet evidence. A check's output goes to files in its root rather than to memory, so output size never changes how the check is recorded; the cost is that a runaway check can fill the disk until its timeout fires (see the [walkthrough](walkthrough.md#stage-3--declared-checks-in-a-clean-extraction)).

### Reviewer runtimes

Reviewer adapters currently support installed Codex and Claude CLIs. The caller names the runtime for each live review (`--reviewer`); TORTURE does not pick one.

TORTURE does not select or attest a model or effort level. It forwards a caller's explicit selection unchanged; without one, the selected CLI's defaults and any configuration it still reads determine them (see [reviewer setup](reviewer-setup.md#model-and-effort)). The receipt records runtime provenance, with the requested settings apart from those the runtime reported. An explicitly logged-out runtime is not admitted; an unrecognized auth state may still be admitted and fail at invocation.

Reviewer invocations are fresh and configured as non-editing. The exact trust boundary is documented in [trust-model.md](trust-model.md).

### Evidence capture

`src/adapters/fs-evidence-capture.ts` keeps the raw output of each check and of the critic call in one directory per `run` or `review` cycle, before it is decoded, admitted or judged. It is separate from the packet and receipt: nothing in it is hashed into them or given to the critic, and a write that fails is reported in `evidenceCapture`, not thrown. The [review guide](high-level-review.md#what-is-captured) lists the files and limits.

### Artifact store

The filesystem artifact store uses exclusive create-only writes for packets and receipts, refusing to overwrite an existing artifact path. This is an application-level persistence rule, not immutable filesystem storage. Without `--out`, run directories go under the durable default root (`$TORTURE_HOME/runs`, else `~/.torture/runs`), never the working directory. Directories the store creates are owner-only and artifacts are written owner-only.

## Composition

`src/run.ts` composes one full cycle.

It coordinates:

1. intent and configuration validation;
2. workspace observation;
3. preflight, before any declared check runs: artifact placement, and for a live review reviewer admission and the critic prompt and schema;
4. evidence collection, including declared checks;
5. packet persistence;
6. one reviewer invocation, using the preflight state;
7. post-review workspace observation;
8. judgment validation;
9. route derivation;
10. receipt persistence.

It does not repair a failed candidate and it does not automatically start another cycle.

## CLI

`src/cli.ts` exposes seven public operations:

```text
torture review
torture doctor
torture prepare-subject
torture run
torture verify
torture handoff
torture cleanup-subject
```

`review` is the high-level command the bundled skill uses. Its logic is `src/review.ts`, with argument handling and rendering in `src/review-cli.ts`. It composes the six commands below into one bounded lifecycle with an explicit scope gate, adds no review rule of its own, and reports a route only when the persisted packet and receipt verified and the handoff matched them (see [high-level review](high-level-review.md)).

`doctor` is an optional, read-only readiness report on the environment it runs in. Its logic is `src/doctor.ts`. It is not a lifecycle stage and has no review semantics: it reads no intent or repository, writes nothing, derives no route and invokes no critic. It probes every bundled reviewer runtime, or only the one named, through the same by-name resolution `run` uses, lists which are installed and which are admitted, and selects none; `run` admits the selected runtime again.

`prepare-subject` creates the disposable review repository outside the source, with a positive ownership record. Its logic is `src/prepare-subject.ts`, which the bundled skill script also runs. It is not part of the review cycle: it derives no route and the kernel does not read its result.

`run` executes or prepares one review cycle.

`verify` re-derives supported receipt invariants from stored artifacts without another critic call and without needing access to the reviewed repository.

`handoff` is caller-side: it binds the preparation result, the caller's declared scope disposition, the run result and the persisted packet and receipt into one command result, using the verifier on the receipt. Its logic is `src/handoff.ts`. It writes nothing, invokes no critic, never changes the receipt's route and grants no authority. The caller still produces the protocol's handoff.

`cleanup-subject` is caller-side disposal of a prepared subject. Its logic is `src/cleanup-subject.ts`. It consumes the complete `prepare-subject` result, read from a JSON file, whose ownership record is the disposal identity, and removes the subject only when that ownership is positively established, refusing otherwise without removing anything. It reads no review state, invokes no critic, derives no route and grants no authority. Its checks are not atomic against a same-user process swapping paths while it runs.

## Evidence packet

`packet.json` is the critic's review input.

It contains the review mission and criteria together with evidence derived from the selected subject, including the change, declared checks, and requested supporting material.

The packet is canonically hashed. The critic's judgment must bind back to that packet identity.

## Judgment

The critic returns structured JSON matching the judgment contract.

The critic supplies the semantic review: it tries to defeat the stated claims with the packet's observed evidence, may surface material, review-relevant problems the worker did not claim, and reports observed defects separately from claims the packet does not establish. Its output carries findings, evidence assessment, unsupported or ambiguous claims, and a requested route.

The critic does not decide whether its own response satisfies the protocol.

## Deterministic validation

Kernel validation checks the critic output for required structure and consistency.

Among other rules, it verifies:

- packet-hash binding;
- schema shape;
- approval consistency;
- evidence-state consistency;
- routing consistency;
- reviewer execution state;
- relevant workspace observations.

A judgment that fails the protocol cannot become an approval.

## Routes

The validated review resolves to:

```text
APPROVED
LOOP
BLOCKED
ESCALATE
```

Route semantics and precedence are defined in [routes.md](routes.md).

## Receipt

A completed cycle produces a receipt containing the review outcome and the facts needed to inspect it later.

The receipt records:

- packet identity;
- kernel version;
- reviewer provenance and execution;
- critic judgment;
- deterministic validation;
- workspace observations where applicable; and
- final route and route reason.

Receipt persistence is reported separately by the cycle/CLI result as
`receiptPersistence`; it is not a field inside the receipt itself. A persisted
receipt is the durable record of the bounded review operation.

## Repository layout

```text
src/core/                   deterministic review rules
src/ports/                  kernel-owned interfaces
src/adapters/               Git, reviewer, check, and storage adapters
src/run.ts                  one-cycle composition
src/verify.ts               zero-model receipt verification
src/doctor.ts               read-only readiness report
src/prepare-subject.ts      review-subject preparation
src/handoff.ts              caller-side lifecycle handoff
src/cleanup-subject.ts      ownership-guarded subject disposal
src/review.ts               high-level lifecycle over the stages above
src/review-cli.ts           review arguments, prompts and rendering
src/cli.ts                  CLI

schemas/                    machine-readable public contracts
prompts/                    critic prompt
fixtures/                   deterministic behavioural fixtures
check.ts                    maintained behavioural/invariant gate
scripts/                    release/consumer verification
tests/                      focused tests outside the main fixture gate

docs/architecture.md        architecture
docs/trust-model.md         trust boundaries
docs/routes.md              routing contract
```

## Runtime and publication

The source is TypeScript ESM using erasable TypeScript syntax.

Supported Node lines are 22 (22.19 or newer), 24 and 26. The 22.19 floor is the oldest version tested: Node 22.17 cannot run the TypeScript source directly.

The project has no runtime npm dependencies. TypeScript and Node types are development dependencies used for type checking and publication output.

Publication emits JavaScript into `dist/`. The npm package needs the emitted CLI plus the runtime prompt and schema assets; the source fixture corpus and repository test harness are not runtime payload.
