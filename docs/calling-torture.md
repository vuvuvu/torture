# Calling TORTURE from an agent

This document defines how a coding agent or orchestration harness should invoke TORTURE.

It is consumer integration documentation, not an instruction set for developing the TORTURE repository.

TORTURE owns one review cycle. The caller owns the workflow around that cycle.

For a guided human-facing workflow, use the bundled [TORTURE skill](../skills/torture/SKILL.md). It prepares this contract on the user's behalf and distinguishes review-only requests from authorized repair loops.

## When to call it

Call TORTURE after a worker has produced a candidate change that is ready to be reviewed.

The candidate must be committed so the review can be bound to an exact Git subject.

```text
worker completes change
        │
        ▼
candidate commit exists
        │
        ▼
caller creates review intent
        │
        ▼
caller invokes TORTURE once
        │
        ▼
TORTURE returns route + receipt
        │
        ▼
caller decides what happens next
```

## Caller responsibilities

Before invoking TORTURE, the caller must know:

- repository path;
- base commit;
- candidate commit;
- review mission;
- concrete acceptance criteria;
- at least one declared check;
- any supporting files;
- known risks worth disclosing;
- evidence deliberately omitted from the packet.

The caller must also prepare the review workspace before invoking TORTURE:

- the repository must be Git-clean, including untracked files (`git status --porcelain --untracked-files=all` empty);
- the repository must be checked out exactly at the candidate commit;
- run artifacts must be written outside the reviewed repository.

TORTURE observes these conditions and returns `BLOCKED` when they do not hold; it never cleans, checks out, or repairs the workspace itself. See [docs/trust-model.md](trust-model.md) for what the prepared-workspace observation covers.

The intent should stand on its own. The critic should not need the worker's private conversation or reasoning to understand the review.

## Intent

Example:

```json
{
  "intentVersion": "1",
  "repo": "/absolute/path/to/repository",
  "base": "1111111111111111111111111111111111111111",
  "candidate": "2222222222222222222222222222222222222222",
  "mission": "Add retries for HTTP 503 responses without changing other response behavior.",
  "acceptanceCriteria": [
    "503 responses are retried at most twice",
    "successful responses are not retried",
    "other error responses retain their existing behavior"
  ],
  "checks": [
    {
      "command": "npm test"
    }
  ],
  "supportingFiles": [
    {
      "path": "src/retry-policy.ts"
    }
  ],
  "knownRisks": [],
  "omittedEvidence": []
}
```

`repo` is the absolute path to the Git repository.

`base` and `candidate` are full commit IDs. `candidate` must be the exact committed state under review.

`mission` should be a standalone statement of what the candidate is intended to accomplish.

`acceptanceCriteria` should be concrete conditions the critic can check against the packet.

`checks` are commands TORTURE runs against a clean extraction of the candidate.

The extraction contains the candidate's tracked files only — no `.git` directory and no preinstalled `node_modules`. Declared commands must arrange their own dependencies, for example by installing what they need as part of the command.

`supportingFiles` adds candidate files that should be embedded in the packet.

`knownRisks` discloses material risks already known to the caller.

`omittedEvidence` records evidence deliberately left outside the packet.

## Invoke one cycle

```sh
npx torture run \
  --intent /absolute/path/to/intent.json \
  --out /absolute/path/outside/the/reviewed/repository
```

Artifacts must land outside the reviewed repository. The default artifact directory is `torture-runs`, resolved against the caller's working directory, so invoking TORTURE from inside the reviewed repository selects a directory inside it, which TORTURE rejects. Pass an explicit `--out` when invoking from there.

Keep the intent file outside the reviewed checkout: an untracked `intent.json` inside the repository makes the workspace dirty, and committing it would change the candidate commit the intent names.

Optionally select a reviewer:

```sh
npx torture run \
  --intent /absolute/path/to/intent.json \
  --out /absolute/path/outside/the/reviewed/repository \
  --reviewer codex
```

```sh
npx torture run \
  --intent /absolute/path/to/intent.json \
  --out /absolute/path/outside/the/reviewed/repository \
  --reviewer claude
```

If no reviewer is named, TORTURE attempts to resolve an admitted installed runtime.

## Prepare-only

To build and inspect the packet without invoking a critic:

```sh
npx torture run \
  --intent /absolute/path/to/intent.json \
  --out /absolute/path/outside/the/reviewed/repository \
  --prepare-only
```

Preparation still runs declared checks, and the same workspace and artifact-placement rules apply: Git-clean repository at the exact candidate, artifacts outside it. A prepare-only result is not an approval.

## Consume the result

The CLI emits structured JSON. Consume the structured route rather than inferring success from prose.

The normal routes are:

```text
APPROVED
LOOP
BLOCKED
ESCALATE
```

Preserve the receipt or its path with the workflow decision that follows.

## After each route

### APPROVED

Interpret it narrowly:

> No material issue was found for this candidate, for this mission, against this evidence.

Proceed only within authority the caller already has.

`APPROVED` does not itself authorize merge, deployment, bypassing another approval requirement, or reuse for a changed candidate.

### LOOP

The receipt contains concrete findings suitable for repair.

Hand them back to a worker only if the surrounding workflow already authorizes repair.

After repair, create a new candidate commit and a new review intent. Run another TORTURE cycle only if another review is authorized.

Do not interpret `LOOP` as an instruction to automatically spend another model call.

### BLOCKED

Surface the blocking condition.

Inspect `routeReason`, validation violations, reviewer execution information, and critic findings where present.

Do not reinterpret `BLOCKED` as approval.

### ESCALATE

Return the decision to the human or other explicitly authorized decision-maker.

Do not have the worker invent an architecture, policy, safety, or specification decision merely to clear the route.

## Authority boundary

TORTURE returns review information. It does not grant workflow authority.

A route alone does not authorize:

- editing source;
- creating a repair commit;
- retrying the critic;
- invoking another model;
- merging;
- deploying;
- changing requirements.

Do not implement an unconditional "repeat until APPROVED" loop merely because TORTURE exposes `LOOP`.

## Changed candidate, new review

A receipt belongs to one exact review subject and packet.

If the candidate changes, the previous approval does not transfer.

If the mission or acceptance criteria materially change, construct a new intent.

If important evidence changes, create a new review rather than changing the meaning of an old receipt.

## Artifacts

After preparation succeeds:

```text
packet.json
```

After a completed review, when persistence succeeds:

```text
receipt-<id>.json
```

## Verify stored artifacts

```sh
npx torture verify --receipt ./receipt.json
```

Or provide both artifacts explicitly:

```sh
npx torture verify \
  --receipt ./receipt.json \
  --packet ./packet.json
```

Verification re-derives supported artifact invariants without another critic call. It does not repeat the semantic review.

## Minimal caller contract

```text
BEFORE
  produce exact candidate commit
  construct honest standalone intent
  declare meaningful checks

CALL
  invoke TORTURE once

AFTER
  consume structured route
  preserve receipt
  act only within existing workflow authority
  require a fresh review for a changed candidate
```
