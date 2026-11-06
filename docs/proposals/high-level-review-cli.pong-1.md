# PONG: Independent challenge

## Review identity and limits

The host reports this reviewer as Claude Opus 5.5 (`claude-opus-5-5`). I cannot independently confirm which model the provider actually served. The proposer's identity (`gpt-6.1-sol`) is also self-reported in the PING frontmatter. I reviewed only the frozen PING text. I read no code and ran no commands or tools. Every statement about baseline behaviour below comes from the packet's own dated observations, and anything outside them is marked as unknown. This review is advisory only.

## Understanding of the proposed decision

The proposal adds one `torture review` command, built from `src/review.ts` and `src/review-cli.ts`. It calls the existing exported functions in order: doctor, prepare, persist, scope gate, intent bind, one cycle, handoff, cleanup in a `finally` path, and a terminal record. The caller supplies semantic intent. TORTURE binds the identity fields. Scope is accepted interactively or through `--accept-scope`, and each reported omission needs its own `--accept-omission`. Route and findings are promoted only from artifacts that existing APIs have verified, and the critic is never retried.

## Material findings

**P-01: Noninteractive scope acceptance is given before the scope exists** (High / High; challenges *Scope authority*)
`--accept-scope` is passed on the command line before preparation runs. The caller is therefore accepting untracked paths and a candidate tree it has not seen. In `--current` mode with unrelated untracked work, a fresh agent that copies the documented `--json --accept-scope` example will send that work to the critic without anyone looking at it. Help text telling the caller to "assess" the scope cannot be enforced. This mostly answers Q1: per invocation, the delegation is not meaningfully bounded.
*Mitigation:* tie acceptance to what was actually shown, e.g. `--accept-scope=<digest>`, where the digest covers source, base, candidate tree and the included-untracked list. The first noninteractive run returns `needs-input` with that digest. A mismatch stops the run before checks and cleans up.
*Test:* add an untracked file between the run that reports the digest and the accepting run. It must be refused.

**P-02: `--accept-omission <reported text>` has the same problem, and exact text matching is fragile** (Medium-High / Medium)
Omission text is only known after preparation, so a noninteractive caller always has to run twice. Matching on the text also breaks on paths with whitespace or newlines, shell quoting, changes in wording between versions, and duplicate messages. *Unknown:* whether preparation emits stable omission identifiers. *Mitigation:* if it does, acknowledge by ID. If not, fold the omissions into the P-01 scope digest instead of adding a new schema.

**P-03: Exit 21 means two different things** (High / Medium; challenges *Result and failure contract*, Q3)
The PING keeps the route exits 0/20/21/22 and also assigns 21 to needs-input and operational failure. If 21 is already an existing route exit, a verified non-approved route can't be told apart from "nothing ran" by exit code. That is exactly the conflation Q3 asks about. *Unknown:* which route maps to 21 today. *Mitigation:* give needs-input and operational failure a separate code, or state that only the JSON `status` field is authoritative and test for that.
*Test:* a verified BLOCKED or ESCALATE run and a needs-input run must produce different exit codes, or the docs must say they don't.

**P-04: Interrupts and partial preparation can bypass cleanup** (High / Medium; challenges *Coordination and ownership*, Q2)
Node does not run `finally` blocks when SIGINT kills the process unless a handler is installed. The interactive scope prompt waits while the temporary subject exists, so Ctrl-C at that prompt is the most likely way a human interrupts a run, and it leaks the subject. Separately, cleanup needs the *complete* preparation result. If `prepareSubject` throws after creating the temporary root, the coordinator may never hold that result. *Unknown:* whether preparation cleans up after its own internal failures. *Mitigation:* add a SIGINT/SIGTERM handler that runs ownership-guarded cleanup and records a terminal state. Confirm or add self-cleanup inside preparation. Document SIGKILL as the remaining gap.
*Tests:* send SIGINT at the prompt, and inject a fault mid-preparation. Neither should leave an orphaned subject.

**P-05: Interactive prompting can hang agent callers** (Medium / Medium; challenges *Proposed interface*)
The trigger is "when terminal input is available", and some agent harnesses do allocate a PTY. A fresh agent that forgets `--json` could then block on a mission or scope prompt. *Mitigation:* prompt only when both stdin and stdout are TTYs and `--json` is absent, and add a `--no-input` flag. Alternatively make prompting opt-in for v1 (see below).

**P-06: The lifecycle directory keeps sensitive input with no stated policy** (Low-Medium / Medium)
The verbatim `callerRequest` and `workerClaims` are persisted outside the repo. Neither the permissions (e.g. 0700) nor a retention policy are stated. The PING says this is not a new receipt format, but in practice it is a new place where data lives, so its exposure should be stated.

**P-07: The summary layer can drift from the kernel** (Low / Medium)
The PING promises that nothing verified is rebuilt. The result-contract fields are still new code that can drift from the kernel over time. The stated falsifier ("verified summaries differ from durable artifacts") is good. It should be an automated equality test on every route, not a single real-agent observation.

## Important unknowns and missing evidence

- Which route currently maps to exit 21.
- Whether preparation cleans up after its own partial failures.
- Whether omissions have stable identifiers.
- Whether handoff verification depends on the subject still existing in a way that restricts the cleanup order. The PING claims an order but cites no evidence for it.
- The PR #31 baseline for manual operations is acknowledged as unmeasured, so the usability gain has no number behind it.
- Whether `--current --base main` (all branch commits plus dirty work) is the intended combined behaviour or something reached by accident.

## Better alternatives or smaller changes

Two smaller changes are available (Q4):
1. **v1 is noninteractive only.** `--input` is required, there are no prompts, and a run returns `needs-input` with a scope digest that includes the omissions. This removes most of `review-cli.ts`, eliminates P-05, and makes P-01, P-02 and P-04 easier to fix.
2. **Add an explicit `torture review --plan`.** It prepares, reports the scope and its digest, and cleans up without running checks or the critic. Both the agent path and the human path then make one bound acceptance decision.

Shelling out to the existing low-level commands remains the wrong choice, for the reasons the PING gives.

## Strongest counterargument to this critique

In committed mode, base and candidate are fixed commits, so the prepared scope is predictable from the arguments. Blind `--accept-scope` is therefore mostly safe there, and P-01 bites mainly in `--current`. Digest binding adds a second preparation, which in `--current` mode may itself capture a different tree. The PING already accepts reruns for omissions, though, so the extra cost of P-01's mitigation is mostly one round trip that callers already make.

## Provisional recommendation (proceed / revise / experiment / defer / reject)

**Revise.** The structure is sound: direct API composition, no retry, verified-only promotion, and a separate cleanup status. Before implementation, three things should change:
- scope acceptance bound to the scope the caller actually saw (P-01, P-02)
- a resolved exit-code meaning for 21 (P-03)
- interrupt and partial-preparation cleanup (P-04)

## What would change the recommendation

- **Toward proceed:** evidence that 21 is not an existing route exit, that preparation self-cleans, and a restriction of `--accept-scope` without a digest to committed mode.
- **Toward defer:** evidence that handoff verification can't complete before cleanup without restructuring the kernel.
- **Toward experiment:** if the real-agent test shows agents routinely reach PTY prompts or accept scope blindly, measure that first, before changing the design.
