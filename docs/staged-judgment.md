# Opt-in assessment then judgment

This page describes TORTURE 0.3.2.

The default critic path remains one fresh call. `run` and `review` accept
`--staged-judgment` for Claude only, with explicit `--reviewer-model`,
`--reviewer-effort`, `--reviewer-timeout-ms`, and `--reviewer-max-budget-usd`.
Codex refuses this opt-in. Prepare-only runs no critic and refuses critic
options at the CLI. The high-level review scope token binds the mode and total
timeout and estimated spend budget as well as the existing model/effort/input.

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

Native CLI 2.1.358 help and public CLI/session/headless references were inspected.
On 30 December 2026 two live reviews of one frozen packet (Claude Code 2.1.358,
Opus 5.6, high) completed both processes: `--resume` kept the session identity
under the changed schema, the resumed cost total included the first process,
both receipts verified, and the project purge completed. The packet was replayed
through `runCycle`, so the `run` and `review` commands themselves, declared
checks and the source mutation gate have only been exercised offline in this
mode. No isolation probe was repeated.

Those two reviews agreed on 10 of 11 obligation labels and on the route. They
differed on criterion:2 (FAIL, then PASS), although both assessments recorded
the same counterexample: the difference arose in the judgment. The assessment
must therefore say whether each adverse case is within the obligation's wording
and whether the obligation depends on each missing proof, and the judgment must
answer each of those items in its verdict. These are instructions to the critic;
the kernel does not check them and derives no label from them. In one live run
each on that packet and on a PQueue packet, the verdicts answered every recorded
item. The curl assessment, however, never recorded the counterexample. When an
argument from order or invariance supports an obligation worded for every case,
the assessment is therefore also told to cite the line that guarantees each
premise it needs, and to record an unguaranteed one as missing proof. That can
make a gap visible; it cannot ensure that every gap is found.

Two identical PQueue reviews then judged the same indirect evidence against one
claim as UNSUPPORTED and as FAIL, while the code that would settle it was not in
the packet. In this mode only, the judgment is told that FAIL needs a
contradiction the shown evidence establishes; a suggested one is UNSUPPORTED,
with the contrary evidence cited and what would settle it named. It is also told
that an untrue claim is not by itself an IMPLEMENTATION_DEFECT. The critic still
chooses every result. The shared contract in `prompts/critic.md`, and so the
default review, is unchanged.

The retained curl C baseline is historical stream-harness N=3, criterion:2
PASS → FAIL → PASS; B is UNSUPPORTED → UNSUPPORTED → PASS, all LOOP. It shows
semantic divergence after equal recorded evidence reads and before validation,
not a true oracle or complete provider-context equality. Sequencing is the
owner's design premise. The goal is consistency and repeatability, not approval
rate or usefulness. Use the exact frozen baseline for a separately authorized
live smoke/repetition; do not rebuild it.

Public native interfaces:
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/sessions
- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/env-vars
- https://code.claude.com/docs/en/claude-directory
