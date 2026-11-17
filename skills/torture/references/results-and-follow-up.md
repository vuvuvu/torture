# Results and follow-up

Skill version 0.2.0-rc.14. This reference must match the `skillVersion` in `SKILL.md` and the installed CLI.

`torture review --json` prints one JSON document. Read it even on a nonzero exit: an early stop still reports what happened. Missing or malformed output is an execution problem, never approval or proof that no critic was invoked. Inspect available records without replaying the review. Read `status` first; it is authoritative for command completion. Report lifecycle, verification, invocation, persistence and cleanup separately, using the actual fields rather than inferring one from another.

| `status` | Exit | Meaning |
| --- | --- | --- |
| `review-completed` | 0, 20, 21, 22 | A verified review whose route is `APPROVED` 0, `LOOP` 20, `BLOCKED` 21 or `ESCALATE` 22. |
| `needs-input` | 23 | `needsInput` lists each missing `field` with its `detail`: semantics, `reviewer`, `base`, `scope`, or `acceptScope`. Not a review. |
| `operational-failure` | 24 | `problem`, `detail` and `failedStage` name what could not complete: readiness, preparation, a stop before the critic (for example `evidence-time-source-mutation`: a declared check wrote into the review repository), storage, verification, cleanup, or an interruption (`aborted`). Not a review unless `route` is set. |
| `internal-error` | 1 | An unexpected failure. Do not claim successful command completion; report any verified top-level route separately. |
| `usage-error` | 64 | The command was invoked wrongly; fix the arguments. |

Exit 21 from `torture review` is always a verified `BLOCKED`. Never infer a route from an exit code, and never take one from `stages`.

| Route | Meaning |
| --- | --- |
| `APPROVED` | No material issue was found for this mission against this packet. |
| `LOOP` | Report concrete findings. |
| `BLOCKED` | The review could not reach an admissible decision. Report the cause named by `routeReason`. |
| `ESCALATE` | Return the identified decision to its owner. |

## Fields

