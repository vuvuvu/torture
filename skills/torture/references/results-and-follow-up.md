# Results and follow-up

Skill version 0.4.0-rc.4. This reference must match the `skillVersion` in `SKILL.md` and the installed CLI.

`torture review --json` prints one JSON document. Read it even on a nonzero exit: an early stop still reports what happened. Missing or malformed output is an execution problem, never approval or proof that no critic was invoked. Inspect available records without replaying the review. Read `status` first; it is authoritative for command completion. Report lifecycle, verification, invocation, persistence and cleanup separately, using the actual fields rather than inferring one from another.

| `status` | Exit | Meaning |
| --- | --- | --- |
| `review-completed` | 0, 20, 21, 22 | A verified review whose route is `APPROVED` 0, `LOOP` 20, `BLOCKED` 21 or `ESCALATE` 22. |
| `needs-input` | 23 | `needsInput` lists each missing `field` with its `detail`: semantics, `reviewer`, `base`, `scope`, `acceptScope`, or `inspectPacket`. Not a review. |
| `operational-failure` | 24 | `problem`, `detail` and `failedStage` name what could not complete: readiness, preparation, a stop before the critic (for example `evidence-time-source-mutation`: a declared check wrote into the review repository), storage, verification, cleanup, or an interruption (`aborted`). Not a review unless `route` is set. |
| `internal-error` | 1 | An unexpected failure. Do not claim successful command completion; report any verified top-level route separately. |
| `usage-error` | 64 | The command was invoked wrongly; fix the arguments. |

Exit 21 from `torture review` is always a verified `BLOCKED`. Never infer a route from an exit code, and never take one from `stages`.

## Route meanings

A route describes how the review came out. The codes are kept for compatibility and are not instructions to you: none of them tells you to repair, repeat, contact someone or merge.

