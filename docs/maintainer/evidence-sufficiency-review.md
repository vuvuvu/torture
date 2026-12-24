# Evidence sufficiency review

Dated record, 24 December 2026, for the change after `de02597` (0.3.0-rc.2).
The sections up to "Expected interpretation" were committed before any
instruction was edited; the rest was added with the edits. No live critic was
called.

## What the five Rattle reviews show

The [validation record](0.3.0-rc.1-validation.md) lists five reviews of one
packet (`packetSha256` `fcb1a0e2…`). Their receipts were read again here. They
are kept outside the repository because the packet holds third-party source.

- The quoted claim says a function's contracts "are lifted into proof
  obligations". All five said that the code joining the two, `Callee::claim`,
  was not in the packet.
- Four gave that claim `UNSUPPORTED`. Three of them recorded an `EVIDENCE_GAP`
  finding, named the files to admit and chose `LOOP`. The fourth named the same
  kind of files, recorded no finding and chose `BLOCKED`.
- The approving review listed the missing link in its `PASS` verdicts. It gave
  two reasons, both from the input: the criterion asked it to "identify missing
  links", and a qualification said "semantic definitions are trusted".
- The packet's `omittedEvidence` did not name the missing code, although an
  admitted file imports it.

So the caller's wording and selection contributed, as well as the prompt. One
run per setting cannot show how much each did.

## Discrepancies

| # | Current instruction | Intended behaviour | Ambiguity or contradiction | Correction | Belongs to |
| --- | --- | --- | --- | --- | --- |
| 1 | `prompts/critic.md`: "an unmet obligation is a finding"; later, a claim that lacks evidence "belongs in `unsupportedOrAmbiguousClaims`" | A contradiction is a finding. A gap is always an unsupported claim, and also a finding when a concrete repair is known | "Unmet" covers `FAIL` and `UNSUPPORTED`, so a gap is both told to be and not to be a finding | Say when a gap is also a finding | Critic |
| 2 | Same file, Routes: `LOOP` "when the worker can fix concrete findings"; `BLOCKED` when progress needs "missing information" | The route follows from whether a concrete repair is known and keeps the task as stated | Missing evidence that can be admitted fits both; the runs split 3 to 1 | Define both by the repair | Critic |
| 3 | Same: `BLOCKED` for "a decision the packet cannot support"; `ESCALATE` for "a human policy decision" | A human decision is `ESCALATE` | Overlap | Take decisions out of `BLOCKED` | Critic |
| 4 | Same: `PASS` when evidence "positively supports" the obligation; a snapshot `PASS` must cite `path:line` | The evidence must be relevant and cover the whole claim | Nothing says that a citation, one example or separate fragments can fall short, or what to do when a verdict's own text names a missing link | State sufficiency rules, and that an unrelated omission is no reason to withhold `PASS` | Critic |
| 5 | Same: a material problem may be resolved by "narrowing or correcting a stated claim" | A worker claim may be corrected. The criteria, quotations and qualifications are the caller's | Four runs offered narrowing the quoted claim or its qualification as the repair | Limit which claims a repair may narrow | Critic |
| 6 | `intent-preparation.md`: name what would defeat each criterion | Also name what would support it and the links between its parts | Nothing on connecting evidence, on criteria worded as tasks, or on what "trusted" covers | Add those three points | Caller |
| 7 | `intent-preparation.md`: for a packet over budget, "an honestly narrower mission"; for a material ignored file, "narrow or block the claim" | Never narrow the caller's obligation silently | Contradicts "Never narrow the mission" in the same file | Require the human's agreement, or disclose | Caller |
| 8 | `evidence-guide.md`: decline if any item fails, including that the files "can actually decide each criterion" | Decline what can be corrected. A disclosed gap that cannot be closed may go to review | An honest review of an unsupported claim could never be accepted, which invites searching until a packet passes | Separate the two cases and bound the search | Caller |
| 9 | `results-and-follow-up.md`: for a critic's own `BLOCKED`, "report its findings" | Report what was unestablished | That judgment may have no finding | Name the unsupported lists | Caller |
| 10 | `routes.md` and `evidence-guide.md`: after `LOOP`, a new candidate commit | An evidence repair keeps the candidate | Follows only for a code repair | Cover both; either way it is a new review needing authority | Caller |

