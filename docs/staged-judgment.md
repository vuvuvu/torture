# Opt-in assessment then judgment

This page describes TORTURE 0.4.0-rc.1. This experimental option is absent
from 0.3.2 and unsupported inside Claude Code sessions, including cloud sessions.

By default the critic is called once, and nothing on this page applies.
`--staged-judgment` asks Claude to assess the evidence first and to judge it in
a second process. It is for Claude only. `run` and `review` accept it:

```sh
torture review --base main --input review.json --reviewer claude \
  --staged-judgment --reviewer-model <model> --reviewer-effort high \
  --reviewer-timeout-ms 1800000 --reviewer-max-budget-usd 5
```

The model, effort, timeout and budget options are all required. The
`TORTURE_REVIEWER_TIMEOUT_MS` variable does not stand in for the timeout
option. `--reviewer codex` is refused, and so is `--prepare-only`, which runs no
critic. The scope token of `torture review` binds the mode, the total timeout
and the total budget, so repeat them on the accepting call.

Run it from a plain terminal. A process started inside a Claude Code session
inherits variables such as `CLAUDECODE` that tie it to that session, and the
option is then refused with `reviewer-configuration-unsupported` before any
check or critic runs. The bundled skill does not offer the option.

## How it runs

This mode executes two CLI processes in one fresh logical critic session.
Assessment starts with a new UUID through `--session-id`; judgment explicitly
continues it with `--resume`. Each process receives the same restricted tools,
permission mode, MCP restriction, model and effort. No worker conversation is
resumed. Inherited controls that alter session retention or continuation are
refused. Authentication is unchanged; no credentials or native session
transcripts are copied or parsed by TORTURE.

The first process returns a complete assessment for every exact obligation:
scope/qualification, concrete supporting and adverse evidence/counterexamples
with applicability, missing proof, concise evidence-linked inference, and
explicit self-check/correction/affirmation. It has no final verdict/status or
route field. The kernel checks shape, coverage and identities, not the truth
of that assessment. Its self-check is internal to this first process; this
variant does not externally observe assessment and self-affirmation separately.

Raw returns are captured by phase before parsing. Before judgment can start,
the validated assessment is exclusively written, fsynced and read back at
`assessment.json`, and its hash, packet/session identity and first policy/raw
identity are sealed in `assessment-seal.json`. The judgment prompt names
`assessment.json` and its exact SHA-256; the original packet and readable view
remain available. Admitted input bytes and source state are checked between
processes, and input/assessment bytes are checked again afterward.

The second process returns the complete existing judgment inside a plain
object envelope that binds the assessment hash, session and packet. It authors
the route; the existing final semantic validator and deterministic route
precedence still apply. If it reports material assessment inconsistency, the
diagnostic is preserved, the judgment is not admitted, and no retry, third
phase or automatic correction runs. Malformed, substituted, failed, unknown,
unpersisted, over-budget or timed-out phase results cannot approve.

One deadline covers both model processes. The second process gets only the
remaining time and estimated budget after the first reported cost. Missing or
invalid cost accounting prevents continuation. Native `--max-budget-usd` is a
client-estimate stop threshold, not a hard billing ceiling: the CLI can overshoot
it, and actual charges can differ. A reported overspend blocks the result.
Effective effort remains unknown when the CLI does not report it.

Only this opt-in emits receipt 1.7 with versioned phase provenance. Receipt
verification checks phase/artifact/continuation consistency, not authenticity
of execution or semantic truth. Existing receipts 1.0–1.6 remain supported and
cannot claim phase provenance. Default calls still emit 1.6.

After either outcome, the pinned native CLI is asked to `purge` the unique
scratch project; failure blocks any actionable judgment and records the
workspace needing cleanup. The scratch working directory is then removed.
Native purge covers project transcripts, memory, task/debug/file-history
entries and matching prompt history; it does not cover CLI temporary scratchpads
or global backups. The offered tools cannot create scratchpads. These remain
configured permission-policy boundaries, not an OS sandbox.

## What the critic is told

The shared contract in `prompts/critic.md` is unchanged, and so is the default
review. Only this mode adds these instructions:

- The assessment says whether each adverse case is within the obligation's
  wording, and whether the obligation depends on each missing proof.
- When an argument from order or invariance supports an obligation worded for
  every case, the assessment cites the line that guarantees each premise, and
  records an unguaranteed one as missing proof.
- The judgment answers each adverse case and missing proof in its verdict.
- FAIL needs a contradiction that the shown evidence establishes. A suggested
  one is UNSUPPORTED, with the contrary evidence cited and what would settle it
  named. Missing proof alone is never FAIL.
- An untrue claim is not by itself an `IMPLEMENTATION_DEFECT`.

The critic still chooses every result. The kernel does not check that it
followed these instructions and derives no label from them.

## What has been tested

On 30 December 2026, with Claude Code 2.1.358 and Opus 5.6 at requested effort
`high`, the final instructions were run three times on two small packets with
known answers: one packet twice and another once. All 20 obligation results
matched the known answers, and the repeated packet got the same results both
times. The receipts verified, `--resume` kept the session identity and the
project purge completed.

That is little evidence, and it has these limits:

- Earlier single-call reviews also got both packets right. These runs do not
  show that this mode is more accurate than the default.
- The FAIL and UNSUPPORTED instruction was written after a disagreement on one
  of those packets. The other packet was easy and had no unproven obligation.
- A larger packet stays unresolved. Under earlier instructions its reviews
  differed on some obligations and one missed a known counterexample. It was
  not run with the final instructions.
- The live runs replayed saved packets through `runCycle`. The `torture run` and
  `torture review` commands, declared checks and the source mutation gate have
  been exercised in this mode only offline, with a stub in place of Claude.
- Claude Code did not report the effort it used, and no isolation probe was
  repeated.

Nothing here guarantees a correct judgment. Read the critic's evidence.

Public native interfaces:
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/env-vars
- https://code.claude.com/docs/en/claude-directory
