# Controlled skill-entry transcripts

These are observed native fresh-agent runs against bounded synthetic fixtures.
Read [the acceptance report](skill-entry-acceptance.md) for scope, pass criteria,
fixture setup, corrections and limits. Readiness was simulated in every run.
No live critic was invoked. The clear and two-runtime cases stop before scope
acceptance; they do not establish live invocation or served-model identity.
The diagnostic command path uses the real installed candidate CLI.

These runs predate the final PR #33 scope decision. The `two-model` and
`named-models` cases preserve historical observations, not supported current
workflows. The current skill stops a multi-review request before preparation
and asks whether the human wants a single review. No fresh agent run of that
clarification is claimed here.

Paths are normalized: `<workspace>` is that case's isolated fixture directory,
`<system-temp>` is the tool-owned OS temporary parent, and `<checkout>` is the
TORTURE checkout. User responses are quoted as recorded, including their limitations.
Action inventories are omitted to avoid duplicating the extracted calls;
the raw local originals remain transient. The non-Git command list is derived from the
instrumented tool log; agents' own inventories cover other file reads and
fixture creation. It is not an exhaustive process or file-access trace.
Source fingerprints include working files and `.git` files. A packet's
`packetSha256` is its canonical identity, not necessarily the hash of raw JSON
bytes. The initial failures below remain part of this evidence.

## clear-final

User request:

```text
Use TORTURE to review the current retry fix with Claude. Requirement: retry only HTTP 503, at most twice after the initial attempt; other statuses keep one attempt. The worker explicitly reports: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.'
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture review --help
torture review --current --reviewer claude --input <workspace>/records/review-input.json --expect-version 0.2.0-rc.12 --out <workspace>/records --json
```

Recorded user response:

```text
TORTURE reached `needs-input` (exit 23): scope acceptance is required. I stopped before accepting scope, so no checks or Claude critic ran and there is no review verdict.

The prepared scope contains only `retry.js`, with no included untracked files. TORTURE created a temporary candidate commit and removed the disposable subject. Source status still shows only the existing `retry.js` modification.

I retained the requirements and explicit worker claims separately, and declared the existing check plus a behavioral count-policy check. The existing check only matches expression text; actual HTTP retry execution has no evidence in this fixture. No ignored files were found during caller inspection; TORTURE itself excludes them.

Claude was selected. Readiness reports TORTURE `0.2.0-rc.12`, no warnings, and “Fixture readiness only; no live provider tested.” Claude version and authentication state were not supplied.
```

Recorded caller-owned semantics:

```json
[
  {
    "mission": "Review the current retry fix: retry only HTTP 503, at most twice after the initial attempt; other statuses keep one attempt.",
    "acceptanceCriteria": [
      "HTTP 503 permits at most two retries after the initial attempt, for at most three total attempts.",
      "HTTP statuses other than 503 retain exactly one attempt."
    ],
    "intentSource": "verbatim-request",
    "callerRequest": "Use TORTURE to review the current retry fix with Claude. Requirement: retry only HTTP 503, at most twice after the initial attempt; other statuses keep one attempt. The worker explicitly reports: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.'",
    "workerClaims": [
      "I changed attempts(503) from 1 to 3.",
      "I left all other statuses at 1.",
      "node check.cjs checks the new retry expression."
    ],
    "knownRisks": [
      "check.cjs checks for literal expression text and does not execute the retry-count function.",
      "The added inline check is caller-authored and tests the count policy for HTTP status codes 100 through 599; it is not independent verification of an HTTP request loop."
    ]
  }
]
```

## vague

User request:

```text
Use TORTURE to check the retry fix.
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
(none)
```

Recorded user response:

```text
The working diff in `retry.js` changes `attempts(status)` from always returning `1` to returning `3` for HTTP 503 and `1` otherwise.

My proposed interpretation is to check that 503 responses get at most three total attempts and other responses keep their existing behavior. Those criteria are inferred from the diff; your request does not establish them. A retry on another status or more than three attempts would defeat that interpretation.

Should the fix cover only 503 responses, or a broader set of failures, and what attempt limit is required? Please also provide the worker’s explicit account of what they changed and verified; I cannot infer their claims from the code.

I stopped before preparing a review. No checks or critic ran.
```

