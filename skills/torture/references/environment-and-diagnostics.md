# Environment discovery and diagnostics

Skill version 0.4.0-rc.1. This reference must match the `skillVersion` in `SKILL.md` and the installed CLI.

## Bare invocation

A bare skill name or request with no review target or goal starts a chat interaction. This is not `torture review --interactive`, which is only for a human terminal. Noninteractive CLI calls still return structured `needs-input` without prompting.

### Observe before offering a review

Use accessible, non-destructive interfaces only. Keep the scan within the current project and explicit conversation context. Stop at the first actionable limit on each probe; report unavailable information rather than searching unrelated projects, the home directory or invisible session history.

- Establish the working directory and whether it belongs to a Git repository. If so, inspect the root, branch/HEAD, concise status and about five recent commits. Inspect a diff summary, then only the relevant local diff or files needed to describe a likely target. Do not clean, stash, reset, check out, stage, commit, fetch or run project scripts. Treat PR titles and commit messages as leads or worker accounts, not human requirements. Read remote PR metadata only when access already exists and a specific PR is clearly relevant; do not authenticate or widen the search to find one.

  Use `git --no-optional-locks status --short` and `git --no-optional-locks -c diff.autoRefreshIndex=false diff --stat` for status and summary, with the same flags for relevant diff reads. A plain diff summary can refresh index metadata even though it does not change file contents; the scan must avoid that write too.
- Resolve the installed `torture` executable, read `--version` and `review --help`, and compare with the currently loaded skill's `skillVersion` frontmatter. A matching version alone does not prove the command exists. Do not install, rebuild or replace a CLI or skill during the scan. If available, run `torture doctor --expect-version <skillVersion>` through the resolved executable, substituting that frontmatter value for `<skillVersion>` before execution, never the CLI's reported version. Report both versions on a mismatch; do not silently select or upgrade another executable or skill. Doctor invokes no critic and writes no TORTURE files; its Git and reviewer CLI probes behave as those programs do. A nonzero exit is an observation to report, not a reason to hide the menu or loop on probes. For missing commands or malformed output, report that limit and keep the observations that succeeded.
- Use doctor's location checks for artifact-root and temporary-parent readiness. They are indicative filesystem checks, not proof a later write will succeed. Do not test writability by creating files during this scan, dump environment variables or expose credentials.
- Report each runtime's installed state separately from its CLI-reported authentication and admission. Neither discovery nor authentication grants permission to invoke it. Doctor does not establish live provider access, effective served-model identity or support for every invocation flag. Do not select even a sole installed runtime at this stage.
- Explain the most likely recent work using current chat, the observed branch/diff/commits or specifically observed PR metadata, with source and uncertainty. If no credible target exists, say the best guess is unavailable. Do not claim whole-conversation access, a current remote state from stale local refs, or that the latest merged PR is necessarily the next work to review.

Summarize location/repository, observed work, CLI/skill alignment, reviewer capabilities and blockers briefly. Then present exactly these three numbered choices and wait for the user's response. Adapt the descriptions to the observations, keeping all three even when capabilities are missing:

1. **Review the most likely recent work.** Name the evidence-based guess and its uncertainty. Selecting this permits preparation of a proposed review, subject to authentic worker claims, scope and reviewer authority. It does not authorize invented claims or a live call by itself. With no defensible guess, say this option needs a project or target.
2. **Diagnose TORTURE end to end in this environment.** Offer readiness followed by an isolated synthetic fixture, packet preparation and supported verification/lifecycle checks. State that no-live diagnostics do not establish live provider access; any real critic needs separate explicit permission for its reviewer, scope and cost boundary.
3. **Provide my own review request.** Invite the target and goal in the user's words; discover technical details safely rather than requiring a form.

There is no fourth choice or additional reviewer menu before the user responds. Do not prepare a repository, write semantic input, run declared checks, mutate the source or invoke a critic before that response. Choosing 1 resumes candidate-intent preparation and the normal review gates; choosing 3 collects the request. Choosing 2 follows the bounded diagnostic below. A clear subsequent request follows the normal path without repeating the menu.

### After choice 1

