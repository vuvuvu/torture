# Evidence guide

Skill version 0.4.0-rc.1. This reference must match the `skillVersion` in `SKILL.md` and the installed CLI.

A short checklist for steps 1, 2, 4 and 6 of the skill. It adds no field, command or authority; [intent preparation](intent-preparation.md) and [results and follow-up](results-and-follow-up.md) stay the rules. Steps 2 and 3 below select a change; for an explicitly requested pinned snapshot, use [its checklist](#inspecting-a-snapshot-packet) and [input rules](intent-preparation.md#pinned-snapshot-input) instead.

## Before the scope call

1. **Recover the obligation.** Quote what the human asked for. Keep it apart from what the worker says it did. A commit message or worker report supplies `workerClaims` in a change review, never the mission. Label inferred criteria `Inferred from the request:`.
2. **Fix the exact subject.** Name the source state the claims are about: current work, a branch range or a commit. Choose the selection that shows it, never `HEAD~1` by habit.
3. **Trace beyond the diff.** For each claim, say what would support it and what would defeat it. When it joins several parts, include what connects them ([enough evidence](intent-preparation.md#choose-evidence-that-could-expose-failure)). Then find the callers and unchanged code it depends on and the failure paths it could break, such as error branches, limits and other inputs. Admit the relevant files as `supportingFiles`.
4. **Pick a discriminating observation.** For each material criterion or claim, name the check output that would differ if it were false. Ask: *could this observation still hold if the claim were false?* If yes, it does not discriminate. Add a control (the adverse input, the unchanged case) or disclose the gap.
5. **Record the actual assertion.** A check's value is its command and recorded output. Prefer a command that prints or asserts the value in question over one that only exits 0. Never describe a check you did not declare.
6. **Disclose counterevidence and omissions.** Put what you saw against a claim in `knownRisks` and what the packet cannot show in `omittedEvidence`. Do not drop a check or file because it hurts the claim.

## Patterns that look like evidence and are not

| Pattern | Why it fails | Instead |
| --- | --- | --- |
| Green no-op | A check that would pass whether or not the claim holds says nothing about it. Examples are a skipped test, a test that never reaches the changed code, and a test that covers only unaffected cases. | Declare a check that exercises the claimed behaviour, or disclose that none exists. |
| Missing attempt | "Tests pass" or "tried X" with no recorded run. An absent failure is not a pass. | Treat the claim as unsupported until a declared check records it. |
| Wrong candidate | A scope that is the committed `HEAD` while the work is uncommitted, or a base that hides earlier commits. | Compare `changedFiles` and `includedUntracked` with the claimed change before accepting. |
| Critic inference as reproduction | A finding's numbers or example that no check recorded. | Relay it as critic-derived ([findings are the critic's claims](results-and-follow-up.md#findings-are-the-critics-claims)). |
| Nearby citation | A quotation, a matching search or a valid line shows that text exists. It does not show that the claim holds. | Admit what the claim depends on, including what joins its parts. |
| Changelog as proof | An entry is its author's assertion. It shows what was written, not that the work was done or behaves that way, whether it helps or hurts the claim. | Admit the source or a check that exercises the behaviour. Cite the entry for what it says. |
| Examples for all | Evidence for some cases, offered for a claim about every case. | Show an invariant that covers every case, or all the cases, or disclose what is not covered. |
| Silent narrowing | A mission or criteria reworded to fit what was built, or a scope with material work left out. | Keep the original obligation and report the gap. TORTURE never narrows a scope, and neither do you. |

## Inspecting the packet

This applies to an opt-in `--inspect-packet` review (see step 5 of the skill) and to every pinned snapshot, where inspection is mandatory. At the pause, the checks have run and the critic has not. Read the file at `packetPath` and decide:

- **Scope.** The packet's base, candidate and changed paths (for a snapshot, the items [below](#inspecting-a-snapshot-packet)) match the scope you accepted, and its input matches your current draft. A packet captured before your last edit does not show that edit.
- **Excerpts.** No excerpt in `supportingContents` cuts off a condition, definition or caller that an item depends on.
- **Check output vs assertion.** For each check, does the recorded stdout and stderr show the value or assertion you intended? Watch for a green no-op, a skipped test, or output that would look the same if the claim were false.
- **Missing evidence.** Look for supporting files or unchanged context you meant to include that are absent, for anything a claim depends on that no admitted file shows, and for omissions the packet does not disclose.
- **Sensitivity.** The packet goes to the reviewer's hosted model. Decline if it holds secrets or unrelated private files.
- **Counterevidence.** Anything that cuts against a claim should be in the packet or disclosed in `knownRisks` or `omittedEvidence`.

Whether the packet may be sent and whether its evidence is enough are separate questions.

- **Never fit to send.** Decline a packet with the wrong revision or scope, stale input, an altered or misattributed quotation, a check that did not record what you say it shows, a material omission it does not disclose, or secrets or unrelated private files. Noting the fault does not make that packet acceptable; correct it in a new one, or stop.
- **Correctable gap.** You know where missing evidence is, and it is within the authorized scope and the packet limit. Decline and add it.
- **Disclosed gap.** You looked and did not find the evidence, or it is out of scope or over the limit. If `omittedEvidence` names that specific gap and the claim is unchanged, the packet can go to a bounded review. Expect `UNSUPPORTED` for that item; it is an honest result. If the gap leaves nothing useful to decide, stop and report it instead of spending the critic call.

If the corrected packet still has a gap, treat it as a disclosed gap or stop. Do not keep declining until a packet looks likely to pass.

To decline, use the helper's `decline --session <session>`. Nothing restarts on its own: report the result, or correct your input and make a fresh preview and acceptance as step 5 allows. If the human reserved acceptance, give them these findings and let them decide. Accepting with the `packetSha256` of the packet you read is your judgment that the packet is fit to send. It does not mean any claim is true.

### Inspecting a snapshot packet

A snapshot packet has no `base`, `diff` or `changedFiles`, and its `workerClaims` is `[]`. In place of the scope item above, compare the packet with the commit itself:

- **Revision.** `candidate` and `snapshot.commit` are the commit the human named, and `candidateTree` and `snapshot.tree` are its tree.
- **Files.** Each `supportingContents` entry has the path, line range and hash you selected in `snapshot.files`, and its `content` is the text you meant to show. An excerpt has not cut off a condition, definition or exception that changes the meaning.
- **Claims.** Each quotation is exact at its line, is attributed to the right `speaker`, and keeps its limits in `qualifications`. A quotation shows that the source says something, not that it is true.
- **Coverage.** The files in `requiredByCriterion` can actually decide each criterion, or `omittedEvidence` names what is missing. The tool checks that the listed files are present, not that the list is sufficient.
- **Checks.** Each check was a trusted static read, unless the human authorized running code from the snapshot, and its recorded output shows what you intended.
- **Gaps.** Files, history or context you left out are named in `omittedEvidence`. The packet is all the evidence the critic may credit, but the reviewer process is not proven unable to read other files.

If an item fails, decide as [above](#inspecting-the-packet). Only a disclosed gap under Coverage or Gaps can go to review; a failure in any other item means decline. In the report, claim verdicts refer to `snapshot.claims`, not to work anyone did.

## After a stop or a route

- **`not-invoked` stops** (needs-input, scope mismatch, readiness): correct the preparation, such as input, selection or disclosures, within the same authorized review. Do not change the candidate, claims or reviewer to get past a stop.
- **Findings that need a fix**: a source repair is separate work under its own authority. Adding missing evidence keeps the candidate, but it changes the input. Either way a re-review is a new cycle that needs its own authority. None of this follows from a route.
- **No implied approval.** Do not describe `LOOP`, `BLOCKED`, an empty `findings`, a verified receipt or passing checks as approval of anything beyond the recorded route.

## Report against the requirements

Report each criterion and claim, not only the findings. Mark each one as supported by named packet evidence (check output, diff, supporting file), unsupported (no discriminating evidence in the packet) or contradicted. Name unsupported claims even when `findings` is empty or the route is `APPROVED`: the critic judged this packet, and a claim the packet cannot test stays untested. Keep the critic's per-item verdicts in the receipt's `judgment.obligationVerdicts` separate from your own reading of the evidence, and label the reading as yours. List the omissions and the questions the review did not answer.

## Examples

**Retry limit.** Claim: "only 503 is retried, at most twice". `npm test` passes, but the suite has no 4xx case, so the observation would hold if 429 were retried too. A discriminating check is an existing test, or a short read-only probe declared as a check, that sends 503 three times and 429 once and prints the retry counts. Do not add test files to the candidate. If you cannot declare one, record "429 handling not exercised" in `omittedEvidence`.

**Uncommitted work.** The worker says the fix is done, and the fix is in the working tree. `--base main` would review the committed `HEAD` without it. Use `--current --base main`, and confirm the fixed file is in `changedFiles`.

**Critic numbers.** A finding says `1.1s` becomes `1100.0000000000002`, and no check output contains that value. Report it as critic-derived. Report the defect only as far as the packet supports it.
