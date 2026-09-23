# TORTURE

**Torture the claim.**

TORTURE is a bounded review primitive for coding agents.

It challenges claims about a committed change against evidence captured from an exact Git state. A fresh, non-editing critic reviews that evidence, deterministic rules validate the judgment, and TORTURE records the result in a receipt.

The useful question is:

> Does the evidence support what is being claimed about this change?

TORTURE does not replace the coding agent or control the surrounding workflow. It provides one independent review boundary inside that workflow.

## Where TORTURE fits

TORTURE separates three responsibilities:

```text
┌─────────────────────────────────────────────┐
│ Outer workflow / coding harness             │
│                                             │
│ Codex, Claude, HERDR, CI, human operator    │
│                                             │
│ decides WHEN review happens                 │
│ decides WHAT happens afterward              │
└───────────────────┬─────────────────────────┘
                    │ invokes
                    ▼
┌─────────────────────────────────────────────┐
│ TORTURE skill                               │
│                                             │
│ defines correct caller behaviour            │
│ prepares intent and evidence boundaries     │
│ preserves workflow authority                │
└───────────────────┬─────────────────────────┘
                    │ operates
                    ▼
┌─────────────────────────────────────────────┐
│ TORTURE CLI / kernel                        │
│                                             │
│ packet → critic → judgment → validation     │
│ → route → receipt                           │
└─────────────────────────────────────────────┘
```

The **outer workflow** decides when TORTURE should run and what to do with its result.

The **TORTURE skill** defines how an agent should use TORTURE correctly: what is being challenged, which candidate is under review, what evidence belongs in the review, and where the authority boundaries are.

The **CLI and kernel** perform the mechanical review cycle: capture evidence, run declared checks, invoke the critic, validate its judgment, derive a route, and persist the result.

This separation is deliberate. TORTURE owns the review. It does not own the workflow around the review.

## How a review works

A normal review looks like this:

```text
worker produces change
        │
        ▼
committed candidate
        │
        ▼
caller establishes review intent
        │
        ▼
TORTURE captures exact evidence
        │
        ├─ reads committed Git state
        ├─ runs declared checks
        └─ builds evidence packet
        │
        ▼
fresh non-editing critic
        │
        ▼
deterministic validation
        │
        ▼
route + receipt
        │
        ▼
caller decides what happens next
```

The worker's summary is not treated as proof of its own work.

TORTURE captures the evidence that will actually be judged and binds the review to that evidence.

The critic can challenge the stated claims and surface material problems visible in the packet, including problems the worker did not mention.

The critic does not approve its own protocol compliance. Deterministic kernel rules decide whether its judgment is admissible.

## Results

A review resolves to one of four routes:

| Route      | Meaning                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| `APPROVED` | No material issue was found for the stated mission against the supplied evidence.                      |
| `LOOP`     | Concrete findings were found that may be repairable in another workflow step.                          |
| `BLOCKED`  | TORTURE could not reach an admissible review decision under the available evidence or execution state. |
| `ESCALATE` | The next decision belongs to a human or other explicitly authorized decision-maker.                    |

A route is **review information**, not workflow authority.

For example, `LOOP` does not automatically authorize repair or another model call, and `APPROVED` does not automatically authorize merge or deployment.

Those decisions belong to the surrounding workflow.

See [Review routes](docs/routes.md) for the complete route contract.

## Exact evidence, exact candidate

The current evidence adapter uses Git.

Each review is bound to an exact base and candidate commit pair. Declared checks are run against a clean extraction of that candidate, and supporting evidence included in the packet becomes part of the exact review input.

If the candidate changes, the previous review does not transfer to the new candidate.

This is intentional: a receipt records one bounded review of one exact evidence set.

## Packet and receipt

TORTURE produces two important artifacts.

### Packet

`packet.json` records the evidence presented to the critic.

It includes the review intent together with evidence captured from the candidate, declared check results, and requested supporting material.

The packet is what was judged.

### Receipt

A completed review produces a `receipt-<id>.json`.

The receipt records:

* the packet identity;
* reviewer provenance;
* the critic judgment;
* deterministic validation;
* the resulting route; and
* relevant execution facts.

The receipt is the durable record of that bounded review.

Receipt verification confirms supported structural and binding invariants. It does **not** prove that the implementation is correct or that a claim is universally true.

## What TORTURE does not do

TORTURE is deliberately bounded.

It does not:

* prove software correctness;
* treat model reasoning as ground truth;
* automatically repair findings;
* repeat until it gets an approval;
* grant permission to merge or deploy;
* carry approval across changed candidates;
* provide stronger operating-system isolation than the selected reviewer runtime actually supports.

Its job is narrower:

> challenge explicit claims against recorded evidence, then leave a durable account of the review.

## Install

Requirements:

* Node.js 24 or 26;
* Git;
* an installed and authenticated supported reviewer CLI for live reviews.

Current reviewer adapters support Codex and Claude.

Install TORTURE in the environment used by your coding agent or orchestration harness:

```sh
npm install --save-dev torture
```

TORTURE is intended primarily to be operated by an agent or harness rather than manually assembled for every review.

## Use it from an agent workflow

The recommended entry point is the bundled [TORTURE skill](skills/torture/SKILL.md), used in a coding-agent environment with repository and shell access.

After installing the package, copy the complete `node_modules/torture/skills/torture` directory into your agent's supported skill directory. Installing the package alone does not register the skill with your agent. When working from this repository, use `skills/torture` instead.

Then ask your agent to use the TORTURE skill to review a committed change, stating whether findings may be repaired and how many live reviews are authorized.

The skill carries a `skillVersion` in its frontmatter that matches the package version that shipped it, so an agent can report exactly which skill revision it used.

For the complete integration contract, including intent fields, workspace requirements, CLI invocation, packet inspection, receipt verification, and route handling, see [Calling TORTURE from an agent](docs/calling-torture.md).

## Documentation

* [Calling TORTURE from an agent](docs/calling-torture.md) — integration contract for coding agents and orchestration harnesses
* [Walkthrough](docs/walkthrough.md) — one review cycle from beginning to end
* [Architecture](docs/architecture.md) — kernel, adapters, critic, and component boundaries
* [Trust model](docs/trust-model.md) — what a review establishes and where its boundaries are
* [Review routes](docs/routes.md) — route derivation, meanings, and exit codes
* Visual explainers — self-contained pages: [audit ledger](docs/visualizations/01-audit-ledger.html), [operator console](docs/visualizations/02-operator-console.html), [blueprint](docs/visualizations/03-blueprint.html)
* [Governance](docs/governance.md) — product guarantees, their enforcement, and deliberate boundaries
* [npm packaging and CI](docs/npm-packaging-and-ci.md) — maintainer release and publication protocol

## Development

```sh
npm ci
npm run check
```

## License

Apache-2.0. See [LICENSE](LICENSE).
