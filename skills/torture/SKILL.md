---
name: torture
skillVersion: "0.2.0"
description: Review current or committed code through a disposable Git candidate, one evidence-bound critic cycle, and a verified receipt. Use when the user asks for a TORTURE review or invokes TORTURE without a review request.
---

# TORTURE

Use this skill when a human asks a coding agent to check work with TORTURE. The source workspace is the user's real repository. It may be dirty. The review workspace is a disposable Git repository prepared outside the source project. Only the review workspace must be Git-clean at the exact candidate before the kernel runs.

The worker made or handles the change. You are the caller; you may also be the worker. The critic receives the admitted packet in a fresh context, not your conversation or hidden reasoning. The critic must work from the packet and must not edit. The adapters request non-editing execution; restrictions depend on the reviewer CLI and are not an OS isolation guarantee. Codex reads are not confined to the packet. A live review passes the packet to the selected CLI, which normally sends it to its vendor's hosted model. See the [reviewer boundary](https://github.com/vuvuvu/torture/blob/main/docs/trust-model.md#reviewer-boundary).

## Start with the request

Read the current request and relevant context actually available in this conversation. A short request can still be clear. If the target and goal are supported, continue to the ordinary review below without a menu. For a vague request, use [candidate intent](references/intent-preparation.md#reconstruct-candidate-intent) to propose an interpretation and resolve material ambiguity before preparing anything. Never invent worker claims or treat an inferred mission as permission to invoke a critic.

A clear request to review identified work with TORTURE authorizes one review within the established reviewer and cost limits. Reuse that authority; do not ask the human to approve the same review again. Ask only for a material missing decision, such as competing targets, a reviewer choice step 0 cannot resolve, or a call that would exceed the authorized cost limits. Discovery, authentication and a scope token grant no critic authority. You inspect and accept the actual scope under the existing request in steps 4 and 5; that tool gate is not another human approval prompt.

A TORTURE cycle has one reviewer, one evidence packet and at most one critic invocation. The limit is per cycle, not per request: a human may want several reviews, but each is a separate cycle, and this skill does not orchestrate them. It runs no parallel critics, does not chain reviews automatically and does not reconcile their results. For a request covering several reviews, explain that each needs its own cycle and ask which review to run first; see [several reviews](references/intent-preparation.md#several-reviews-in-one-request). A cycle that stopped with `invocation.state` `not-invoked` has not used its critic invocation. An `invoked` or `indeterminate` attempt has used it, even if it never completed, and is never retried automatically.

If there is **no substantive review request**, including a bare `$torture`, follow [environment discovery](references/environment-and-diagnostics.md#bare-invocation). Observe the immediate environment, report its limits, present exactly the three choices there, and wait. Do this before step 0 below. A doctor failure blocks a review but must not suppress these choices. Do not write semantic input, prepare a subject, run declared checks, select a reviewer or invoke a critic during this entry scan. Choosing a review there and answering its clarification questions authorizes preparation and scope inspection, not the critic call; see [after choice 1](references/environment-and-diagnostics.md#after-choice-1).

## One review

You supply the meaning of the review; one `torture review` command does the mechanics. It checks readiness, prepares the disposable candidate, binds your input to it, runs one cycle, verifies the handoff and runs ownership-guarded cleanup, and it writes every intermediate file itself. For an ordinary review, do not run `prepare-subject`, `run`, `handoff` or `cleanup-subject` yourself, write an `intent.json`, or create, edit or pass back any lifecycle record. The separate [synthetic diagnostic](references/environment-and-diagnostics.md#after-the-diagnostic-choice) uses existing low-level interfaces only on its own fixture. Run commands with the resolved installed executable.

Read the expected version from the `skillVersion` frontmatter of the currently loaded skill. In command templates, `<skillVersion>` means that value. Substitute it and all other placeholders before execution; do not pass the placeholder literally. Never derive the expected version from the installed CLI's `--version` output: the comparison must detect a loaded-skill/CLI mismatch. Report a mismatch and stop the review; do not silently select another executable or upgrade the CLI or skill.

0. Choose the reviewer runtime: the one the human named. Otherwise discover what is installed with

   ```sh
   torture doctor --expect-version <skillVersion>
   ```

   which invokes no critic, reads no repository and creates or changes no files; the only commands it runs are `git --version` and the reviewer CLIs' probe commands, which behave as each CLI does. A nonzero doctor exit stops the review: exit 21 lists `problems` (report each with its `detail` and the remedy in the [troubleshooting guide](https://github.com/vuvuvu/torture/blob/main/docs/troubleshooting.md)), 64 is a usage error, 1 an internal failure. If `installedReviewerRuntimes` has exactly one entry, use that one and say which you chose; if it has several, ask the human which to use, naming each and whether it is in `admittedReviewerRuntimes`, with no default preference. Doctor's result is not a selection and grants nothing; your choice reaches the review only through `--reviewer`.
1. Identify the requested source state, goal, acceptance criteria, and material evidence, and pick the selection (see [intent preparation](references/intent-preparation.md#select-the-subject)): `--current` for working changes against `HEAD`, `--current --base <ref>` to include earlier branch commits, `--base <ref>` for the committed `HEAD`, or `--base <ref> --candidate <ref>`. Never assume `HEAD~1` is the base. Inspect the source without cleaning, stashing, resetting, checking out, adding, or committing there. Inspect ignored files separately: the review never includes them.
2. Write the semantic input using [intent preparation](references/intent-preparation.md): the caller's obligation (mission and criteria, with a truthful `intentSource` and the human's request verbatim as `callerRequest` when you have it) separate from the worker's explicit `workerClaims`, meaningful checks, supporting files, `knownRisks` and `omittedEvidence`. Put the file outside the source repository. Validate proposed criteria against the request and observed context before admitting them. Never invent a claim, criterion or check; if no honest review can be built, stop and say why.
3. Prepare and see the actual scope. This runs readiness and preparation, but no check and no critic:

   ```sh
   torture review --current --reviewer <name> --input <file> --expect-version <skillVersion> --json
   ```

   (with your selection in place of `--current`). The expected result is `status: "needs-input"`, exit 23, `problem: "scope-acceptance-required"`, with a `scope`. Any other `needsInput` entry names a field to supply: correct your input truthfully, or ask the human when only they can supply it. `problem: "readiness-failed"` (exit 24) carries the doctor result in `stages.doctor.result`: report its `problems` as in step 0; for `version-mismatch`, report the loaded `skillVersion` and installed CLI version and stop. Refreshing either installation requires the surrounding task's authority. If the chosen runtime is not admitted, report its probe errors and stop: switching runtimes changes the reviewer authority and needs the human's agreement. From the readiness result in `stages.doctor.result`, report the chosen runtime, its version and authentication state, every warning, and doctor's `limits` line. Exit 64 is a usage error in your invocation, exit 1 an internal failure.
4. Judge the scope before accepting it: the base, the candidate tree and whether a temporary commit was made (a temporary commit is recreated on each call, so its id changes; the token covers the tree), every entry in `changedFiles` and `includedUntracked`, every `omittedEvidence` entry, and the `ignoredFiles` limitation. Decide whether unrelated work was swept in, whether an omission or an ignored file is material, and whether the original obligation can still be reviewed honestly. TORTURE never narrows a scope. If it is not the review you were asked for, do not accept it: change the selection, or revise your input truthfully and disclose the gap, or ask the human.
5. With critic authority established, accept exactly that scope by repeating the identical command with `--accept-scope <scope.token>`. Never pass a token you have not inspected. On `scope-token-mismatch` the scope or your input changed since the token was issued: return to step 4 with the new scope. If it still satisfies the authorized request, inspect and accept the new scope without asking for the same approval again. This call runs the declared checks and at most one critic call against one packet; keep the candidate unchanged meanwhile, and do not pass your conversation or reasoning to the critic.
6. Report from the result using [results and follow-up](references/results-and-follow-up.md): `status`, the route only when `route` is set, findings as the critic's claims (a verified receipt does not show a finding, its example or its suggested test is correct; see [findings are the critic's claims](references/results-and-follow-up.md#findings-are-the-critics-claims)) or the cause of a `BLOCKED` route from `routeReason` (for a refused judgment, the admission rules that refused it, as confirmed or recorded only), check outcomes, the scope, verification, invocation, cleanup, and artifact locations. If cleanup refused or failed, report the disposable state left behind; never delete the subject by name or path. Only if a review process was killed before it finished, recover with `torture cleanup-subject --preparation <its retained preparation.json>`, which removes the subject only when its ownership record matches.

A human who runs TORTURE at their own terminal uses `torture review ... --interactive` instead, which prompts for missing semantics and the scope decision. Do not use `--interactive` yourself.

Corrections after a stop with `invocation.state` `not-invoked` (needs-input, readiness or preparation failures) stay within the same authorized review if the candidate, scope, claims, and reviewer authority remain the same. Once `invocation.state` is `invoked` or `indeterminate`, another call is another review and needs independent authority. Do not retry automatically, switch reviewers, or treat a `LOOP` route as a retry instruction.

## Claude cloud sessions

When `CLAUDE_CODE_REMOTE` is `true`, the session runs in a disposable container.

- Run the `--accept-scope` call of step 5 as a background command: a critic can outlast the foreground command limit. Wait for it to finish; never start a second one because the first is slow.
- Run records are lost when the container is reclaimed. When you report, say so and offer to attach the packet and receipt to the conversation. Never commit or push them unasked: the packet holds source, diffs and check output.

## Boundaries

The source branch, index, HEAD, and working files must remain untouched by review preparation. Never commit to the source project merely to make it reviewable. The temporary review commit is an internal artifact; never push it or write it back to source.

Declared checks run on the user's machine with normal access; the disposable candidate is not an operating-system sandbox, so report source preservation as an observation, never a guarantee.

The kernel runs one bounded cycle. A route is review information, not authority to repair, re-review, commit source changes, merge, or deploy. If a separate task already authorizes follow-up work, return findings to that task. Otherwise report and stop.