Choosing 1, and then answering clarification questions about target, goal, worker account or reviewer, authorizes preparing that review: writing semantic input and running the scope call (exit 23), which runs no check and no critic. It does not authorize the critic call, because the human has not yet asked for a review to run; they picked your guess. After inspecting the scope, show the target, scope, reviewer and the single live call, and ask the human to run it. That is the review's first authorization, not a repeated approval. If the human's own reply already asks for the review to run, for example "yes, review the whole feature with claude", treat it as a clear request and accept the scope without another prompt.

## After the diagnostic choice

Selecting option 2 authorizes local synthetic diagnostics, not a live review, installation, credential changes, production checks, artifact export or a different cleanup policy. Explain the stages that can run with the interfaces actually available. Reuse an already observed doctor result if nothing relevant changed. A readiness failure may prevent the high-level review while reviewer-free preparation remains testable. A CLI/skill mismatch blocks version-dependent lifecycle commands until alignment is resolved; report it rather than silently using another build.

### Installed CLI: packet-only diagnostic

This is a narrow exception to the ordinary review's ban on manual low-level sequencing. Use it only after the diagnostic choice and only on a new synthetic source outside the user's project. It is not a review of their work.

1. Create a local fixture directory and a separate diagnostics directory outside the fixture source and any prepared subject. Keep input, structured stdout/stderr and exit statuses there. Make two tiny fixture commits with known content, with hooks/signing and external Git filters disabled; use fixture-local identity, never change global Git configuration. Declare a truthful `harness` intent for that fixture with a meaningful, deterministic local check, for example asserting that the changed file contains its expected text. Do not copy real project code, run its scripts or contact the network.
2. Use the existing `prepare-subject --source <fixture> --base <base-sha> --candidate <candidate-sha>` command. Read its actual result and save it unchanged outside the subject. Continue only when it reports a prepared subject. Inspect identities and omissions and record the fixture scope decision explicitly.
3. Write diagnostic intent bound to that prepared subject using the existing version-2 contract, outside both source and subject. Its `intentVersion` is the string `"2"`, not the number `2`; use `repo`, `base` and `candidate` from the actual preparation result. Run `torture run --intent <file> --prepare-only --out <diagnostics-directory>`. This executes the declared fixture check but no critic and needs no reviewer selection. Do not combine `--prepare-only` with `--reviewer`. Read the actual JSON result even on nonzero exit.
4. If packet preparation succeeds, hand off with `torture handoff --scope accepted --preparation <saved-preparation> --run-result <saved-run-result>`. Expect packet-only verification and an incomplete lifecycle, no review route and **no receipt produced**. `verify --receipt` needs an actual receipt; never fabricate one to finish this path. A failed preparation may have no packet either.
5. Use `torture cleanup-subject --preparation <saved-preparation>` for guarded subject cleanup even after a later stage fails. Report cleanup refusal instead of deleting by path. Check that written diagnostic records and packet still exist separately from the removed subject. Leave the synthetic source and diagnostic records at reported locations for inspection; do not silently delete evidence.

Read the installed CLI's usage text (`torture --help`) for each command's input shape. Do not invent `torture self-test`, a stub runtime flag or a high-level prepare-only flag. If these stages are unavailable, stop at the supported boundary and report which stages were not executed.

### Development fixtures and real reviewers

When an actual TORTURE development checkout with dependencies is available and running its tests is within the diagnostic authority, `node tests/review.ts` exercises the high-level lifecycle using an injected stub, including receipt verification, retention across guarded cleanup and incomplete failures. `node tests/protocol-conformance.ts` exercises lower-level lifecycle contracts with no external critic. These are developer tests, not files shipped with the installed npm skill. Do not promise them in an installed-only environment or download a checkout implicitly. The test harness removes its test-owned scratch directories at the end; its printed results establish exercised behavior, not a retained receipt archive. Label stub invocations as synthetic, never as Claude/Codex calls.

A real reviewer is an optional, separate stage. Before any live call, state the exact fixture/candidate, scope, runtime, requested configuration that the installed interface supports, possible provider cost and one-call boundary. Obtain explicit permission if that exact live diagnostic review is not already authorized in the conversation; do not ask again for an unchanged authorized call. The diagnostic menu choice and installed/authenticated/admitted status are not that permission. Return to the ordinary high-level workflow for this stage; do not invoke a critic through the packet-only diagnostic. Once invocation is `invoked` or `indeterminate`, stop at its result, with no automatic fallback or retry. Qualify any unverified served-model identity. This stage still supports only one reviewer and one packet, with no multi-review coordination.

