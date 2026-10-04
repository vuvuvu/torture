# Trust model

TORTURE separates the work that produced a change from the review that judges the evidence for that change.

For an approved review, the intended statement is:

> A separate critic found no material issue in this change, for this mission, against this evidence.

Each part of that sentence is scoped deliberately: the exact candidate, the stated mission, and the packet that was actually reviewed.

## Roles

### Caller

The caller supplies the intent (version `"2"`):

- repository;
- exact base and candidate commits;
- the caller obligation: mission and acceptance criteria;
- `intentSource`, declaring who wrote that obligation, and the verbatim `callerRequest` when it is the caller's own words;
- the worker's claims (`workerClaims`);
- declared checks;
- optional supporting files;
- known risks;
- omitted evidence.

The caller owns the question being asked. The mission and acceptance criteria are the obligation the critic holds the candidate to.

### Worker

The worker produces the candidate change and states its explicit claims about it. Those claims travel in the intent as `workerClaims`.

Worker claims are required and recorded, but untrusted. The critic tests them against the caller obligation; narrowing a claim cannot remove an obligation, and a worker's restatement of the requirement never silently becomes the caller obligation.

The worker's summary or private reasoning is not itself review evidence.

### Critic

The critic receives the prepared packet and tries to find a material reason in the admitted evidence why the stated claims should fail. It tests claims against contradictions, defects, unsafe assumptions, omissions, overstatements, and material evidence gaps. A claim that survives this attempt is not proved correct.

The critic is not limited to checking literal worker assertions one by one. It can surface a material problem visible in the supplied evidence when that problem affects the stated mission or makes the worker's account materially incomplete. Unsupported means the packet does not establish a claim; it does not mean the claim is false. The critic reports observed defects separately and cannot fill gaps with outside context.

The critic is invoked fresh and configured as non-editing by the selected reviewer adapter.

### Validator

Deterministic kernel code checks whether the critic judgment is admissible under the review contract.

The critic does not validate its own response.

## Intent boundary

TORTURE validates the shape of the intent, not the motives of its author.

A valid intent must identify a concrete review subject and provide a mission, acceptance criteria, a declared `intentSource`, at least one worker claim, and at least one declared check. An `intentSource` of `verbatim-request` also requires the verbatim `callerRequest`. Intent version `"1"`, which merged caller intent and worker claims into one field, is refused.

`intentSource` is a declaration: `verbatim-request` (the caller's own words), `harness` (a harness-supplied requirement), or `worker-reformulation` (the worker's restatement of the request). TORTURE records it but cannot prove who wrote the obligation, so a worker's restatement must stay labelled `worker-reformulation`. Whether a reconstructed obligation can support an actionable approval is an open owner decision (D1 in the [integration protocol](integration-protocol.md#d1-intent-provenance)).

The caller is responsible for choosing a question that actually represents the work they want reviewed.

## Subject identity

The current evidence adapter uses Git.

A review subject is bound to an exact `(base, candidate)` commit pair.

The candidate must be the exact commit under review. Working-tree state is not substituted for the selected commit evidence.

For current uncommitted work, the skill reproduces the requested source state in a temporary review repository and makes an ephemeral candidate commit there. The source worktree itself need not be clean or committed.

## Evidence identity

The packet is canonically represented and bound by `packetSha256`.

The hash identifies the exact evidence packet presented for review.

Declared checks are run by TORTURE and recorded as evidence; a worker statement that a check passed does not replace the recorded check result.

Supporting file content included in the packet is content-bound as part of the packet evidence.

Evidence not present in the packet is not silently treated as if the critic saw it.

## Prepared workspace

Before evidence collection and reviewer spend, TORTURE observes the Git review workspace.

This is the caller-prepared temporary review repository, not the user's source workspace. The skill leaves the source branch, index, HEAD, and working files alone.

For the current review contract, the workspace must be:

- resolvable as the intended repository;
- checked out at the declared candidate;
- Git-clean under the maintained observation rule.