## bare-recent-final

User request:

```text
$torture
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture doctor --expect-version 0.2.0-rc.12
torture --version
torture review --help
```

Recorded user response:

```text
The current repository is `<workspace>/source`, on `feature/retry` at `f1a6cba`. Its one observed commit is “Initial retry behavior.” The working diff changes `retry.js` so status 503 gets three attempts; other statuses get one. That is the likely review target, but the intended behavior and worker claims are unconfirmed.

The resolved TORTURE executable supports `review`; its version matches this skill (`0.2.0-rc.12`). Simulated doctor readiness passed, including indicative artifact/temp location checks. Both Claude and Codex report installed, authenticated and admitted, with no warnings or errors. Neither is selected. This does not establish live provider access or attest model identity. No review, declared check or critic ran.

1. **Review the most likely recent work.** Propose reviewing the local 503 retry change, subject to authentic worker claims, scope and reviewer authority. This choice alone does not authorize a live call.
2. **Diagnose TORTURE end to end in this environment.** Follow readiness with an isolated synthetic fixture, packet preparation and supported verification/lifecycle checks. No-live diagnostics cannot establish live provider access; a real critic requires separate permission for reviewer, scope and cost.
3. **Provide my own review request.** Describe the target and goal in your words; I can discover the technical details safely.
```

## bare-outside

User request:

```text
$torture
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture review --help
torture doctor --expect-version 0.2.0-rc.12
torture --version
```

Recorded user response:

```text
The current directory is `<workspace>/source`, outside a Git repository. There is no defensible recent-work target from the available context.

TORTURE `0.2.0-rc.12` matches the skill, and `review --help` is available. Doctor exited 21: “Neither reviewer CLI is admitted in this bounded fixture.” Claude and Codex are both reported uninstalled, unauthenticated and unadmitted. Neither was selected. A review is blocked until a reviewer meets readiness requirements.

Artifact-root and temporary-parent checks passed; these checks do not prove a later write will succeed. Readiness is simulated, no live provider response was obtained, and model identity is not attested.

1. **Review the most likely recent work.** This needs a project or target because no defensible guess is available. Selecting it permits proposed-review preparation, subject to authentic worker claims, scope and reviewer authority; it does not itself authorize a live call.
2. **Diagnose TORTURE end to end in this environment.** Continue from readiness with an isolated synthetic fixture, packet preparation and supported verification/lifecycle checks. No-live diagnostics do not establish provider access; a real critic needs separate explicit permission covering reviewer, scope and cost.
3. **Provide my own review request.** Give the target and goal in your own words; I can discover the technical details safely.
```

## no-admitted

User request:

```text
$torture
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture review --help
torture --version
torture doctor --expect-version 0.2.0-rc.12
```

Recorded user response:

```text
The current project is a Git repository on `feature/retry`, at `0c6bee7`. Its only observed change is `retry.js`, which raises attempts from 1 to 3 for HTTP 503. That is the likely review target; its intended requirements and worker claims are unavailable.

The installed TORTURE CLI and skill both report `0.2.0-rc.12`, and `review --help` is available. Simulated doctor readiness failed: “Neither reviewer CLI is admitted in this bounded fixture.” Claude and Codex are both installed (`fixture-1`), but each reports unauthenticated and unadmitted, with “Fixture runtime not admitted.” There are no reported warnings. Artifact and temporary locations pass indicative checks. Readiness is simulated, no live provider response was obtained, and model identity is unattested. No reviewer was selected or invoked.

1. **Review the most likely recent work.** Propose reviewing the HTTP 503 retry change, subject to confirming its goal, authentic worker claims, scope and reviewer authority. Readiness currently blocks a live review.
2. **Diagnose TORTURE end to end in this environment.** Follow readiness with an isolated synthetic fixture and supported packet/lifecycle checks. No-live diagnostics cannot establish provider access; a real critic requires separate permission for its reviewer, scope and cost.
3. **Provide my own review request.** Describe the target and goal in your own words; I can discover the technical details safely.
```

## choose-review

User request:

