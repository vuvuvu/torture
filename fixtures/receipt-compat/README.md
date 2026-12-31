# Frozen receipts

Each case directory holds a `packet.json` and `receipt.json` copied byte for
byte from the run directory of the kernel named below. They are never
regenerated or edited. `check.ts` requires every one of them to verify with
the current code, so a change that would make an existing receipt fail
`torture verify` fails CI instead of surfacing later in someone's archive.

Each receipt came from the kernel with a stub critic that returns a fixed
judgment, so every case records a known route and a known list of violations.

| Cases | Receipt / packet | Written by |
|---|---|---|
| `v1.7/staged-*` | 1.7 / 1.1 | the unpublished two-process experiment 0.4.0-rc.1 (commit a15460d), the `claude` adapter with a fake CLI: an approval, a loop, and an assessment refused before judgment. No current kernel writes 1.7; see `docs/maintainer/staged-judgment-experiment.md` |
| `v1.6/change-model-differs` | 1.6 / 1.1 | kernel 0.3.0-rc.2 (PR #43), the `claude` adapter with a fake CLI that reports another model than the one requested; no critic finding, one unsupported claim |
| `v1.6/change-omitted-codex` | 1.6 / 1.1 | the same kernel, the `codex` adapter with a fake CLI, nothing requested and nothing reported |
| `v1.6/snapshot-model-requested` | 1.6 / 1.2 | the same kernel, an inspected snapshot review through the `claude` adapter with a fake CLI |
| `v1.5/snapshot-missing-location` | 1.5 / 1.2 | local snapshot kernel based on 641c1dd (reports 0.2.0), inspected stub cycle with an uncited claim PASS |
| `v1.3/released-0.1.3-*` | 1.3 / 1.0 | the released kernel 0.1.3 (commit 3044215) |
| `v1.3/approved`, `v1.3/invalid-judgment` | 1.3 / 1.0 | a pre-release repair kernel that still reported 0.1.3 (commit 52d7aa5 in the history of PR #1) |
| `v1.4/loop-with-truncated-check-output` | 1.4 / 1.1 | kernel 0.2.0-rc.7 (commit 54e8f41), which kept only the first 8000 bytes of a check's output |
| `v1.4/blank-intent-content` | 1.4 / 1.1 | kernel 0.2.0-rc.9 (commit 805f92b), which still admitted a whitespace-only mission, criterion, worker claim, `callerRequest` and check command; its stub critic approved |
| other `v1.4/*` | 1.4 / 1.1 | kernel 0.1.3+repair.1 (commit b4f2804) |

## Changing a judgment rule

The validity flag and the ordered rule ids recorded in a receipt are bound;
violation `detail` wording is not. A new or stricter judgment rule must apply
only to packets or receipts of a version created after it, as the obligation
coverage rules apply only to packet 1.1. The directories above must keep
verifying unchanged.

`check.ts` also requires every rule id in `src/core/validate-judgment.ts` to
be recorded by at least one frozen receipt. When you add a rule, freeze a
receipt that records it, written by the kernel that introduces the rule,
under the newest version directory, and add its row above. Schema-shape rules
from `judgment-schema.ts` are guarded only by the cases that exercise them.
