---
name: torture
skillVersion: "0.1.3+repair.7"
description: Review current or committed code through an isolated temporary Git candidate, one evidence-bound critic cycle, and a verified receipt. Use when the user asks for a TORTURE review.
---

# TORTURE

Use this skill when a human asks a coding agent to check work with TORTURE. The source workspace is the user's real repository. It may be dirty. The review workspace is a disposable Git repository prepared outside the source project. Only the review workspace must be Git-clean at the exact candidate before the kernel runs.

The worker made or handles the change. You are the caller; you may also be the worker. The critic receives the admitted review packet in a fresh context, not your conversation or hidden reasoning. It cannot edit the candidate. With the Claude reviewer its file tools are confined to the scratch directory holding the packet and it has no shell; the Codex reviewer's reads are not confined. Neither is an operating-system isolation guarantee.

## One review

1. Identify the requested source state, goal, acceptance criteria, and material evidence. Distinguish current working files from a specified historical commit. Select an original base that makes the requested change visible; never assume `HEAD~1` is right.
2. Inspect the source without cleaning, stashing, resetting, checking out, adding, or committing there. For current work, include the final tracked working-file state across staged and unstaged additions, edits, deletions, renames, modes, symlinks, and gitlink transitions, plus relevant untracked files. Inspect ignored files separately. If a material file cannot be represented, disclose it and narrow or block the review rather than silently omitting it.
3. Create an isolated temporary review repository with `torture prepare-subject` from the installed executable (the [bundled script](scripts/prepare-review.mjs) is an equivalent wrapper that takes the same arguments). For current changes it clones the source, applies the tracked state, copies non-ignored untracked files, and commits the resulting candidate only in the temporary repository. For a committed candidate it checks out that commit there. Check the exit code, `prepared` and `omittedEvidence` in the structured result before using the candidate (exit 21 is a preparation failure named by `problem`, never a review route), and copy every `omittedEvidence` entry into the intent verbatim. The caller decides whether a reported exclusion matters to the requested review. Check the result against the requested scope, including any unrelated work swept into a current-state candidate. Do not claim a partial candidate covers more than it does. Keep the result's `ownership` record: it identifies the prepared subject as yours to dispose of.
4. Prepare standalone intent using [intent preparation](references/intent-preparation.md): the caller's obligation (mission and criteria, with a truthful `intentSource` and the human's request verbatim as `callerRequest` when you have it) separate from the worker's explicit `workerClaims`. Put intent outside the source and the review repository. Run artifacts default to `~/.torture/runs` (or `$TORTURE_HOME/runs`), outside both; pass `--out` only when a harness needs a specific location, and keep it outside both. Declare meaningful checks. The candidate and base in intent must be the script's full commit IDs; `intent.repo` must be its clean review repository.
5. Invoke one TORTURE cycle with the installed executable. Confirm the executable and reviewer runtime are available; do not silently download or substitute one. Keep the review candidate unchanged. Do not pass your conversation or reasoning to the critic.
6. Consume the structured result even on a nonzero exit, and keep it with the preparation result. A `route: null` result that is not prepare-only is an operational failure, not a review. Assemble the handoff with `torture handoff`, passing your scope-gate decision, the preparation result and the run result; it verifies persisted artifacts itself. Use [results and follow-up](references/results-and-follow-up.md) to report from the handoff output: lifecycle state, the route, findings or blocker, check outcomes, exact base and candidate, temporary-commit status, omissions, verification, and artifact locations.
7. Dispose of the prepared subject with `torture cleanup-subject --preparation <the prepare-subject result>`: after the handoff on a reviewed path, or directly when the lifecycle stopped early or nothing was reviewed. It removes the subject only when its ownership marker matches and refuses otherwise (exit 21, `problem` names why) without removing anything; never delete the subject by name or path instead. Packets and receipts are kept. Cleanup is not a review result and grants nothing.

Preparation failures before critic invocation may be corrected within the same authorized review if the candidate, scope, claims, and reviewer authority remain the same. Once the critic has been invoked, another live call is another review and needs independent authority.

## Boundaries

The source branch, index, HEAD, and working files must remain untouched by review preparation. Never commit to the source project merely to make it reviewable. The temporary review commit is an internal artifact; never push it or write it back to source.

The kernel runs one bounded cycle. A route is review information, not authority to repair, re-review, commit source changes, merge, or deploy. If a separate task already authorizes follow-up work, return findings to that task. Otherwise report and stop.
