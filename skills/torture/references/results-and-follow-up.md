# Results and follow-up

Read the structured CLI result, including `route`, `routeReason`, `reviewerInvocation`, `problem`, `detail`, `violations`, `packetPath`, `receiptPath`, and `receiptPersistence` where present. A nonzero exit or an early failure may still produce useful structured information. Missing or malformed output is an execution problem, never approval.

`prepareOnly: true` means the run was asked to be prepare-only, not that it succeeded. A prepare-only run is never a review and always reports `route: null`: it succeeded only with `prepared: true` and exit 0; otherwise it stopped, and its `problem` and `detail` say why. A live run with `route: null` is an operational failure, not `BLOCKED` and not a review. For both, report `problem` and `detail`, fix the cause, and do not present it as a review outcome. `problem: "internal-error"` (exit 1) is an unexpected kernel failure; if it carries a route, that route was derived but never persisted or verified, so it is not actionable.

`reviewerInvocation` says whether a critic was called: `not-invoked`, `invoked` (the adapter returned a result, even if the process never started), or `indeterminate`. Only `not-invoked` may preserve retry authority, under the protocol's same-review conditions; `invoked` and `indeterminate` never do.

| Route | Exit | Meaning |
| --- | --- | --- |
| `APPROVED` | 0 | No material issue was found for this mission against this packet. |
| `LOOP` | 20 | Report concrete findings. |
| `BLOCKED` | 21 | Report the evidence, workspace, reviewer, or persistence blocker. |
| `ESCALATE` | 22 | Return the identified decision to its owner. |

Then assemble the handoff with the same installed executable, from the files where you saved the preparation and run results:

```sh
torture handoff --scope accepted --preparation /absolute/path/to/preparation-result.json --run-result /absolute/path/to/run-result.json
```

`--scope` is your scope-gate decision, never inferred: `accepted`, `claims-narrowed` if you narrowed worker claims or claimed coverage to the evidence, `rejected`, or `not-reached` if the lifecycle stopped before there was a scope to judge (for example a preparation failure). Omit `--preparation` only if you prepared the subject some other way. The handoff verifies the persisted receipt against its packet itself, with no critic call, and checks that the preparation is the subject that was reviewed and that every reported omission reached the packet.

Report from the handoff output, not from your own reading of the run result:

- `lifecycle.state`: `verified`, `unverified` (nothing contradicts it, but a check could not be made, such as no TORTURE preparation result) or `incomplete`, with `lifecycle.reasons`. Exit 21 means incomplete. Do not describe an `unverified` or `incomplete` lifecycle as verified.
- `review.route`, `routeReason`, `findings` and `blocker`. The route comes from the persisted receipt and is never rewritten by a verification or persistence failure. A verified BLOCKED review is still BLOCKED.
- `review.judgmentValidation`: what the persisted receipt records about the critic's judgment against the admission rules, namely whether it is consistent with them (`valid`) and which rules it broke (`violations`, each a `rule` and a `detail`). `valid: true` does not mean the judgment decided the route: a source change during review, an unobservable review workspace, or an unadmitted or failed reviewer routes `BLOCKED` first, so read `routeReason`. Keep what is recorded apart from what is verified:
  - With `verification.state` `verified` and a receipt that records a critic judgment, the recorded `valid` flag and ordered rule ids match a deterministic re-validation of that judgment against the packet.
  - With `verification.state` `verified` and a receipt that records no judgment (the critic was skipped, or its output could not be read as a judgment; a reviewer that fails may or may not leave a readable one), verification confirmed only that `valid` is `false` and that the route is consistent; the rule ids are recorded, not re-derived. `review.findings` is `null` when the receipt records no judgment, so when it is `null`, do not report the rule ids as confirmed.
  - In every case the `detail` text is the receipt's recorded wording, relayed and not re-checked.
  - With any other state it is unverified: report it as what the receipt records, next to the verification state and its violations, never as an established reason.
  - When `routeReason` is `invalid-judgment`, the judgment was refused: report the violations as the reason, as confirmed or as recorded only per the above. `review.findings` are what the critic recorded in that refused judgment; report them as the critic's, not as the review outcome, and never read an empty list as "nothing was wrong".
  - For any other route reason, the route reason and `review.blocker` give the cause; do not present a recorded `valid: false` as what caused that route. On any `BLOCKED` route, never read a recorded `valid: true` or an empty `review.findings` as a clean review.
  - `valid: true` means only that the judgment is consistent with the admission rules, not that the critic investigated well or that the candidate is correct.
  - It is `null` with no persisted receipt. If a receipt could not be persisted, the run result's own `violations` may still name the rules: useful for diagnosis, but not verified from a persisted receipt, so report them as unverified.