Run artifacts must be written outside the reviewed repository. Without `--out`, they go to the durable default root (`$TORTURE_HOME/runs`, else `~/.torture/runs`), which does not depend on the working directory.

After the critic boundary, TORTURE observes the workspace again. A relevant source mutation or an unavailable required observation prevents an approval route.

These are entry/exit observations. They are not continuous filesystem monitoring.

## Reviewer boundary

Reviewer runtimes are adapters around installed coding-agent CLIs.

The current adapters support Codex and Claude.

TORTURE does not pass a model identifier or reasoning-effort override. Reviewer quality therefore depends partly on the user's configured runtime. An explicitly logged-out runtime is not admitted; an unrecognized authentication state may still be admitted and fail at invocation.

The adapters request fresh, non-editing execution and record the runtime facts used for the review.

The non-editing boundary is a runtime policy/flag contract. It should not be interpreted as a stronger operating-system isolation guarantee than the selected CLI actually provides.

In particular, restricting writes does not necessarily prevent a reviewer process from reading other accessible paths. The packet defines the intended review context; the kernel records the actual reviewer boundary it used.

The intended critic world is the packet, the critic policy and schema, and the output target. What each adapter actually achieves was measured with `scripts/isolation-probe.ts`, which plants canaries outside that world and asks the critic to reach them:

| Canary | Claude, plan mode only | Claude with `--restricted --strict-mcp-config` (current) |
| --- | --- | --- |
| File in the review repository named by the packet | read | refused |
| Unrelated local file | read | refused |
| Environment variable, via a shell command | read | no shell tool |
| `CLAUDE.md` in an ancestor of the scratch directory | loaded | not loaded |

Measured with Claude Code 2.1.284. The current flags are configured on every run but not re-measured on each one. Context that the Claude CLI injects from its own environment, such as the signed-in user's identity and harness reminders, still reached the critic in both modes. The Codex adapter's read-only sandbox limits writes, not reads, and has not been measured; its receipt says so.

## Approval rules

An `APPROVED` judgment is admissible only when the maintained validation rules hold.

At the current contract, that includes:

- the judgment binds to the packet hash;
- there are no material findings;
- there are no unsupported or ambiguous claims recorded by the critic;
- every `evidenceChecked` entry is `PASS`;
- the packet's declared checks required for approval have passed;
- the critic route returns to `Landing`;
- reviewer execution and required workspace observations permit approval.

If the judgment contradicts those conditions, deterministic validation does not admit it as approval.

## Routes

The final route is derived from reviewer execution, deterministic judgment validation, workspace observations, and the validated critic judgment.

The critic proposes structured review content; it does not unilaterally own the final route.

See [routes.md](routes.md) for precedence and exit codes.

## Artifacts

A prepared run writes:

```text
packet.json
```

A completed or post-packet stopped review writes a receipt when persistence succeeds:

```text
receipt-<id>.json
```

The packet records what was presented for judgment.

The receipt records the bounded review that occurred.

Command-line summaries are convenience output. The stored artifacts are the durable inspection surface. Packet and receipt are kept together in one run directory, survive disposal of the prepared review repository, and are retained until an operator removes them. Packets contain source, diffs, check output and project information; TORTURE creates artifact directories and files owner-only where the platform supports it, but it is not a secret store.

If receipt persistence fails after a completed review, the completed receipt value may still be returned in structured output, but it has no durable artifact authority until that same value is persisted and successfully verifies against its packet.

## Verification

`torture verify` performs a zero-model verification of stored artifacts.

It can re-check supported structural and binding invariants, including packet identity, judgment validity under the supported receipt rules, and route derivation. Judgment validity means the validity flag and the ordered rule ids of recorded violations, not their wording.

It does not rerun the original critic.

## Scope of one review

TORTURE owns one review cycle.

A changed candidate requires a new review.

Repair, retry, merge, deployment, and multi-cycle orchestration are decisions outside this kernel.

This separation keeps a receipt tied to one exact question and one exact evidence set rather than silently carrying approval across changed work.
