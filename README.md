# TORTURE

**Torture the claim.**

TORTURE gives coding agents a separate, evidence-bound review step before work is treated as ready.

It is designed to be called by an agent or orchestration harness after a candidate change has been committed.

The caller describes what the change is supposed to do. TORTURE captures the exact Git evidence, runs the declared checks, gives the resulting packet to a fresh non-editing critic, validates the critic's judgment with deterministic rules, and returns a route plus a receipt.

```text
worker / coding agent
        │
        │ candidate commit + review intent
        ▼
     TORTURE
        │
        ├─ capture evidence
        ├─ run declared checks
        ├─ invoke separate critic
        ├─ validate judgment
        └─ record receipt
        │
        ▼
APPROVED / LOOP / BLOCKED / ESCALATE
        │
        ▼
calling agent or harness decides what happens next
```

The useful question is:

> Does the evidence support what is being claimed about this change?

The critic can also surface material problems visible in the packet when the worker's account leaves them unstated.

## Install

TORTURE requires:

- Node.js 24 or 26
- Git
- for live review, an installed and authenticated supported reviewer CLI:
  - Codex
  - Claude

Install it in the environment used by your coding agent or orchestration harness:

```sh
npm install --save-dev torture
```

Check the installed CLI:

```sh
npx torture --help
```

## Use it from an agent workflow

The normal caller is an agent or harness, not a human manually operating every review cycle.

After a worker has produced and committed a candidate change, the caller:

1. identifies the base and candidate commits;
2. states the mission and acceptance criteria;
3. declares the checks TORTURE should run;
4. discloses known risks and deliberately omitted evidence;
5. invokes one TORTURE review cycle;
6. consumes the returned route and receipt.

The reviewed repository must be Git-clean and checked out at the exact candidate commit, and review artifacts are written outside it. TORTURE returns `BLOCKED` when these conditions do not hold instead of cleaning up or checking out on its own. See [docs/trust-model.md](docs/trust-model.md) for the exact prepared-workspace rules.

The underlying command is:

```sh
npx torture run \
  --intent /absolute/path/to/intent.json \
  --out /absolute/path/outside/the/reviewed/repository
```

A review intent looks like:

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
  "supportingFiles": [],
  "knownRisks": [],
  "omittedEvidence": []
}
```

For the complete caller contract, including what the invoking agent should do before and after each route, see [Calling TORTURE from an agent](docs/calling-torture.md).

## Results

TORTURE returns one of four review routes:

| Route | Meaning |
| --- | --- |
| `APPROVED` | No material issue was found for the stated mission against the supplied evidence. |
| `LOOP` | Concrete findings were found that can be repaired and reviewed in a new cycle. |
| `BLOCKED` | The review could not reach an admissible decision under the current evidence or execution state. |
| `ESCALATE` | A human-owned decision is required before the work should continue. |

The route does not itself authorize another repair, model call, retry, merge, or deployment. Those decisions belong to the calling workflow.

See [docs/routes.md](docs/routes.md) for the exact route semantics and exit codes.

## Review artifacts

A prepared review creates `packet.json`, the exact evidence presented to the critic.

A completed review also produces `receipt-<id>.json`, which records the reviewer provenance, critic judgment, deterministic validation, and final route.

The packet is what was judged. The receipt is the record of that bounded review.

## Inspect before a critic call

A caller can prepare the packet without invoking a critic:

```sh
npx torture run \
  --intent /absolute/path/to/intent.json \
  --out /absolute/path/outside/the/reviewed/repository \
  --prepare-only
```

Preparation still runs the declared checks and requires the same clean, exact-candidate workspace.

## Verify a receipt

Stored artifacts can be re-verified without another model call:

```sh
npx torture verify --receipt ./torture-runs/<run>/receipt-<id>.json
```

By default, TORTURE looks for `packet.json` beside the receipt.

You can also provide the packet explicitly:

```sh
npx torture verify \
  --receipt ./receipt.json \
  --packet ./packet.json
```

## Documentation

- [Calling TORTURE from an agent](docs/calling-torture.md) — the public invocation contract for agents and orchestration harnesses
- [Walkthrough](docs/walkthrough.md) — the single review cycle, stage by stage, with the rationale for each behavior
- [npm packaging and CI](docs/npm-packaging-and-ci.md) — the release-engineering protocol for building, packing, validating, and publishing
- [Architecture](docs/architecture.md) — the single-cycle design and component boundaries
- [Trust model](docs/trust-model.md) — what a review establishes and where its trust boundaries are
- [Routes](docs/routes.md) — route derivation, exit codes, and result semantics

## Development

```sh
npm ci
npm run check
```

Focused artifact-store concurrency check:

```sh
node tests/artifact-store-concurrency.ts
```

## License

Apache-2.0. See [LICENSE](LICENSE).
