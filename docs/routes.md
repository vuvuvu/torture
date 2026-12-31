# Review routes

This page describes TORTURE 0.4.0-rc.2.

TORTURE resolves a completed review to one of four routes.

The route is derived from execution facts, deterministic validation, required workspace observations, and the validated critic judgment. It is not merely a label supplied by the critic.

| Route | Exit code | In short | Meaning |
| --- | ---: | --- | --- |
| `APPROVED` | `0` | No material issue found in this review | None was found for the stated mission against the supplied evidence, and the approval contract was satisfied. Not proof of correctness or permission to merge. |
| `LOOP` | `20` | Repairable findings | Every remaining material issue has a concrete, feasible repair that can be reviewed in a new cycle. The repair can be missing evidence. |
| `BLOCKED` | `21` | No admissible review decision | TORTURE could not reach an admissible review decision under the required evidence or execution state. `routeReason` says why. |
| `ESCALATE` | `22` | Human decision required | A human-owned architecture, policy, safety, or specification decision is required. |

The codes read like instructions, and they are not. The names are older than
this contract and are kept so that existing receipts, exit codes and callers
keep working. A route describes how a review came out. It does not tell a person
or an agent to repeat, stop, contact someone or merge. `torture review` prints
the short meaning under the code; `--json` carries the code only. The
[glossary](glossary.md#outcomes-that-look-alike) compares outcomes that are easy
to confuse.

Routes are review outcomes only. An operational failure (an unreadable or invalid intent, an invalid budget or timeout configuration, an unavailable kernel version, or an internal error) is never itself a review route:

- if it occurs before route derivation, `route` is `null`;
- if it occurs after a review route has already been derived, that `route` and `routeReason` are preserved, but the result remains non-actionable because the required durable receipt was not persisted and verified.

See [calling-torture.md](calling-torture.md#operational-failures-and-invocation-state).

Receipt persistence is a separate operational fact. If a completed receipt cannot be persisted, the two commands report it differently:

- `torture run` keeps the receipt's route in its result and exits `21`. The route is not actionable until that receipt is durably persisted and verifies against its packet.
- `torture review` is an `operational-failure` and exits `24`. Its top-level `route` is `null`. The receipt and its route appear only in `stages.run`, unverified, and are not the review outcome.

## Route derivation

At a high level, TORTURE evaluates the review in this order:

1. **Review subject and packet must be valid.**
2. **Required workspace observations must be available and acceptable.**
3. **The reviewer invocation must complete in a form that can support a judgment.**
4. **The critic judgment must validate deterministically and bind to the packet.**
5. **The validated judgment supplies the normal review route.**
6. **Higher-priority execution or workspace failures override a route that would otherwise approve.**

The exact implementation lives in the maintained source and fixtures; this document describes the public semantics.

## APPROVED

An approval means the bounded approval contract holds for the reviewed subject and evidence set.

Among the maintained requirements:

- the judgment binds to the packet;
- no findings are recorded (findings are for material problems only, and every recorded finding, `minor` included, blocks approval);
- no unsupported or ambiguous claims are recorded;
- every declared obligation (each acceptance criterion and each worker claim) has exactly one verdict, and every verdict is `PASS`;
- every `evidenceChecked` entry the critic recorded is `PASS` (the list is the critic's own log and may be empty);
- every declared check in the packet exited 0 and did not time out;
- the judgment's `criticRouting.returnTo` is `Landing`, a consistency label that grants no landing authority;
- reviewer execution and workspace observations permit approval.

An approval applies to the exact reviewed candidate. A changed candidate requires a fresh cycle.

## LOOP

`LOOP` means every remaining material issue has a concrete, feasible repair
within the task as stated. The repair can be missing evidence rather than a
defect: an `EVIDENCE_GAP` finding says what to admit, not that the candidate is
wrong. Withdrawing or narrowing a claim is not a repair for missing evidence.

When issues are mixed, the critic is told to choose `ESCALATE` if a necessary
human decision prevents resolution, otherwise `BLOCKED` if something
indispensable is missing with no established way to get it, otherwise `LOOP`. So
a `BLOCKED` or `ESCALATE` judgment can also hold repairable findings. This is
guidance to the critic; the kernel does not check the choice.

A typical calling workflow may:

1. inspect the findings, which are the critic's claims: an example value the packet does not record is the critic's derivation, and a suggested test shows a repair only if it fails on the reviewed candidate;
2. repair the implementation, correct a contradicted claim, or add the evidence;
3. create a new candidate commit if the candidate changed; an evidence repair keeps the same candidate;
4. submit it to a new TORTURE cycle, which is another review and needs its own authority.

TORTURE itself does not perform the repair or automatically start the next review.

## BLOCKED

`BLOCKED` means the review cannot honestly produce an admissible normal judgment under the current run state.

The causes a current kernel records, each as the receipt's `routeReason`:

- reviewer failure or timeout (`reviewer-*`), including adapter setup failure before `runtime.invoke`;
- an invalid or contradictory judgment (`invalid-judgment`), which includes an approval recorded against a failed or timed-out declared check;
- the critic's own valid `BLOCKED` judgment (`valid-judgment`), when something indispensable was missing and the packet showed no concrete way to get it. It can have no findings; read its unsupported claims and verdicts;
- the exit workspace observation unavailable (`workspace-observation-unavailable`);
- a source change observed across the critic boundary, between the observation taken after evidence capture and the exit observation (`critic-time-source-mutation`). The name bounds a time window and attributes no actor. Receipts from kernels up to 0.2.0-rc.12 record it for the wider window from entry to exit, declared checks included.

Preparation, preflight, evidence, packet, and pre-critic workspace stops are operational failures: `route: null`, the stop named in `problem`, no receipt. An adapter failure building the invocation is different: it can yield `BLOCKED` with `reviewerInvocation: "not-invoked"`. Read [invocation state](calling-torture.md#operational-failures-and-invocation-state) separately from the route. Receipts from earlier kernels can record some operational stops as `BLOCKED`; they still verify.

A blocked result should be read through its `routeReason`, validation violations, reviewer execution record, and critic findings where present.

## ESCALATE

`ESCALATE` is used when the next decision belongs to a human rather than a repairable implementation step.

Examples can include architecture, policy, safety, or unresolved specification decisions.

An escalated judgment must carry `criticRouting.returnTo: "Human"`. Like the other values (`Worker`, `Planner`, `Landing`), it is a label the validator checks for consistency. It contacts nobody and assigns no work.

## Route precedence

The current kernel fails closed when execution facts conflict with an otherwise acceptable judgment.

In particular, relevant workspace mutation, unavailable required workspace observation, reviewer execution failure, or invalid judgment can prevent an `APPROVED` critic response from becoming an approval route.

This separation is intentional:

- the critic performs semantic review;
- deterministic code checks whether the review completed under an admissible protocol.

## Reading a stopped run

Once packet preparation succeeds, the run directory contains:

```text
packet.json
```

A reviewed or post-packet stopped run also contains a receipt when receipt persistence succeeds:

```text
receipt-<id>.json
```

When diagnosing a stopped run, inspect:

1. `route`;
2. `routeReason`;
3. `validation.violations`;
4. reviewer execution information;
5. critic findings and evidence assessment.

A `BLOCKED` run can still contain useful critic findings. Blocking means the protocol could not admit a normal decision; it does not mean every piece of review information should be discarded.
