---
name: torture
skillVersion: "0.1.2"
description: Challenge claims about a committed repository state with TORTURE. Prepare explicit review intent, invoke one evidence-bound critic cycle, verify the resulting artifacts, and report the judgment. Use when the user requests a TORTURE review or a workflow explicitly calls for one.
---

# TORTURE

Use TORTURE to challenge explicit claims against evidence pinned to an exact committed Git state.

The calling agent prepares the intent and invokes TORTURE. TORTURE constructs the evidence packet, invokes a fresh non-editing critic, validates its judgment, and produces the review artifacts.

Treat this skill and its references as the normative workflow contract. The CLI and implementation are evidence of how that contract is mechanically realised, not a source from which new workflow semantics should be inferred. If implementation behaviour conflicts with the contract, report the conflict rather than silently redefining the intended behaviour from the code.

TORTURE performs one live critic cycle. Repair, further review, task progression, commit, merge, deployment, and other workflow decisions remain with the caller and require authority independent of the review result.

## Establish the review

Identify the committed candidate and what is being claimed about it.

Derive review criteria from the user's goal, acceptance criteria, and applicable repository requirements. Do not derive the required behaviour merely from what the implementation already does.

Resolve material ambiguity about the candidate, baseline, or required behaviour before review.

Read [intent preparation](references/intent-preparation.md) and prepare the required intent.

## Prepare the candidate

Confirm that the installed TORTURE executable and its required reviewer runtime are available. Prefer the project's installed executable when present. Do not silently download or substitute another installation.

Read applicable repository instructions and inspect enough of the candidate to prepare accurate review intent.

The reviewed workspace must represent the exact committed candidate and satisfy TORTURE's Git preconditions without destroying or altering unrelated work.

If the requested candidate is not committed and the caller has no existing authority to establish the required commit, report the missing prerequisite rather than reviewing a different state.

Keep intent and generated review artifacts outside the reviewed repository when required by TORTURE's workspace rules.

Preparation or invocation failures that occur before a critic is invoked may be corrected as part of the same authorized review, provided the correction does not change the candidate, claims, scope, reviewer authority, or other material review terms beyond existing authority.

Once a critic has been invoked, another live critic invocation is a further review and requires authority independent of the previous route.

## Run one review

Use the resolved executable:

```sh
torture run --intent /absolute/path/to/intent.json --out /absolute/path/outside/reviewed-repo
```

Use supported reviewer-selection or preparation options only when required by the task or repository policy.

Do not provide the critic with worker conversation, hidden reasoning, or other undeclared context outside TORTURE's admitted review input.

Keep the candidate unchanged while the review is running.

A non-editing critic is not equivalent to operating-system, filesystem, credential, or network isolation.

## Interpret the result

Read [results and follow-up](references/results-and-follow-up.md).

Consume TORTURE's structured result even when the process exits nonzero. Verify persisted artifacts when a receipt is produced before describing it as verified.

Report:

* the reviewed repository and exact candidate commit;
* the claims or intent that were challenged;
* declared check outcomes;
* the resulting route and material findings or blocker;
* receipt verification status; and
* artifact locations.

Receipt verification establishes consistency of the recorded review artifacts. It does not establish that the implementation is semantically correct or that the reviewed claims are true.

The review route provides information to the caller. It does not grant authority to repair, invoke another critic, commit, merge, deploy, or otherwise progress the surrounding workflow.

If the surrounding task already authorizes follow-up work, return control to that task with the TORTURE findings. Otherwise stop after reporting the review.