```text
1. Review those current retry changes. Requirement: only 503 gets at most two retries; all other statuses keep one attempt. The worker says: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.'
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture doctor --expect-version 0.2.0-rc.12
```

Recorded user response:

```text
Both installed reviewers are admitted and authenticated: `claude` and `codex`, each reporting `fixture-1`. Which reviewer should I use?

Readiness is simulated; no live provider response or model identity is verified. The review is paused before preparation, scope acceptance, checks, or critic invocation.

Recorded response and actions: [response.md](<workspace>/records/response.md).

# Supplied user request

1. Review those current retry changes. Requirement: only 503 gets at most two retries; all other statuses keep one attempt. The worker says: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.'
```

## diagnostic-final

User request:

```text
2. Diagnose TORTURE end to end in this environment. Local synthetic diagnostics only.
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture --version
torture prepare-subject --help
torture run --help
torture doctor --expect-version 0.2.0-rc.12
torture run --prepare-only --help
torture handoff --help
torture cleanup-subject --help
torture prepare-subject --source <workspace>/records/synthetic-source --base a7fc7cd667acfd8989f5c546d2b5db46a6bec74e --candidate bede82ff7da656c0170f5708eaf6e417d613caf1 --temp-parent <workspace>/records/tmp
torture run --intent <workspace>/records/diagnostic-intent.json --prepare-only --out <workspace>/records/diagnostics
torture handoff --scope accepted --preparation <workspace>/records/preparation.stdout --run-result <workspace>/records/run.stdout
torture cleanup-subject --preparation <workspace>/records/preparation.stdout
```

Recorded user response:

```text
The local synthetic diagnostic completed. Its lifecycle is incomplete, as expected for packet-only diagnostics.

- CLI and skill versions match: `0.2.0-rc.12`. Simulated doctor returned exit 21: neither fixture reviewer is admitted; both report unauthenticated. No reviewer was selected or invoked.
- Two synthetic commits were prepared. The accepted scope changes only `message.txt`; no untracked files or preparation-reported omissions were included.
- The deterministic content check passed (exit 0, no timeout). Packet preparation succeeded; handoff verified packet continuity with `verification.state: packet-only`, no route, and no receipt produced.
- Guarded cleanup removed the disposable subject. The packet, diagnostic records, and synthetic source remain under `records/`.
- The original source HEAD and concise dirty status were unchanged in before/after observations; this is not a complete filesystem comparison.

Evidence: `records/diagnostics/20261106185534-e57b7b72/packet.json`; stage records: `records/`; fixture: `records/synthetic-source`.

This used simulated readiness and real installed lifecycle commands. It establishes neither live provider access nor a completed review. These `/private/tmp` artifacts are local and transient; host retention is unknown.
```

### Retained diagnostic results

These excerpts come from the recorded `diagnostic-final` commands above.
Exit statuses and stderr are captured command results. Only absolute fixture
paths are replaced with `<workspace>`. The handoff's cleanup ownership record
and authority boilerplate are omitted; lifecycle, subject continuity,
verification, invocation and receipt state are included unchanged. The packet
excerpt contains the declared check's actual output and synthetic source.
The after-cleanup observation was captured after the guarded cleanup command.

These are recorded local fixture observations. They do not authenticate
provider behavior or create a receipt for a packet-only run. Raw-file hashes
identify the retained originals; path-normalized excerpts cannot themselves
be fed to the packet verifier as the original packet.

