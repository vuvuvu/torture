# Results and follow-up

Read the structured result, including `prepared`, `prepareOnly`, `route`, `exitCode`, `routeReason`, `problem`, `detail`, `violations`, `packetPath`, `receiptPath`, `receipt`, and `receiptPersistence` where present. Early failures may have no packet or receipt. Missing or malformed JSON is an execution problem, never approval.

| Route | Normal exit | Follow-up |
| --- | --- | --- |
| `APPROVED` | 0 | Report no material issue found for this candidate, mission, and evidence. |
| `LOOP` | 20 | Explain findings; repair only within existing authority. |
| `BLOCKED` | 21 | Diagnose the evidence, workspace, runtime, or persistence problem. |
| `ESCALATE` | 22 | Return the identified decision to its human owner. |

Preparation alone is not approval. A successful receipt verification is also not necessarily approval: a valid receipt can record another route.

Verify persisted artifacts with the resolved executable:

```sh
torture verify --receipt /absolute/path/to/receipt-ID.json --packet /absolute/path/to/packet.json
```

Verification rechecks supported artifact invariants with zero model calls. It does not repeat semantic review or establish that current source still matches the reviewed candidate.

Receipt persistence can fail while the structured result preserves a completed review route. In that case the command exits 21, even if the receipt says `APPROVED`. Report the persistence failure separately. The returned receipt has no durable artifact authority until that same value is persisted and verifies against its packet. Do not automatically purchase another critic call to fix storage failure.

## Review-only requests

Report findings and stop. Source repairs, repair commits, and additional live reviews need authority from the surrounding task. `APPROVED` does not authorize merge or deployment.

## Authorized repair loops

Use concrete findings from the receipt to make the smallest repair consistent with the mission. Run relevant checks, create a new candidate commit within existing authority, and construct fresh intent. Changed source requires a new review; an old approval does not transfer.

Follow the user's established cycle or spend limit. If repeated live calls have not been authorized, present the next proposed review before launching it. Do not invent the old skill's default of three repairs, two retries, or a mandatory second critic pass.

Stop when the bounded task succeeds, its budget is exhausted, another action lacks authority, or a blocker requires a human decision. Repeated failure without new evidence of a remedy is a reason to report the blocker, not to keep buying identical reviews. Do not weaken acceptance criteria or tests to obtain approval.

For `BLOCKED`, inspect execution details, validation violations, and any available critic findings. Resolve understood setup or evidence problems within scope. Preserve useful findings even when the protocol did not admit a normal judgment. A fresh live attempt is still another reviewer call.

There is no coverage ledger, carried approval closure, generated worker-brief requirement, named-run resume, or separate final-verifier mode in this CLI. Report exact candidate and packet scope rather than promising cumulative approval across runs.