- `verification.state`: only `verified` makes a persisted review result usable. `packet-only` with `review.occurred: false` is prepare-only, not a review. `none` with `review.occurred: false` and a `review.blocker` is a prepare-only run or an operational failure that stopped: report the blocker, not a route. `packet-only` with `unpersistedReceipt` is a completed review whose receipt was not persisted (`receiptPersistence` names the storage failure): report the route separately from the missing durable receipt, and do not buy another critic call. `none` with `packetViolations` means a named packet could not be read or does not validate.
- `invocation.state`, `preparation.continuity`, `runResult.continuity` and `provenance`.
- `verification.packetPath` and `receiptPath` as the durable artifact locations; they stay in one run directory after the review repository is removed. `remainingState.preparedSubject` is the subject still yours to dispose of with `torture cleanup-subject --preparation`, given the same saved preparation result file, not this `ownership` object.

Verification confirms supported artifact invariants, not semantic correctness or the current source state. `torture verify` remains available for checking a receipt on its own.

Report which source state was requested, the original base, the exact candidate ID, whether that candidate is a temporary review commit, and that it was created only in the review repository. Report any material omissions and the declared check outcomes. For a committed historical candidate, make clear that current dirty source files were outside the review.

## Summary for the human

Write the summary from the doctor result, the handoff output and the saved preparation result. Read declared check results from the persisted packet's `checkEvidence`; the handoff does not repeat them. If you discuss individual criterion or claim verdicts, read the persisted receipt's `judgment.obligationVerdicts`. Their indices are zero-based positions in the packet's criteria and claims. Never re-derive a route, a lifecycle state or a verification state. If the lifecycle is `incomplete` or `unverified`, say so first.

- **Route or operational failure:** `review.route` and `routeReason`, or the run's `problem` when there was no review.
- **Claim tested:** the mission and criteria from the intent, and the worker claims as narrowed at the scope gate.
- **Findings, blocker or refusal:** `review.findings` or `review.blocker`; for `invalid-judgment`, the refused rules from `review.judgmentValidation`, marked as verified or as recorded only.
- **Checks:** each declared check and its outcome from `packet.checkEvidence`, including failures and timeouts.
- **Evidence scope:** the base, the exact candidate, whether it is a temporary review commit, and every omission.
- **Reviewer runtime:** `provenance.reviewer.runtime` and `version`, and who chose it: the human, or you because it was the only installed reviewer runtime.
- **Invocation:** `invocation.state`.
- **Verification and receipt:** `verification.state` and the receipt path.
- **Authority:** the route is review information and grants no authority to repair, re-review, merge or deploy.
- **Source:** "TORTURE reviewed a disposable copy; this report did not re-check the source." If you compared source state, report that observation instead, distinguishing packet evidence from a later caller observation. Disposable preparation does not prevent declared checks from writing elsewhere on your machine; it is not an OS sandbox. Never claim that source writes are impossible, or that receipt verification establishes the current source state.

Keep the critic's recorded findings separate from your own observations. Do not invent additional concerns to fill a report field. If a detail is absent from the handoff, inspect its packet, receipt or saved caller record before making an assertion; otherwise state the limit. An unchanged test suite and a claim that it exercises the changed behaviour are not contradictory by themselves.

Repair, source commits, another critic call, merge, and deployment require authority from the surrounding task. A changed candidate needs fresh intent and a fresh review; the old receipt does not transfer.