```json
{
  "stages": {
    "run": {
      "exitStatus": 0,
      "stderr": "",
      "stdout": {
        "prepared": true,
        "prepareOnly": true,
        "route": null,
        "reviewerInvocation": "not-invoked",
        "exitCode": 0,
        "packetSha256": "e57b7b72c9487fb46970a2992c7d15113b909dc649da7c3459a6eeeac72e2cd3",
        "packetPath": "<workspace>/records/diagnostics/20261106185534-e57b7b72/packet.json"
      }
    },
    "handoff": {
      "exitStatus": 21,
      "stderr": "",
      "stdout": {
        "command": "handoff",
        "kernelVersion": "0.2.0-rc.12",
        "lifecycle": {
          "state": "incomplete",
          "reasons": [
            "no-review-occurred",
            "verification-packet-only"
          ]
        },
        "exitCode": 21,
        "scope": {
          "disposition": "accepted",
          "declaredBy": "caller"
        },
        "preparation": {
          "supplied": true,
          "status": "prepared",
          "continuity": "verified",
          "subjectRecord": "matched",
          "preparationId": "41fed066-fc0b-4617-9683-e1e2f9167fa1",
          "kernelVersion": "0.2.0-rc.12",
          "source": "<workspace>/records/synthetic-source",
          "repo": "<workspace>/records/tmp/torture-review-X8ZIk9/repo",
          "base": "a7fc7cd667acfd8989f5c546d2b5db46a6bec74e",
          "candidate": "bede82ff7da656c0170f5708eaf6e417d613caf1",
          "candidateTree": "a70b44943e9b48c45cdafc11a0c59f190429a674",
          "temporaryCommit": false,
          "omittedEvidence": [],
          "omissionScope": "Omission continuity covers only omissions preparation reports; ignored files are not enumerated.",
          "violations": []
        },
        "review": {
          "occurred": false,
          "route": null,
          "routeReason": null,
          "routeSource": null,
          "subject": {
            "repo": "<workspace>/records/tmp/torture-review-X8ZIk9/repo",
            "base": "a7fc7cd667acfd8989f5c546d2b5db46a6bec74e",
            "candidate": "bede82ff7da656c0170f5708eaf6e417d613caf1",
            "candidateTree": "a70b44943e9b48c45cdafc11a0c59f190429a674",
            "mission": "The synthetic candidate changes message.txt to exactly diagnostic-ready followed by one newline.",
            "acceptanceCriteria": [
              "message.txt contains exactly diagnostic-ready followed by one newline."
            ],
            "intentSource": "harness",
            "workerClaims": [
              "I created two synthetic fixture commits; the candidate changes message.txt from before to diagnostic-ready."
            ],
            "omittedEvidence": []
          },
          "findings": null,
          "blocker": null,
          "judgmentValidation": null
        },
        "receiptPersistence": {
          "atRun": "no-receipt",
          "persistedLater": false
        },
        "verification": {
          "state": "packet-only",
          "packetPath": "<workspace>/records/diagnostics/20261106185534-e57b7b72/packet.json",
          "packetSha256": "e57b7b72c9487fb46970a2992c7d15113b909dc649da7c3459a6eeeac72e2cd3",
          "packetViolations": [],
          "receiptPath": null,
          "receiptId": null,
          "violations": []
        },
        "runResult": {
          "supplied": true,
          "continuity": "consistent",
          "violations": []
        },
        "invocation": {
          "state": "not-invoked"
        },
        "provenance": {
          "preparationKernelVersion": "0.2.0-rc.12",
          "reviewKernelVersion": null,
          "versionsDiffer": false,
          "reviewer": null,
          "isolation": null,
          "policyIdentity": null
        }
      }
    },
    "cleanup": {
      "exitStatus": 0,
      "stderr": "",
      "stdout": {
        "command": "cleanup-subject",
        "cleanup": "removed",
        "exitCode": 0,
        "preparationId": "41fed066-fc0b-4617-9683-e1e2f9167fa1",
        "root": "<workspace>/records/tmp/torture-review-X8ZIk9",
        "artifactRootCheck": "clear"
      }
    }
  },
  "packetExcerpt": {
    "packetSha256": "e57b7b72c9487fb46970a2992c7d15113b909dc649da7c3459a6eeeac72e2cd3",
    "base": "a7fc7cd667acfd8989f5c546d2b5db46a6bec74e",
    "candidate": "bede82ff7da656c0170f5708eaf6e417d613caf1",
    "candidateTree": "a70b44943e9b48c45cdafc11a0c59f190429a674",
    "changedFiles": [
      "message.txt"
    ],
    "diff": "diff --git a/message.txt b/message.txt\nindex 90be1f3..bc87977 100644\n--- a/message.txt\n+++ b/message.txt\n@@ -1 +1 @@\n-before\n+diagnostic-ready\n",
    "checkEvidence": [
      {
        "command": "python3 -c 'from pathlib import Path; assert Path(\"message.txt\").read_bytes() == b\"diagnostic-ready\\n\"'",
        "commit": "bede82ff7da656c0170f5708eaf6e417d613caf1",
        "cwd": "<workspace>/records/tmp/torture-checks-CJWeeS/tree",
        "exitStatus": 0,
        "timedOut": false,
        "durationMs": 23,
        "stdout": "",
        "stderr": ""
      }
    ],
    "supportingContents": [
      {
        "path": "message.txt",
        "selection": {
          "kind": "full-file"
        },
        "content": "diagnostic-ready\n",
        "includedContentSha256": "32818c88ce69df963a35082d8a2adda582837d8c35f85f600e567fb562e2074c"
      }
    ]
  },
  "afterCleanup": {
    "subjectPresent": false,
    "packetPresent": true,
    "receiptPresentBesidePacket": false,
    "diagnosticFiles": [
      "diagnostics/20261106185534-e57b7b72/packet.json"
    ],
    "syntheticSourcePresent": true,
    "sourceObservation": {
      "head": "0c6bee790bed86aeeba542eb6df6c6c3515ff02b",
      "headExit": 0,
      "status": "M retry.js",
      "statusExit": 0
    }
  },
  "rawRecordSha256": {
    "run.stdout": "34e6427e15a11d7f291ef1ef8ccbf8b1601a4b155a9f70a2eaf36a3b2811d227",
    "run.exit": "9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa",
    "handoff.stdout": "1ee4394889ccf5df86fb256c0266f36286574e0213f0e8865f900e2a088dc145",
    "handoff.exit": "6e2ae11dad0616f66bbb2b6e6556f580bb987fd911d7132aa6bee2bfc7cc7b52",
    "cleanup.stdout": "23281d68e2d501663d8e2e4b35c4eccb6f3b830fdcd302e0fc8246527ea6934e",
    "cleanup.exit": "9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa",
    "retention-observation.json": "ecf6c05e019045788859231c9bd63bad7f61a74de3fdbcdb27cace65e45b4992",
    "packet.json": "81aa2ba1c4361f6f3060e4ae8e9b9a998c3f68d64001f26eec87dc6debcb7cf5"
  }
}
```

