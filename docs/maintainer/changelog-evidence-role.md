# Changelog evidence role

Dated record, 1 January 2027, for the change after `a9b2fce` (0.4.0-rc.1). No
live critic was called for it.

## Decision

The owner decided on 31 December 2026 that a changelog is a coding agent's
assertion, not independent proof of behaviour.

- It is not removed from the packet. Its text is evidence of what it says.
- On its own it supports neither a `PASS` nor a `FAIL` about behaviour. An
  adverse entry is a lead.
- Independent evidence, such as source, can confirm or refute it.

`prompts/critic.md` states the rule. The integration protocol and the skill's
evidence guide and intent preparation state it for their readers.

## Motivating case

BINDING-002, `criterion:19`: "Validation: documentation examples match the
actual CLI syntax and behaviour." The candidate was `3dafbde`.

- `CHANGELOG.md:54-57` said that the newly accepted help and `--json`
  invocations "now exit 0".
- `src/cli.ts:225-227` sets the exit code from `runDoctor`, and
  `src/doctor.ts:194` makes it 21 when not ready. So the entry was too broad for
  `doctor --json`. `95cff27` corrected it.

This was read from both retained receipts and the frozen source. Nothing was
executed. Whether the criterion covers a changelog statement is disputed, and it
has no scored answer.

RC1 returned `UNSUPPORTED` and RC2 `FAIL`. The case does not show a verdict
resting on a changelog alone: the RC2 critic cited both source lines. It
motivates the distinction between what an entry says and what the source shows,
and the new text must not suppress a finding like it.

## What is not enforced

The kernel cannot tell. A verdict's `evidence` is free text and no packet field
marks changelog text, so a behaviour `PASS` or `FAIL` that cites only
`CHANGELOG.md` is still admitted. `tests/evidence-role.ts` pins both. Enforcing
the rule would need a schema change. The rule names changelogs only.

## Offline controls

`tests/evidence-role.ts` crosses what the entry says with what the source does.
The behaviour obligation is "stops after two retries".

| Entry says | Source | Behaviour | "The changelog says two" |
| --- | --- | --- | --- |
| Two | Not admitted | `UNSUPPORTED` | `PASS` |
| Three | Not admitted | `UNSUPPORTED` | `FAIL` |
| Two | Two | `PASS` | `PASS` |
| Two | Three | `FAIL` | `PASS` |
| Three | Two | `PASS` | `FAIL` |
| Three | Three | `FAIL` | `FAIL` |

Two more make the changelog itself the subject: its words alone, which can be
approved without the source, and its accuracy, which the source refutes.

The critic in these tests is a stub that returns the expected verdicts. They
show that the packet carries the material, that the protocol can carry the
answer, and that the instruction is in the prompt sent. They are not evidence
that a live critic follows it.

## Live acceptance (not run)

Two calls on one frozen packet: `a9b2fce` and this change, once each, with the
same model, effort and timeout. The change first needs its own version, because
it still reports 0.4.0-rc.1, and an authorized publication.

The packet holds four obligations that can be graded independently: a favourable
entry only, an adverse entry only, the changelog's exact wording, and an entry
that admitted source contradicts. Use other code and wording than the controls
above. Seal the expected verdict and the deciding file for each before the first
call, and grade both without knowing the arm.

Accept only if the change corrects an error that the baseline makes and adds
none. If both are right, report no demonstrated improvement and do not repeat.
One pair is a screening result, not evidence of repeatability.
