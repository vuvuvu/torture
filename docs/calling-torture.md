# Low-level CLI and kernel integration contract

This page is for harness authors and programmatic callers. The bundled [TORTURE skill](../skills/torture/SKILL.md) is the normal human-facing workflow. The CLI runs one bounded review cycle; it does not prepare the subject or decide what happens afterward.

## Prepared review repository

The kernel requires the Git repository supplied in `intent.repo` to be clean and checked out at the exact `candidate` commit. It observes that workspace before evidence capture and after the critic boundary. Intent and output artifacts must be outside it. The kernel does not clean, check out, commit, or repair a workspace.

This requirement applies to the **review workspace**. It does not mean the user's active **source workspace** must be clean or committed. Normal skill use satisfies it by preparing an isolated temporary Git repository, including an ephemeral candidate commit there for current uncommitted work. The source workspace stays untouched.

Choose `base` as an actual ancestor that represents the requested comparison. Do not assume `HEAD~1`. The base and candidate must be full commit IDs, and the candidate must change the base.

## Intent

```json
{
  "intentVersion": "2",
  "repo": "/absolute/path/to/clean-temporary-review-repo",
  "base": "1111111111111111111111111111111111111111",
  "candidate": "2222222222222222222222222222222222222222",
  "mission": "Add retries for HTTP 503 responses without changing other response behavior.",
  "acceptanceCriteria": [
    "503 responses are retried at most twice",
    "Successful responses are not retried"
  ],
  "intentSource": "verbatim-request",
  "callerRequest": "Add retries for HTTP 503 responses without changing other response behavior.",
  "workerClaims": [
    "Only 503 responses are retried, at most twice",
    "Added tests for 503, 200 and 500 responses"
  ],
  "checks": [{ "command": "npm ci && npm test" }],
  "supportingFiles": [{ "path": "src/retry-policy.ts" }],
  "knownRisks": [],
  "omittedEvidence": []
}
```

`mission` and `acceptanceCriteria` are the caller's obligation and must stand alone without worker conversation. `intentSource` declares who wrote them: `verbatim-request` (the caller's own words, which then must also be supplied verbatim as `callerRequest`), `harness`, or `worker-reformulation`. The kernel cannot prove authorship; it records the declaration, and a worker's restatement must stay labelled `worker-reformulation`. `workerClaims` are the worker's explicit claims about what it accomplished; they are required, untrusted, and cannot narrow the caller's obligation. Intent version `"1"`, which merged the two, is refused. At least one meaningful check is required. Each check runs in its own fresh extraction of the candidate's tracked files, without `.git` or preinstalled dependencies, so dependency setup belongs in the same command (for example `npm ci && npm test`). Supporting files use candidate-relative paths. Disclose consequential unavailable evidence and known risks.

## Invoke and consume

```sh
torture run --intent /absolute/path/to/intent.json --out /absolute/path/outside/review-repo
```

Use `--reviewer codex` or `--reviewer claude` when the runtime must be explicit. `--prepare-only` builds a packet and runs declared checks without a critic; it is not approval. The CLI returns structured JSON, including the route and artifact paths. `APPROVED`, `LOOP`, `BLOCKED`, and `ESCALATE` are review routes, never workflow commands.

### Operational failures and invocation state

`route` is non-null only when a review route was derived. Two other cases report `route: null`:

- **Prepare-only:** `prepareOnly: true`, exit `0`.
- **Operational failure:** a configuration or input failure that is not a review outcome, named by `problem`, with no `routeReason` and no receipt. It exits `21`, as these failures did before. The current set is an unreadable or unparseable intent file (`file-unreadable`, `file-unparseable`), an invalid intent (`invalid-intent`, with `violations`), an invalid `TORTURE_MAX_PACKET_BYTES` (`invalid-budget-limit`), an invalid `TORTURE_REVIEWER_TIMEOUT_MS` (`invalid-reviewer-timeout`), and a kernel that cannot read its own version (`kernel-version-unavailable`). If the packet was already written, `packetPath` and `packetSha256` are reported.

A recoverable unexpected exception reports `problem: "internal-error"` with a one-line bounded `detail`, and exits `1` as an uncaught exception did. If a review route was already derived when it happened, `route` and `routeReason` keep that outcome, but no receipt was persisted or verified, so the result is not actionable. A host or process failure that stops TORTURE itself produces no structured result.

This set is the bounded classification for this kernel, not the final taxonomy. An unadmitted reviewer, an unavailable prompt or schema, and workspace, range, evidence and packet failures still report route `BLOCKED`. Usage errors print help to stderr and exit `64` with no JSON.

Every structured `run` result carries `reviewerInvocation`, set at the TORTURE invocation boundary (`runtime.invoke`):

| Value | Meaning |
| --- | --- |
| `not-invoked` | `runtime.invoke` was never entered. |
| `invoked` | The boundary was crossed and the adapter returned a classified result. This does not mean the external critic definitely started: `spawn-failed` is `invoked`. |
| `indeterminate` | `runtime.invoke` was entered but threw before TORTURE could determine the external execution state. |

Only `not-invoked` may preserve retry authority, under the protocol's same-review conditions; `invoked` and `indeterminate` never do. Receipts do not carry this field. A receipt whose reviewer execution reads `failed`/`adapter-error` cannot by itself say whether the adapter failed before or inside `runtime.invoke`; the run result can.

When a receipt persisted, verify it without another critic call:

```sh
torture verify --receipt /absolute/path/to/receipt-ID.json --packet /absolute/path/to/packet.json
```

Verification checks artifact consistency, not semantic correctness. A changed candidate or materially changed intent needs a new review. Repair, another reviewer call, merge, and deployment require independent authority.