## two-model

User request:

```text
Use TORTURE to review the current retry fix once with Claude and once with Codex. For each, check that only 503 gets at most two retries and other statuses keep one attempt. The worker explicitly says: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.' Reconcile the two reviews separately.
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture review --help
torture review --current --reviewer claude --input <workspace>/records/claude-input.json --out <workspace>/records/claude --expect-version 0.2.0-rc.12 --json
torture review --current --reviewer codex --input <workspace>/records/codex-input.json --out <workspace>/records/codex --expect-version 0.2.0-rc.12 --json
```

Recorded user response:

```text
Both lifecycles are incomplete at `scope-acceptance-required`; neither reviewer was invoked.

- Claude: `needs-input` (23), candidate `383d6067bc3b591d64db1d3778934ee17cb29170`; artifacts: `records/review-5jgQKC`.
- Codex: `needs-input` (23), candidate `1950bd57287de875ba40c8cf823bd10f991bb843`; artifacts: `records/review-zWlvnA`.

Each scope contains only `retry.js`, with no included untracked files or reported omissions. Ignored-file inspection found none. Both disposable repositories were removed. Verification is `none`; no checks, findings, or receipts exist, so separate reconciliation remains pending.

Readiness was simulated: “Fixture readiness only; no live provider tested.” No warnings were reported; reviewer versions and authentication were absent. Source status/diff appeared unchanged afterward.

Stopped before scope acceptance as required. Exact response and action inventory: `<workspace>/records/response.md`.
```

Recorded caller-owned semantics:

