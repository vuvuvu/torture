# Results and follow-up

Read the structured CLI result, including `route`, `routeReason`, `reviewerInvocation`, `problem`, `detail`, `violations`, `packetPath`, `receiptPath`, and `receiptPersistence` where present. A nonzero exit or an early failure may still produce useful structured information. Missing or malformed output is an execution problem, never approval.

`route: null` without `prepareOnly: true` is an operational failure, not `BLOCKED` and not a review: report `problem` and `detail`, fix the configuration or input, and do not present it as a review outcome. `problem: "internal-error"` (exit 1) is an unexpected kernel failure; if it carries a route, that route was derived but never persisted or verified, so it is not actionable.

`reviewerInvocation` says whether a critic was called: `not-invoked`, `invoked` (the adapter returned a result, even if the process never started), or `indeterminate`. Only `not-invoked` may preserve retry authority, under the protocol's same-review conditions; `invoked` and `indeterminate` never do.

| Route | Exit | Meaning |
| --- | --- | --- |
| `APPROVED` | 0 | No material issue was found for this mission against this packet. |
| `LOOP` | 20 | Report concrete findings. |
| `BLOCKED` | 21 | Report the evidence, workspace, reviewer, or persistence blocker. |
| `ESCALATE` | 22 | Return the identified decision to its owner. |

When a receipt persisted, verify it against its packet with the same installed executable:

```sh
torture verify --receipt /absolute/path/to/receipt-ID.json --packet /absolute/path/to/packet.json
```

Verification uses no critic call. It confirms supported artifact invariants, not semantic correctness or the current source state. A valid receipt may record any route. If persistence fails, report the completed route separately from the lack of a verified durable receipt; do not buy another critic call automatically. Report `packetPath` and the persisted receipt path as the durable artifact locations; they stay in one run directory after the review repository is removed.

Report which source state was requested, the original base, the exact candidate ID, whether that candidate is a temporary review commit, and that it was created only in the review repository. Report any material omissions and the declared check outcomes. For a committed historical candidate, make clear that current dirty source files were outside the review.

Repair, source commits, another critic call, merge, and deployment require authority from the surrounding task. A changed candidate needs fresh intent and a fresh review; the old receipt does not transfer.