- `route`, `routeReason`, `findings`: set only when TORTURE verified the persisted packet and receipt and the handoff matched them; otherwise `null`. A verified `BLOCKED` is still `BLOCKED`. A later cleanup refusal or failure, record-write failure or interruption can leave the verified route set while the command fails. Report both the terminal failure and verified route; an `APPROVED` receipt does not make failed finalization successful.
- `lifecycle.state` and `lifecycle.reasons`: `verified`, `unverified` or `incomplete`. This is about the lifecycle around the receipt, not the receipt: `unverified` means the receipt verified but a lifecycle check could not be made, which `torture review` does not produce in normal use. Do not describe an `unverified` or `incomplete` lifecycle as verified.
- `verification.state` and `verification.receiptPath`: only `verified` makes the review result usable.
- `invocation.state`: whether a critic was called: `not-invoked`, `invoked` or `indeterminate`. Only `not-invoked` may preserve retry authority, under the protocol's same-review conditions; `invoked` and `indeterminate` never do.
- `checks`: each declared check's `command`, `exitStatus` and `timedOut`, from the verified packet. Empty when no verified packet exists.
- `scope`: source, base, original candidate, exact candidate, `candidateTree`, `temporaryCommit`, `changedFiles`, `includedUntracked`, `omittedEvidence`, `inputSha256` (the hash of your review input the token was issued for), `ignoredFiles` and the `token`. The token covers all of these except the exact candidate id and the fixed `ignoredFiles` text.
- `cleanup`: the guarded cleanup result. `cleanup: "removed"` means the disposable repository was removed. A refusal (top-level `problem: "cleanup-refused"`; the cleanup result's own `problem` names the guard) leaves it in place. An unexpected failure (`cleanup-failed`) may leave it partly removed. Report either, and never delete the subject by name or path.
- `persistence.terminal` and `persistence.errors`: whether the final record was persisted and which record writes failed. Do not claim a persisted final report when `terminal` is `unpersisted`, even if packet/receipt verification succeeded. An unexpected cleanup exception may leave a default cleanup field despite a prepared subject; inspect `failedStage`, `stages.preparation` and retained records before claiming removal or that nothing was prepared.
- `artifacts`: paths of the retained records (`directory`, `input`, `doctor`, `preparation`, `scope`, `intent`, `run`, `handoff`, `cleanup`, `final`, `packet`, `receipt`), present only for records actually written.
- `authority`, `nextAction`: what the result does not authorize, and the next step it supports.
- `stages`: the raw output of each stage, for diagnosis and for the details below. An `exitCode` inside a stage (`stages.doctor`, `stages.preparation`, `stages.run`, `stages.handoff`, `stages.cleanup`) is that low-level command's own code, not a review exit code: for example, `stages.handoff.exitCode` `21` means lifecycle incomplete, not `BLOCKED`. Read the review's outcome from the top level.

## Details from the verified handoff

When `lifecycle.state` and `verification.state` are both `verified` and `route` is set, `stages.handoff.result` is the verified handoff. Read these from it:

- The cause of a `BLOCKED` route is the top-level `routeReason`: `valid-judgment` (the critic's own judgment was `BLOCKED`; report its findings), `invalid-judgment` (the judgment was refused; see `review.judgmentValidation` below), `reviewer-` followed by the failure (the reviewer failed or timed out), `critic-time-source-mutation` (the review repository changed across the critic call, between the observation taken after the checks and the one after the critic; it names the time window, not who wrote), or `workspace-observation-unavailable`. `review.blocker` is `null` on a verified route: it names a stop that derived no route, which is reported at the top level as `problem`.
- `provenance.reviewer`: the reviewer runtime and version.
- `review.judgmentValidation`: what the persisted receipt records about the critic's judgment against the admission rules, namely whether it is consistent with them (`valid`) and which rules it broke (`violations`, each a `rule` and a `detail`). `valid: true` does not mean the judgment decided the route: a source change during review, an unobservable review workspace, or an unadmitted or failed reviewer routes `BLOCKED` first, so read `routeReason`. Keep what is recorded apart from what is verified:
  - With a receipt that records a critic judgment, the recorded `valid` flag and ordered rule ids match a deterministic re-validation of that judgment against the packet.
  - With a receipt that records no judgment (the critic was skipped, or its output could not be read as a judgment; a reviewer that fails may or may not leave a readable one), verification confirmed only that `valid` is `false` and that the route is consistent; the rule ids are recorded, not re-derived. `findings` is `null` when the receipt records no judgment, so when it is `null`, do not report the rule ids as confirmed.
  - In every case the `detail` text is the receipt's recorded wording, relayed and not re-checked.
  - When `routeReason` is `invalid-judgment`, the judgment was refused: report the violations as the reason, as confirmed or as recorded only per the above. `findings` are what the critic recorded in that refused judgment; report them as the critic's, not as the review outcome, and never read an empty list as "nothing was wrong".
  - For any other route reason, the route reason gives the cause; do not present a recorded `valid: false` as what caused that route. On any `BLOCKED` route, never read a recorded `valid: true` or empty `findings` as a clean review.
  - `valid: true` means only that the judgment is consistent with the admission rules, not that the critic investigated well or that the candidate is correct.

Anything in `stages` without a verified lifecycle and verification is unverified: report it, if at all, as what a stage recorded, next to the verification state, never as the review outcome.

Verification confirms supported artifact invariants, not semantic correctness or the current source state. `torture verify` remains available for checking a receipt on its own.

## Retention and diagnostic failures

Report `artifacts.directory`, the actual packet/receipt paths when present, verification state and cleanup outcome together. Run records are retained outside the prepared subject under `$TORTURE_HOME/runs`, otherwise `~/.torture/runs`, or the explicit `--out` destination. TORTURE never auto-prunes them. Ownership-guarded cleanup removes only the disposable prepared subject; its removal does not mean the packet or receipt was deleted. Do not change that cleanup policy or preserve a checkout merely because a receipt is missing.

Early input/readiness failures can happen before an artifact directory exists. Later failures may leave only some records. Inspect the structured output and actual paths; do not invent an artifact path or receipt. Before citing a packet or receipt path as a retained record, confirm the file exists; if it does not, report the path as listed but missing. Say "no receipt was produced" when that is what the observed stage establishes, or "receipt persistence was not established" when output is incomplete. A locally retained path is not proof of archival or accessibility from another session or host. Identify known transient locations and state when host lifetime is unknown; never copy source or artifacts to another destination without authority.

For a diagnostic failure, record the stage/command, observed problem, relevant non-secret environment facts, suspected cause, bounded correction and observed verification, including stages not reached. Distinguish readiness failure, missing semantics, evidence gap, suspected product defect and verified critic result. Keep observations separate from suspected causes. If failure precedes artifact storage, preserve the terminal diagnostic in the caller's permitted records when needed. Do not dump secrets or the raw environment. Repeating the same failed repair without new evidence is not diagnosis. The invocation/retry boundary above still applies: neither a diagnostic nor missing persistence authorizes another critic call.

## Summary for the human

Write the summary from the review result. If you discuss individual criterion or claim verdicts, read the persisted receipt's `judgment.obligationVerdicts` at `artifacts.receipt`; their indices are zero-based positions in the packet's criteria and claims. Never re-derive a route, a lifecycle state or a verification state. If the lifecycle is `incomplete` or `unverified`, say so first.

- **Route or stop:** always report `status`; include `problem`, `detail` and `failedStage` for a failure or stop, plus `route` and `routeReason` when set. Never replace a terminal failure with a route alone.
- **Claim tested:** the mission and criteria from your input, and the worker claims.
- **Findings, cause or refusal:** `findings`; for a `BLOCKED` route, the cause from `routeReason`; for `invalid-judgment`, the refused rules from `review.judgmentValidation`, marked as verified or as recorded only.
- **Checks:** each declared check and its outcome from `checks`, including failures and timeouts.
- **Evidence scope:** which source state was requested, the base, the exact candidate, whether it is a temporary review commit created only in the review repository, the included untracked files, every omission, and how you judged the scope before accepting it. For a committed candidate, make clear that current dirty source files were outside the review.
- **Reviewer runtime:** the verified `provenance.reviewer` runtime and version, and who chose it: the human, or you because it was the only installed reviewer runtime.
- **Invocation:** `invocation.state`.
- **Verification and receipt:** `verification.state` and the receipt path.
- **Cleanup:** whether the disposable repository was removed, or why cleanup refused.
- **Persistence:** any failed record writes and whether the final report was persisted. Report missing records without inventing paths or assuming no critic ran.
- **Authority:** the route is review information and grants no authority to repair, re-review, merge or deploy.
- **Source:** "TORTURE reviewed a disposable copy; this report did not re-check the source." If you compared source state, report that observation instead, distinguishing packet evidence from a later caller observation. Disposable preparation does not prevent declared checks from writing elsewhere on the machine; it is not an OS sandbox. Never claim that source writes are impossible, or that receipt verification establishes the current source state.

Keep the critic's recorded findings separate from your own observations. Do not invent additional concerns to fill a report field. If a detail is absent from the result, inspect its packet, receipt or your own records before making an assertion; otherwise state the limit. An unchanged test suite and a claim that it exercises the changed behaviour are not contradictory by themselves.

Repair, source commits, another critic call, merge, and deployment require authority from the surrounding task. A changed candidate needs fresh input and a fresh review; the old receipt does not transfer.