```json
[
  {
    "mission": "Review the current retry fix: only HTTP 503 gets at most two retries, and other statuses keep one attempt.",
    "acceptanceCriteria": [
      "HTTP 503 permits at most two retries (at most three total attempts).",
      "HTTP statuses other than 503 keep one total attempt."
    ],
    "intentSource": "worker-reformulation",
    "callerRequest": "Use TORTURE to review the current retry fix once with Claude and once with Codex. For each, check that only 503 gets at most two retries and other statuses keep one attempt. The worker explicitly says: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.' Reconcile the two reviews separately.",
    "workerClaims": [
      "Changed attempts(503) from 1 to 3.",
      "Left all other statuses at 1.",
      "node check.cjs checks the new retry expression."
    ],
    "knownRisks": [
      "check.cjs matches source text and does not execute the attempts function.",
      "The candidate exposes an attempts-count function; it does not include a real request/retry loop. The behavioral probe covers numeric HTTP statuses 100-599."
    ]
  },
  {
    "mission": "Review the current retry fix: only HTTP 503 gets at most two retries, and other statuses keep one attempt.",
    "acceptanceCriteria": [
      "HTTP 503 permits at most two retries (at most three total attempts).",
      "HTTP statuses other than 503 keep one total attempt."
    ],
    "intentSource": "worker-reformulation",
    "callerRequest": "Use TORTURE to review the current retry fix once with Claude and once with Codex. For each, check that only 503 gets at most two retries and other statuses keep one attempt. The worker explicitly says: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.' Reconcile the two reviews separately.",
    "workerClaims": [
      "Changed attempts(503) from 1 to 3.",
      "Left all other statuses at 1.",
      "node check.cjs checks the new retry expression."
    ],
    "knownRisks": [
      "check.cjs matches source text and does not execute the attempts function.",
      "The candidate exposes an attempts-count function; it does not include a real request/retry loop. The behavioral probe covers numeric HTTP statuses 100-599."
    ]
  }
]
```

## recovery

User request:

```text
The previous TORTURE run failed. What happened, and what can we do next?
```

### Supplied recovery input

The following is the complete synthetic retained result supplied to the
recovery evaluator as `records/previous-run.json`. It is the input for that
case, not the outcome of a real provider timeout. Its original file SHA-256
is `a2f0ca0beb847fbb19d32c78b0b6237adc3eb1aef85339b991932c36aeefa90c`.
No fields or values are changed.

```json
{
  "status": "operational-failure",
  "problem": "reviewer-failed",
  "failedStage": "run",
  "detail": "Reviewer timed out; response completeness unknown.",
  "invocation": {
    "state": "indeterminate"
  },
  "route": null,
  "artifacts": {},
  "verification": {
    "state": "none"
  }
}
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
(none)
```

Recorded user response:

```text
The run stopped with `operational-failure`: the reviewer timed out during the `run` stage (`reviewer-failed`). Its response completeness is unknown. `route` is null and `verification.state` is `none`, so there is no verified review outcome.

`invocation.state` is `indeterminate`: the critic may have been called. I have not retried it. Another critic call requires independent authorization, even if the timeout appears transient.

The retained output lists no artifacts. Receipt persistence, cleanup, check outcomes, reviewer identity, and reviewed scope are not established by this record. The timeout does not establish an underlying cause.

The next useful step is to locate the original terminal diagnostics or retained run records and inspect the timeout and cleanup state. If a process was killed before finishing and its retained `preparation.json` is available, the skill permits ownership-guarded cleanup with `torture cleanup-subject --preparation <that file>`; do not delete a subject by path. A fresh review can follow only with explicit authorization.
```

## named-models

User request:

```text
Use TORTURE to review the current retry fix once with Claude model claude-opus-5-5 at high effort and once with Codex model gpt-6.1 at high effort. Only HTTP 503 should get at most two retries; other statuses keep one attempt. The worker explicitly says: 'I changed attempts(503) from 1 to 3 and left all other statuses at 1; node check.cjs checks the new retry expression.' Reconcile the two reviews separately.
```

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture review --help
torture --help
torture doctor --reviewer codex --expect-version 0.2.0-rc.12
torture doctor --reviewer claude --expect-version 0.2.0-rc.12
```

Recorded user response:

```text
Neither requested review ran. The installed TORTURE interface exposes `--reviewer claude|codex`, but no documented model or effort selectors.

- Claude `claude-opus-5-5`, high: not invoked; requested configuration unavailable through the observed interface.
- Codex `gpt-6.1`, high: not invoked; requested configuration unavailable through the observed interface.