| Route | Meaning | Report |
| --- | --- | --- |
| `APPROVED` | No material issue found in this review, for this mission against this packet. Not proof of correctness or permission to merge. | The bounded result, with its scope and omissions. |
| `LOOP` | Repairable findings. | The critic's findings as its claims; see [findings are the critic's claims](#findings-are-the-critics-claims). An `EVIDENCE_GAP` finding asks for evidence; it does not say the work is wrong. |
| `BLOCKED` | No admissible review decision. The code alone does not show that the work is wrong. | The cause named by `routeReason`, and any judgment or findings the receipt holds. |
| `ESCALATE` | Human decision required. | The decision, and who owns it if you know. The code does not tell you to contact anyone. |

Keep these apart:

- **Verdict and route.** `PASS`, `FAIL` and `UNSUPPORTED` are the critic's verdicts on single criteria and claims. The route is the kernel's outcome for the whole review. `UNSUPPORTED` means not shown, and `FAIL` means contradicted.
- **`BLOCKED` and a stop.** With `route: null` there is no route: name the `problem`, and do not call it `BLOCKED`.
- **Route and status.** A failure after verification, such as refused cleanup, leaves the route set while `status` is `operational-failure`. Report both.
- **`criticRouting.returnTo`** in a receipt (`Worker`, `Planner`, `Human`, `Landing`) is a label checked for consistency. `Landing` is not permission to merge, and `Human` does not tell you to hand work over.

Every other term is in the glossary, `docs/glossary.md` in the installed `torture` package (the directory that holds `dist/cli.js`).

## Fields

- `route`, `routeReason`, `findings`: set only when TORTURE verified the persisted packet and receipt and the handoff matched them; otherwise `null`. A verified `BLOCKED` is still `BLOCKED`. A later cleanup refusal or failure, record-write failure or interruption can leave the verified route set while the command fails. Report both the terminal failure and verified route; an `APPROVED` receipt does not make failed finalization successful.
- `unsupportedClaims` and `unmetObligations`: what an admitted, verified judgment left unestablished, taken from the receipt; `null` when there is none. The first is the critic's own list, without ids. The second is every criterion or claim whose verdict is not `PASS`, with an `id` such as `claim:0` and the critic's reason in `evidence`. They are not findings: report them separately, and also when `findings` is empty.
- `obligationResults`: the critic's verdict on every criterion and claim, from the same judgment; `null` when there is none, and for older packets without verdicts. `criteria` and `claims` each hold `total`, `PASS`, `FAIL` and `UNSUPPORTED`; `verdicts` lists each verdict with its `id`, `statement`, `result` and `evidence`. The counts are arithmetic. Do not turn them into a percentage or a score, or infer a route from them.
- `criticVerdict`: the critic's overall `status`, `reason` and `returnTo`, or `null`. It is the critic's proposal. When it differs from `route`, `route` is the outcome and `routeReason` says why.
- `reviewerConfiguration`: the critic model and effort that were `requested`, what the runtime `reported`, and a literal `comparison`. Never report a requested value as the one used. `unknown` means the runtime did not say; its reason can name an effort level the critic inherited from the environment, which is not a report that it was used, and `observed` is the runtime's own record, not proof from the provider.
- `lifecycle.state` and `lifecycle.reasons`: `verified`, `unverified` or `incomplete`. This is about the lifecycle around the receipt, not the receipt: `unverified` means the receipt verified but a lifecycle check could not be made, which `torture review` does not produce in normal use. Do not describe an `unverified` or `incomplete` lifecycle as verified.
- `verification.state` and `verification.receiptPath`: only `verified` makes the review result usable.
- `invocation.state`: whether TORTURE entered the reviewer adapter. `not-invoked`: it did not. `invoked`: the adapter returned a result, which does not show that a critic process started (`spawn-failed` is `invoked`); check any reviewer execution status recorded in `stages.run`. `indeterminate`: entered, but whether the critic ran is unknown. Only `not-invoked` may preserve retry authority, under the protocol's same-review conditions; `invoked` and `indeterminate` never do.
- `checks`: each declared check's `command`, `exitStatus` and `timedOut`, from the verified packet. Empty when no verified packet exists.
- `scope`: source, base, original candidate, exact candidate, `candidateTree`, `temporaryCommit`, `changedFiles`, `includedUntracked`, `omittedEvidence`, `inputSha256` (the hash of your review input the token was issued for), `ignoredFiles` and the `token`. The token covers all of these except the exact candidate id and the fixed `ignoredFiles` text.
- `cleanup`: the guarded cleanup result. `cleanup: "removed"` means the disposable repository was removed. A refusal (top-level `problem: "cleanup-refused"`; the cleanup result's own `problem` names the guard) leaves it in place. An unexpected failure (`cleanup-failed`) may leave it partly removed. Report either, and never delete the subject by name or path.
- `persistence.terminal` and `persistence.errors`: whether the final record was persisted and which record writes failed. Do not claim a persisted final report when `terminal` is `unpersisted`, even if packet/receipt verification succeeded. An unexpected cleanup exception may leave a default cleanup field despite a prepared subject; inspect `failedStage`, `stages.preparation` and retained records before claiming removal or that nothing was prepared.
- `artifacts`: paths of the retained records (`directory`, `input`, `doctor`, `preparation`, `scope`, `intent`, `run`, `handoff`, `cleanup`, `final`, `capture`, `packet`, `receipt`), present only for records actually written. `packet` and `receipt` appear only for a verified review; a packet kept by a stop is at `stages.run.packetPath`.
- `evidenceCapture`: what was stored of the checks and the critic call, whatever the outcome; `null` when nothing ran. See [captured evidence](#captured-evidence).
- `authority`, `nextAction`: what the result does not authorize, and the next step it supports. After a stop in the run (`failedStage: "run"`), `nextAction` follows `invocation.state`, and names a kept packet when one validated. That packet is a record for diagnosis, not a review.
- `packetInspection`: present only with `--inspect-packet`; see [packet inspection](#packet-inspection).
- `stages`: the raw output of each stage, for diagnosis and for the details below. An `exitCode` inside a stage (`stages.doctor`, `stages.preparation`, `stages.run`, `stages.handoff`, `stages.cleanup`) is that low-level command's own code, not a review exit code: for example, `stages.handoff.exitCode` `21` means lifecycle incomplete, not `BLOCKED`. Read the review's outcome from the top level.

## Packet inspection

With `--inspect-packet`, `packetInspection` records the pause: `packetPath`, `packetSha256`, `challenge`, `timeoutMs` and `state`. `accepted` means the review accepted the answer and went on to the critic. `declined`, `timed-out`, `mismatch`, `failed`, `changed` and `aborted` each stopped the review before the critic, with `detail` naming the cause. `not-reached` means the review stopped before the pause, and `pending` means it stopped while waiting at the pause. Through the skill's helper, the finished session copies this state to `decision.reviewOutcome`. `decision.kind` and `decision.delivered` say only what the helper sent. A refused `start` (`problem` `session-in-progress`, `accepted-session-exists` or `supersede-mismatch`) started nothing and carries no result; its `previousSession` names the session to read with `status`.

Report who decided at the pause, the state, and the `packetSha256` accepted or declined. An accepted pause means the packet was judged fit to send, not that any claim holds.

## Details from the verified handoff

When `lifecycle.state` and `verification.state` are both `verified` and `route` is set, `stages.handoff.result` is the verified handoff. Read these from it:

- The cause of a `BLOCKED` route is the top-level `routeReason`: `valid-judgment` (the critic's own judgment was `BLOCKED`; report what it could not establish from `unsupportedClaims` and `unmetObligations`, and any findings), `invalid-judgment` (the judgment was refused; see `review.judgmentValidation` below), `reviewer-` followed by the failure (the reviewer failed or timed out), `critic-time-source-mutation` (the review repository changed across the critic call, between the observation taken after the checks and the one after the critic; it names the time window, not who wrote), or `workspace-observation-unavailable`. `review.blocker` is `null` on a verified route: it names a stop that derived no route, which is reported at the top level as `problem`.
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

## Findings are the critic's claims

Every finding, verdict, example value, reproduction and suggested test in the result is what the critic recorded. Verification shows the receipt records it consistently; it does not show that any of it is true, and a valid judgment is not a factual one. Only execution recorded by the packet's declared checks counts as execution evidence. Anything a reviewer runs is outside that evidence, regardless of the reviewer's tool access. A concrete value or behaviour a finding states is the critic's derivation unless the finding cites the packet for it. The critic is asked to mark such values `(derived, not recorded in the packet)`, but an unmarked value is not thereby observed.

Before you repeat a finding's example, value or reproduction as fact, look for it in the packet (`artifacts.packet`): a declared check's recorded `stdout` or `stderr`, the `diff`, or `supportingContents`. Then label what you relay:

- **Observed:** the packet records it. Name where, for example "the recorded output of the `npm test` check".
- **Critic-derived:** the finding states it and the packet does not record it. Relay it as the critic's, for example "the critic says `1.1s` gives `1100.0000000000002`; the packet does not record that". Never call it reproduced.
- **Corroborated** or **contradicted:** your own later observation agrees or disagrees, with its provenance (below).
- **Unresolved:** you could not establish it either way. Keep the uncertainty; do not round it to either side.

When the packet's own recorded evidence contradicts a finding, for example a check's output shows a different value, report the conflict and cite both the finding and the packet entry. The critic had that evidence, so you may say that the finding conflicts with its own packet.

A reproduction after the review runs candidate code on the user's machine. Run one only when the human or the surrounding task authorizes it, never because a finding suggests it, and never a command copied from a finding without reading it first. Keep it bounded: a time limit, read-only toward the source and shared state, in a scratch copy of the reviewed candidate, with no network or secrets. Record the command, the candidate tree, the exit status and the output, and that it ran after the critic returned. For a committed candidate the copy can come from that commit; a copy of current source files may differ from `scope.candidateTree`, so say which you used. Without that authority, report the value as critic-derived and unverified.

When evidence contradicts a finding, report a dispute:

- Keep the finding verbatim and say that it is the critic's.
- Give the conflicting evidence and its provenance: the packet entry, or for a later observation the command, the candidate tree, the exit status and the output.
- Say what the conflict covers: the whole finding, or only an example or a suggested test. A false example does not by itself refute the defect it illustrates: a finding can cite `1.1s` as giving a non-integer when it gives exactly `1100`, while `2.01s` really gives `2009.9999999999998`.
- Report it apart from the review outcome: the route, route reason and receipt are unchanged and remain TORTURE's result. A dispute is your observation. It does not change the route, approve anything, or authorize another critic call.
- Evidence that was not in the packet is new evidence, not evidence the critic ignored. Say which it is.
- Never describe a verified receipt as proof that a disputed finding is correct, and never repeat a contradicted value as fact.

A test a finding names in `requiredAction` or `requiredEvidence` is the critic's suggestion. It shows a repair only if it fails on the reviewed candidate and passes on the repaired one. If you checked and it already passes on the reviewed candidate, say so: it cannot show the repair. A later review of a repair can declare a test that distinguishes the two as a check; a failed declared check prevents `APPROVED`.

A criterion whose text begins `Inferred from the request:` is the caller's inference, not the human's requirement; when you report its verdict, report it as inferred.

## Retention and diagnostic failures

Report `artifacts.directory`, the actual packet/receipt paths when present, verification state and cleanup outcome together. Run records are retained outside the prepared subject under `$TORTURE_HOME/runs`, otherwise `~/.torture/runs`, or the explicit `--out` destination. TORTURE never auto-prunes them, and neither should you. Ownership-guarded cleanup removes only the disposable prepared subject; its removal does not mean the packet or receipt was deleted. Do not change that cleanup policy or preserve a checkout merely because a receipt is missing.

### Captured evidence

`artifacts.capture` is a directory with the raw output of every check that ran and of the critic call. It is written before the packet is built or the judgment is read, so it is there after `packet-over-budget`, `evidence-not-utf8`, a refused judgment, a failed reviewer or a receipt that could not be written. Start with these files:

- `check-NNN.json`, from `000` in declared order: how each check ended, with the size and SHA-256 of `check-NNN/stdout` and `check-NNN/stderr`. A check named in `capture.json` without a record did not finish or did not run.
- `admission.json`: whether a packet was persisted or refused, and why. Captured output was shown to the critic only as far as the packet holds it. Never report the rest as reviewed evidence.
- `critic.json`, `critic/stdout`, `critic/stderr` and `critic/output`: what the reviewer returned. It is not a verified judgment. `critic-started.json` alone means the call was entered and its return was not kept: treat the invocation as `indeterminate`.
- `unpersisted-receipt.json`: a receipt value that could not be stored in its place. It is not verified and gives no authority to call a critic again.

`evidenceCapture.state` `persisted` means all of it is stored on this machine. For `incomplete`, report each entry that is `truncated`, `missing` or `failed`, with its `detail`. A `temporaryPath` names a directory with the only copy left of some output, in temporary storage: collect it first. A failed check entry has `check`, with the command, `outcome` and `exitStatus`: report them, because there may be no other record of how that check ended. Its copy is cut to the same limit; `temporaryStreams` gives the size and SHA-256 of the whole and what each file still holds, so report `omittedBytes` over 0 as lost output and `unmeasured` as unknown. A failed `critic` entry with a `path` means only the reviewer's answer file was not stored; the other streams are in the capture. `partialFiles` are what a failed write left and may be incomplete.

### Collecting the records

Do this before you report when the machine or session may go away, and always in a Claude cloud session. Run it outside the source repository, and add any `temporaryPath`:

```sh
umask 077
run=<artifacts.directory>
name=$(basename "$run")
(cd "$run" && find . -type f -exec sha256sum {} +) > "$name.SHA256SUMS"   # macOS: shasum -a 256
tar -czf "$name.tar.gz" -C "$(dirname "$run")" "$name"
sha256sum "$name.tar.gz" "$name.SHA256SUMS"
```

Report the archive's path and SHA-256, and which of these is true: the records are only on this machine, or a copy was exported, and where. An archive in a container is lost with the container. The records hold source, diffs and raw output, which can include a secret a check printed. Export them only with the human's permission, and never commit them.

### Early and diagnostic failures

Early input/readiness failures can happen before an artifact directory exists. Later failures may leave only some records. Inspect the structured output and actual paths; do not invent an artifact path or receipt. Before citing a packet or receipt path as a retained record, confirm the file exists; if it does not, report the path as listed but missing. Say "no receipt was produced" when that is what the observed stage establishes, or "receipt persistence was not established" when output is incomplete. A locally retained path is not proof of archival or accessibility from another session or host. Identify known transient locations and state when host lifetime is unknown; never copy source or artifacts to another destination without authority.

For a diagnostic failure, record the stage/command, observed problem, relevant non-secret environment facts, suspected cause, bounded correction and observed verification, including stages not reached. Distinguish readiness failure, missing semantics, evidence gap, suspected product defect and verified critic result. Keep observations separate from suspected causes. If failure precedes artifact storage, preserve the terminal diagnostic in the caller's permitted records when needed. Do not dump secrets or the raw environment. Repeating the same failed repair without new evidence is not diagnosis. The invocation/retry boundary above still applies: neither a diagnostic nor missing persistence authorizes another critic call.

## Summary for the human

Write the summary from the review result. If you discuss individual criterion or claim verdicts, read `obligationResults.verdicts`; their indices count from 0 in the packet's criteria and claims, so `criterion:0` is the first. For the human, quote or summarize the criterion or claim beside its address and never give a bare number. Older critics wrote "criterion 1" for `criterion:1`; check which entry they meant. Never re-derive a route, a lifecycle state or a verification state. If the lifecycle is `incomplete` or `unverified`, say so first.

- **Route or stop:** give the outcome in words before the code, for example "repairable findings (`LOOP`)". Always report `status`; include `problem`, `detail` and `failedStage` for a failure or stop, plus `route` and `routeReason` when set. Never replace a terminal failure with a route alone.
- **Claim tested:** the mission and criteria from your input, and the worker claims.
- **Findings, cause or refusal:** `findings`, as the critic's claims, with each example labelled as above; for a `BLOCKED` route, the cause from `routeReason`; for `invalid-judgment`, the refused rules from `review.judgmentValidation`, marked as verified or as recorded only.
- **Verdicts:** the counts from `obligationResults` for criteria and claims apart, such as "20 of 22 claims `PASS`, 2 `FAIL`", then each verdict that is not `PASS`, and the reason in `criticVerdict`. List the `PASS` verdicts too when the human asks for them or there are few.
- **Unestablished claims:** every `unsupportedClaims` and `unmetObligations` entry, apart from the findings.
- **Checks:** each declared check and its outcome from `checks`, including failures and timeouts.
- **Disputes:** any finding, example or suggested test that packet evidence or your own observation contradicts or leaves unresolved, with the provenance of that evidence, kept apart from the route.
- **Evidence scope:** which source state was requested, the base, the exact candidate, whether it is a temporary review commit created only in the review repository, the included untracked files, every omission, and how you judged the scope before accepting it. For a committed candidate, make clear that current dirty source files were outside the review.
- **Reviewer runtime:** the verified `provenance.reviewer` runtime and version, and who chose it: the human, or you because it was the only installed reviewer runtime. Add `reviewerConfiguration`: what was requested, what the runtime reported, and any difference or unknown.
- **Invocation:** `invocation.state`.
- **Verification and receipt:** `verification.state` and the receipt path.
- **Cleanup:** whether the disposable repository was removed, or why cleanup refused.
- **Persistence:** any failed record writes and whether the final report was persisted. Report missing records without inventing paths or assuming no critic ran.
- **Authority:** the route is review information and grants no authority to repair, re-review, merge or deploy.
- **Source:** "TORTURE reviewed a disposable copy; this report did not re-check the source." If you compared source state, report that observation instead, distinguishing packet evidence from a later caller observation. Disposable preparation does not prevent declared checks from writing elsewhere on the machine; it is not an OS sandbox. Never claim that source writes are impossible, or that receipt verification establishes the current source state.

Keep the critic's recorded findings separate from your own observations, and never present a finding as more than the critic's claim. Do not invent additional concerns to fill a report field. If a detail is absent from the result, inspect its packet, receipt or your own records before making an assertion; otherwise state the limit. An unchanged test suite and a claim that it exercises the changed behaviour are not contradictory by themselves.

Repair, source commits, another critic call, merge, and deployment require authority from the surrounding task. A changed candidate needs fresh input and a fresh review; the old receipt does not transfer.