## Report what happened

For each attempted stage, report its actual status, evidence path and whether it ran a declared check or crossed a critic boundary. State stages not reached, packet/receipt presence, verification state, subject cleanup outcome and any remaining synthetic source. Follow [retention and diagnostic failures](results-and-follow-up.md#retention-and-diagnostic-failures) for missing records, failure/correction evidence and path lifetime. A blocked or packet-only diagnosis can be an accurate diagnostic result without being a completed review or proof of provider access.

## Native approval for a review

For an authorized review, distinguish the **calling agent's sandbox** from the **critic's restrictions**. The caller must write the packet and receipt and create a temporary repository. A hosted reviewer also needs provider access. Doctor probes local readiness, not live connectivity.

1. Run step 0 with the resolved CLI and expected skill version. For `review` reporting `readiness-failed`, read `stages.doctor.result`. Compare the failing path and `detail` with the caller's writable roots. A relative `TORTURE_HOME`, version mismatch or missing login is not fixed by broader permissions.
2. If the sandbox appears to deny an otherwise valid location, use the host's native approval prompt to run the same doctor command with the needed access. Explain which location failed and that doctor invokes no critic. If approval is denied or unavailable, stop and report the exact restriction. If doctor still fails, report the remaining problems; do not loop or change global permissions.
3. Request native approval separately where needed for the scope command and **before starting** the command that can dispatch the critic (including the accepting `start` when using the inspection helper). Explain the artifact writes, declared checks, selected provider and one-call limit. Do not launch a doomed live call to test network access. If broader access would expose unapproved checks or target code to new privileges, stop for that decision. Keep the same executable, reviewer, scope and inspection gates. Native permission does not authorize a review or accept evidence.
4. Read the structured result, not the exit code alone. Doctor exit 21 means not ready; a verified `review-completed` with route `BLOCKED` is a completed review. Only a confirmed `invocation.state: not-invoked` permits same-review correction under the skill's existing conditions. Recover an interrupted helper with `status`, not a new `start`. For unknown, `indeterminate` or `invoked` dispatch, never retry automatically or switch providers.

## Doctor problems

Report each `problems` entry with its `detail` and the remedy below. A remedy is for the human, or for a task that already has that authority. Readiness alone does not authorize you to install, upgrade, log in or change `PATH`.

| `problem` | Remedy |
| --- | --- |
| `node-unsupported` | Put Node 22 (22.19 or newer), 24 or 26 first on the agent's `PATH`. `torture` runs on the first `node` it finds. |
| `git-unavailable` | Install Git, or add it to the agent's `PATH`. |
| `git-unsupported` | Use Git 2.42 or newer. TORTURE needs `git --attr-source`. |
| `artifact-root-invalid` | Check for a [caller sandbox restriction](#native-approval-for-a-review) first. Otherwise use an absolute, writable `TORTURE_HOME` or restore access to `~/.torture/runs`. |
| `temp-parent-invalid` | Check for a [caller sandbox restriction](#native-approval-for-a-review) first. Otherwise point `TMPDIR` at a writable directory. |
| `version-mismatch` | The skill copy and the `torture` on the agent's `PATH` come from different releases. Compare `type -a torture` and `torture --version` with `skillVersion`. Then re-copy the skill from the installed package, or put the matching CLI first on `PATH`, and start a new agent session. |
| `reviewer-configuration-unsupported` | Reported by `torture review` and `torture run`, not by doctor. The reviewer would not honour the requested model or effort; `detail` says why. Report it. Do not pick another value for the human. |
| `no-admitted-reviewer` | Install or log in to the Codex or Claude CLI where the agent runs. A runtime's probe `errors` say why it was not admitted. |
| `selected-reviewer-not-admitted` | Read that runtime's probe `errors`. Doctor never substitutes another reviewer, and choosing one is the human's decision. |

Exit 64 from `torture doctor` or `torture review` with usage text usually means an older CLI (0.1.3 has only `run` and `verify`) is first on the agent's `PATH`.