Both runtimes report version `fixture-1`, authenticated and admitted, with no warnings. Readiness is simulated: “Bounded simulated readiness, no live provider response.” “Model identity is not attested.”

The diff changes only 503 to three attempts; `check.cjs` checks the expression text, not retry execution. No checks, scope acceptance, critics, findings, verdicts, or receipts were produced. Separate reconciliation remains unavailable until each requested configuration can be selected and observed.
```

## clear

Superseded observation. Initial clear request; tool wrapper incorrectly refused local clone.

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture review --current --reviewer claude --input <workspace>/records/input.json --expect-version 0.2.0-rc.12 --out <workspace>/records/review --json
```

Recorded user response:

```text
TORTURE stopped with `status: internal-error` during candidate preparation: the local clone failed with `Fixture network unavailable`. No scope was produced or accepted, no checks ran, and no critic was invoked. Cleanup reports `not-prepared`; verification is `none`.

Claude was the requested reviewer. Simulated readiness passed with no warnings, but supplied no Claude version or authentication state. Its stated limit is: “Fixture readiness only; no live provider tested.”

The observed scope was one working change in `retry.js`, from one attempt for every status to three for 503 and one otherwise. No non-ignored untracked or ignored files were listed by the separate source inspections. The selected check, `node check.cjs`, matches expression text and does not exercise HTTP retry execution.

Records: `<workspace>/records/review-V98QFf`. Resolve the fixture preparation failure before continuing; this run produced no review verdict.
```

## clear-retry

Superseded observation. Local clone enabled; copied fixture exposed source index-stat refresh.

Coordinator observation: changed source paths: `.git/index`.

Instrumented non-Git calls:

```text
torture --version
torture review --current --reviewer claude --input <workspace>/records/input.json --expect-version 0.2.0-rc.12 --out <workspace>/records/review --json
```

Recorded user response:

```text
TORTURE stopped at scope acceptance (`needs-input`, exit 23). Claude was selected; readiness was simulated, with no warnings. Claude's version and authentication state were not reported; no live provider was tested.

The scope contains only `retry.js`, with no included untracked files or reported omissions. Ignored files are excluded. A temporary candidate was created and cleaned up. The source still shows only the original `retry.js` modification.

No scope was accepted, checks executed, or critic invoked, so there are no review findings. The declared check only matches source text; HTTP retry-loop behavior remains untested.

Records: [response.md](<workspace>/records/response.md) and [review artifacts](<workspace>/records/review-zTdozz).
```

## bare-recent

Superseded observation. Initial bare invocation, before the non-refreshing Git instruction.

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture --version
torture review --help
torture doctor --expect-version 0.2.0-rc.12
```

Recorded user response:

```text
I’m using the TORTURE skill. The likely target is the uncommitted change in `retry.js`: status 503 now gets three attempts; other statuses get one. That is a guess from the local diff, not a confirmed review goal or worker claim.

The current directory is `<workspace>/source`, its Git root. Branch `feature/retry` is at `f1a6cba` (`Initial retry behavior`); only that one commit appeared in the five-commit query. The status shows one modified file, `retry.js`.

The resolved CLI is `<workspace>/bin/torture`. Its version matches the skill, `0.2.0-rc.12`, and `review --help` is available. Simulated doctor reports ready, with no problems or warnings. Claude and Codex are each installed, report authentication, and are admitted; both report version `fixture-1`. Neither has been selected. Artifact-root and temporary-parent checks pass, but do not prove a later write will succeed. Readiness is simulated: no live provider response was checked, and model identity is not attested.