No row needs a change to deterministic validation. `validate-judgment.ts`
already admits a gap with or without a finding under `LOOP` or `BLOCKED`, and
refuses `APPROVED` beside any verdict that is not `PASS`.

## Expected interpretation

Fixed before the edits. `tests/evidence-sufficiency.ts` checks that the existing
validator admits a consistent judgment for each case and refuses contradictory
ones. It does not show what a live critic will decide.

| Case | Expected |
| --- | --- |
| All material claims have relevant supporting evidence | `PASS`; `APPROVED` if nothing else blocks it |
| One caller proves a bound; the claim says every caller does | `UNSUPPORTED` |
| Contract and proof are shown, but not what connects them | `UNSUPPORTED` for the claim about the link |
| A disclosed omission that no obligation depends on | Not a reason to withhold `PASS` |
| Recorded evidence contradicts the claim | `FAIL` and a finding |
| Missing evidence, and the packet shows where to get it | `UNSUPPORTED`, an `EVIDENCE_GAP` finding, `LOOP` |
| Missing evidence, and nothing shows how to get it | `UNSUPPORTED`, no invented finding, `BLOCKED` naming the gap |
| The requirement itself needs a human decision | `ESCALATE` |

For the Rattle packet this gives `UNSUPPORTED` for the quoted claim, an
`EVIDENCE_GAP` finding and `LOOP`: admitted `stating.rt` calls the missing code
and imports it from a named crate.

## Outcome

Every row above was corrected in 0.3.0-rc.3: rows 1 to 5 in `prompts/critic.md`
and the integration protocol, 6 and 7 in `intent-preparation.md`, 8 and 10 in
`evidence-guide.md`, 9 in `results-and-follow-up.md`, and 2 and 10 in
`routes.md`. Schemas, admission rules, route precedence, packets, receipts and
the inspection mechanism are unchanged.

The prompt identity changed. The effective value is what a receipt records as
`effectiveCriticPromptSha256`; the earlier `claude` value is the one in the five
Rattle receipts.

| | 0.3.0-rc.2 | 0.3.0-rc.3 |
| --- | --- | --- |
| `prompts/critic.md` | `b74519d917efa029b8a003f93ccaf6d95bcec1f5a32ae6c94c6241ddd9d95804` | `867263417fca2096be3ec5f1450910123cdbd9577ee50aa102ec6b46c4beef9c` |
| Effective, `claude` | `c29290bd235cd859d9cbf680b92d794c286709de5867e56310e15b4667c93390` | `4cfa5697a724a613139e46173b8b88bac92d62d2c99830e15df418c3ced80fa8` |
| Effective, `codex` | `daee02e2aeba464769f6eb2d77f6e4a16bf8c7542c2f7405ae5b2b619f2499c2` | `d2896141daa961a6fb3274b671124f282bcfe9ca5cd67ca1ca2a7edd346a0efd` |

That a critic follows the new wording more consistently is a hypothesis. Only a
separately authorized live comparison can test it.

## Open questions

- A review can hold one gap with a known repair and another without. Both
  `LOOP` and `BLOCKED` then fit, and no rule chooses.
- `criticRouting.returnTo` does not say whether evidence repair belongs to
  `Worker` or `Planner`. The runs used both. It is a label with no effect.
- Two of the five Rattle reviews also reported that the mission was narrower
  than the caller's request, and three did not. The prompt already asks for that
  finding; why it varied is not known.
- The validator cannot see a `PASS` whose own text names a missing link. Row 4
  relies on the critic. A rule that reads prose would be a new admission rule.