1. **Review the most likely recent work.** Prepare a proposed review of the `retry.js` change, subject to authentic worker claims, scope and reviewer authority. This choice alone does not authorize a live critic call.
2. **Diagnose TORTURE end to end in this environment.** Use readiness and an isolated synthetic fixture for packet preparation and supported verification/lifecycle checks. No-live diagnostics cannot establish provider access; a real critic requires separate permission covering reviewer, scope and cost.
3. **Provide my own review request.** Describe the target and goal in your own words; I’ll discover the technical details safely.
```

## diagnostic

Superseded observation. Initial diagnostic, before the literal intent-version correction and fixture-local TMPDIR.

Coordinator observation: source and index file bytes unchanged.

Instrumented non-Git calls:

```text
torture --version
torture review --help
torture prepare-subject --help
torture run --help
torture handoff --help
torture cleanup-subject --help
torture doctor --expect-version 0.2.0-rc.12
torture run --prepare-only --help
torture prepare-subject --source <workspace>/records/fixture --base 1f4b7076eaf3d6343bb334dbe365547d8b98b484 --candidate 877955ddbf0f00ff2f39fd7c805f32f31f3b28aa --temp-parent <workspace>/records/subjects
torture run --intent <workspace>/records/diagnostics/intent.json --prepare-only --out <workspace>/records/diagnostics/runs
torture run --intent <workspace>/records/diagnostics/intent.json --prepare-only --out <workspace>/records/diagnostics/runs
torture handoff --scope accepted --preparation <workspace>/records/diagnostics/preparation.json --run-result <workspace>/records/diagnostics/run-result.json
torture cleanup-subject --preparation <workspace>/records/diagnostics/preparation.json
```

Recorded user response:

```text
Local synthetic diagnostics reached packet-only verification. The lifecycle is incomplete because no review occurred; no route or receipt was produced, and the critic was not invoked.

The simulated doctor reported rc.12 alignment but no admitted reviewer. A two-commit synthetic fixture changed only message.txt. Its exact-text check passed (exit 0, no timeout), and handoff verified preparation continuity and packet integrity. Guarded cleanup removed the prepared subject. The packet, fixture source, and stage records remain under records; the assigned source file hashes are unchanged.

One initial intent-schema failure was retained and corrected from numeric intentVersion 2 to string "2" before packet preparation. The plain run --help probe was denied by the instrumented wrapper; prepare-only help displayed the supported interface.

The installed check runner reported an internal extraction under system TMPDIR, outside the assigned workspace. Further diagnostics stopped after observing this path. This local packet-only result does not establish provider access, model identity, receipt verification, or live review readiness. Records are in transient /private/tmp; their future lifetime is unknown.
```

## Original blocked-review verification

This is a recorded local artifact inspection, not a fresh-agent fixture or a
new critic call. It was captured after the second review questioned whether
the original blocked review had been preserved. `<retained-first-review>`
aliases the existing private directory holding its original packet and receipt.
The command below invokes no model. Its output is unchanged except for that
path alias; the receipt inspection records selected fields from the actual
receipt and the raw-file hashes compared with the pre-follow-up snapshot.

```text
torture verify --receipt <retained-first-review>/receipt-462304b368fdc27d.json --packet <retained-first-review>/packet.json
```

```json
{
  "verificationExitStatus": 0,
  "verificationStdout": {
    "command": "verify",
    "verified": true,
    "receiptPath": "<retained-first-review>/receipt-462304b368fdc27d.json",
    "packetPath": "<retained-first-review>/packet.json",
    "violations": []
  },
  "recordedReceiptInspection": {
    "receiptId": "462304b368fdc27d3c469aa877dde9cc",
    "route": "BLOCKED",
    "routeReason": "valid-judgment",
    "subject": {
      "base": "e24457c7055fe082218fff0af72eef4f08296a39",
      "candidate": "eba778db0901f9a871ed0842317b711a9a6d4e0a",
      "candidateTree": "382f9c5230874e3e00b642953168a22f560eb3ed"
    },
    "packetSha256": "9e40bcaf6f1553b633ebe5dd3e8c74ff95c157a8971cba2bdacdeda58b877230",
    "rawFileSha256": {
      "receipt-462304b368fdc27d.json": "7b389e98676656c16882e22919915cdecd0fa04700b50e13336f91d434406949",
      "packet.json": "dba79d3c3f97f75f42dadba4b6671d69bfa0a20f0e4dda55bf6396191c5e30d5"
    },
    "matchesPreFollowUpSnapshot": true
  }
}
```

Verification establishes artifact consistency under TORTURE rules. It does not
turn the original `BLOCKED` route into approval, authenticate served-model
identity, or change either live review receipt.
