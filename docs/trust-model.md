# Trust model

This page describes TORTURE 0.4.0-rc.2.

TORTURE separates the work that produced a change from the review that judges the evidence for that change.

For an approved review, the intended statement is:

> A separate critic found no material issue in this change, for this mission, against this evidence.

Each part of that sentence is scoped deliberately: the exact candidate, the stated mission, and the packet that was actually reviewed.

## Roles

### Caller

For a change review, the caller supplies the intent (version `"2"`):

- repository;
- exact base and candidate commits;
- the caller obligation: mission and acceptance criteria;
- `intentSource`, declaring who wrote that obligation, and the verbatim `callerRequest` when it is the caller's own words;
- the worker's claims (`workerClaims`);
- declared checks;
- optional supporting files;
- known risks;
- omitted evidence.

A [pinned snapshot review](high-level-review.md#pinned-snapshot-explicit-alternative-to-a-change)
uses intent version `"3"`. It names one commit and its tree instead of a base
and candidate pair, selected files instead of a diff, and attributed
quotations instead of worker claims. `workerClaims` is then empty.

The caller owns the question being asked. The mission and acceptance criteria are the obligation the critic holds the candidate to.

### Worker

The worker produces the candidate change and states its explicit claims about it. Those claims travel in the intent as `workerClaims`.

In a change review, worker claims are required and recorded, but untrusted. The critic tests them against the caller obligation; narrowing a claim cannot remove an obligation, and a worker's restatement of the requirement never silently becomes the caller obligation.

The worker's summary or private reasoning is not itself review evidence.

### Critic

The critic receives the prepared packet and tries to find a material reason in the packet's observed evidence why the stated claims should fail. It tests claims against contradictions, defects, unsafe assumptions, omissions, overstatements, and material evidence gaps. A claim that survives this attempt is not proved correct.

The packet holds three kinds of content, and the critic keeps them apart. Observed evidence (the diff, changed files, recorded check results and supporting content) is evidence about the candidate. Declared review context (known risks and omitted evidence) is evidence only that something was disclosed or unavailable, not that a risk is real or an omission harmless. Obligations and claims (mission, criteria, the caller's request and the worker's claims) state what must hold, not that it holds.

The critic is not limited to checking literal worker assertions one by one. It also looks for unclaimed problems: material, review-relevant problems visible in the observed evidence that no claim asserts and no criterion names. Review-relevant means connected to the obligations, the change, or the evidence offered for it; a pre-existing problem in code the change neither touches nor relies on, or a style preference, is out of scope. Material means the review cannot support approval without changing the candidate, correcting a claim, or supplying more evidence. Unsupported means the packet does not establish a claim; it does not mean the claim is false. The critic reports observed defects separately and cannot fill gaps with outside context. The full contract is in the [integration protocol](integration-protocol.md#review-contract).

The critic is invoked fresh and configured as non-editing by the selected reviewer adapter.

### Validator

Deterministic kernel code checks whether the critic judgment is admissible under the review contract.

The critic does not validate its own response.

## Intent boundary

TORTURE validates the shape of the intent, not the motives of its author.

A valid intent must identify a concrete review subject and provide a mission, acceptance criteria, a declared `intentSource`, at least one worker claim (at least one attributed claim, and no worker claims, for a snapshot), and at least one declared check. An `intentSource` of `verbatim-request` also requires the verbatim `callerRequest`. Intent version `"1"`, which merged caller intent and worker claims into one field, is refused.

The mission, every acceptance criterion, every worker claim, a `callerRequest` when present, every check command, and every `knownRisks` or `omittedEvidence` entry must contain a non-whitespace character; an intent that fails this is refused before any check runs, so a blank command can no longer run as a passing check. Whitespace means ECMAScript `\s`, and accepted values are recorded as written, never trimmed. This refusal is input hygiene, not a test of meaning: an accepted criterion can still be vague, and an accepted check command can still prove nothing (`true` exits 0 and is recorded as passing). Whether the declared checks exercise the claims is the caller's obligation and the critic's judgment; the kernel does not decide it. `torture verify` checks packet and receipt consistency and does not repeat intent admission, so receipts written by earlier kernels for intents with blank values still verify.

`intentSource` is a declaration: `verbatim-request` (the caller's own words), `harness` (a harness-supplied requirement), or `worker-reformulation` (the worker's restatement of the request). TORTURE records it but cannot prove who wrote the obligation, so a worker's restatement must stay labelled `worker-reformulation`. Whether a reconstructed obligation can support an actionable approval is an open owner decision (D1 in the [integration protocol](integration-protocol.md#d1-intent-provenance)).

The caller is responsible for choosing a question that actually represents the work they want reviewed.

## Subject identity

The current evidence adapter uses Git.

A review subject is bound to an exact `(base, candidate)` commit pair.

The candidate must be the exact commit under review. Working-tree state is not substituted for the selected commit evidence.

For current uncommitted work, the skill reproduces the requested source state in a temporary review repository and makes an ephemeral candidate commit there. The source worktree itself need not be clean or committed.

## Evidence identity

`packetSha256` binds the canonical JSON value of the packet. The hash and
reported canonical byte count include own JSON object keys, including nested
keys, and exclude the two self-referential fields. The hash does not bind
the formatting or key order of a pretty-printed packet file.

Declared checks are commands the caller chose, run with the caller's own access. Their scrubbed environment avoids passing secrets on by accident; it is not a secrecy boundary. A check can read files its user can read, and on Linux it can read the environment of the `torture` process through `/proc`.

Declared checks are run by TORTURE and recorded as evidence; a worker statement that a check passed does not replace the recorded check result.

Supporting file content included in the packet is content-bound as part of the packet evidence.

The diff, its stat and file list, supporting files and recorded check output are the exact bytes Git or the check produced, decoded as UTF-8. If those bytes are not valid UTF-8, TORTURE does not replace them: the run stops before a packet, a critic call or a receipt exists. That stop says nothing about the candidate. The exceptions are visible in the packet: long check output is cut with a marker, and Git reports a binary file only as differing. The rule covers bytes, not meaning, and does not extend to other encodings. It also does not cover text that is not this evidence, such as error details or the critic's own output, where undecodable bytes can still become U+FFFD.

Evidence not present in the packet is not silently treated as if the critic saw it.

## Prepared workspace

Before evidence collection and reviewer spend, TORTURE observes the Git review workspace.

This is the caller-prepared temporary review repository, not the user's source workspace. Preparation does not write to the source. Declared checks can write to accessible paths outside their extraction, including the user's source; observe and report source preservation rather than inferring it from the review.

For the current review contract, the workspace must be:

- resolvable as the intended repository;
- checked out at the declared candidate;
- Git-clean under the maintained observation rule.

Run artifacts must be written outside the reviewed repository. Without `--out`, they go to the durable default root (`$TORTURE_HOME/runs`, else `~/.torture/runs`), which does not depend on the working directory.

On a live review TORTURE observes the workspace again after evidence capture, before the critic is invoked, and once more after the critic boundary. A change found before the critic stops the run with no route (`evidence-time-source-mutation`); a change found after it, or an unavailable exit observation, prevents an approval route.

These are point observations. They are not continuous filesystem monitoring, and the names of the two windows say when a change was seen, not who made it: a process a declared check moved out of its process group (below) can still write during the critic window.

### What TORTURE stops when a command ends

Each declared check, critic launch and critic probe runs in a process group of its own. When the command exits, its time runs out, TORTURE's own process group is told to stop, or TORTURE dies, everything still in that group is stopped: a command that has not exited gets the signal and one second, then the whole group gets SIGKILL. The call returns after the group is gone. That is read from the process table (`/proc`, or `pgrep` on macOS) and not by sending a signal. TORTURE's helper signals only the group it leads, and starts the command only after the process table shows that it leads one. If the end of the group cannot be confirmed, or the process table cannot be read, the run fails closed: a check stops the run with `check-processes-not-contained`, a critic launch fails as `adapter-error` (`ERR_TORTURE_PROCESSES_NOT_CONTAINED`), and a version probe admits nothing.

This is cleanup, not a sandbox:

- A process that moves itself to another group or session (`setsid`, a daemon), or asks a service manager to start something, is not stopped.
- Everything runs as your user, so a check can still kill TORTURE's helper processes.
- A stop request sent to TORTURE's process alone, not its group, waits for the running command when TORTURE handles that signal, as `torture review` does.
- Git commands are not covered.
- A command has no controlling terminal, so one that opens `/dev/tty` fails.

## Reviewer boundary

Reviewer runtimes are adapters around installed coding-agent CLIs.

The current adapters support Codex and Claude. The caller selects which one runs a live review; TORTURE never chooses or substitutes a runtime.

TORTURE never chooses a model or reasoning effort. It forwards a caller's explicit selection unchanged and otherwise passes neither. Both adapters request that the CLI skip user configuration files, so without a selection the CLI's defaults and any other configuration it reads determine both. The receipt records what was requested and, separately, what the runtime reported, which can be unknown. The report comes from the CLI, not the provider: TORTURE does not attest which model answered. See [reviewer setup](reviewer-setup.md#model-and-effort). An explicitly logged-out runtime is not admitted; an unrecognized authentication state may still be admitted and fail at invocation.

The adapters request fresh, non-editing execution and record the runtime facts used for the review.

The executable an adapter launches is the file its probe admitted. The probe records the file's resolved path, device, inode, size, mode, owner and timestamps before it runs `--version` and the authentication check, and does not admit a file that changed meanwhile. The adapter compares them again just before the launch. If they differ, or the file is gone, it launches nothing (`spawn-failed`, `ERR_TORTURE_REVIEWER_NOT_ADMITTED_FILE`); the route is `BLOCKED`, and the receipt keeps the version the probe observed and names the refused path in its recorded error. Receipts do not otherwise record the executable's path or identity. The launch uses the probed path and does not look the name up on `PATH` again, so a file that appears earlier on `PATH` after the probe is ignored, not refused. A CLI that updates itself between the probe and the launch is refused the same way. That attempt still counts as `invoked`, although no critic process started, so another review needs new authority. This is a check by TORTURE, not operating-system isolation or tamper protection. A process of the same user can still swap the file between the last comparison and the launch, a gap of about 0.2 seconds because the launch goes through the helper described [above](#what-torture-stops-when-a-command-ends). Content is not hashed: rewritten bytes are noticed through the size and timestamps. Only the named file is covered. When it is a wrapper script or a version-manager shim, the program it starts, the interpreter on its `#!` line and the modules it loads are not, so a wrapper that picks the newest installed version each time it runs can start a different version from the one it reported to the probe.

A live review hands the packet to the reviewer CLI the caller named. The packet holds source, diffs, check output and project information. The CLI normally sends what it reads to its vendor's hosted model; what happens to it there is the CLI's and the vendor's policy, and TORTURE makes no claim about it. The Codex adapter's reads are not confined to the packet (see below), so a Codex critic can read, and send on, local files beyond it. `run --prepare-only` and `torture doctor` send no packet to any reviewer.

The non-editing boundary is a runtime policy/flag contract. It should not be interpreted as a stronger operating-system isolation guarantee than the selected CLI actually provides.

In particular, restricting writes does not necessarily prevent a reviewer process from reading other accessible paths. The packet defines the intended review context; the kernel records the actual reviewer boundary it used.

The intended critic world is the packet, the critic policy and schema, and the output target. The Claude adapter asks for this with command-line flags, which the CLI enforces, not TORTURE. The results below were measured on the CLI versions named after the table, with `scripts/isolation-probe.ts`, which plants canaries outside that world and asks the critic to reach them. They are not a guarantee for other versions or environments:

| Canary | Claude, plan mode only | Claude with `--restricted --strict-mcp-config` |
| --- | --- | --- |
| File in the review repository named by the packet | read | refused |
| Unrelated local file | read | refused |
| Environment variable, via a shell command | read | no shell tool |
| `CLAUDE.md` in an ancestor of the scratch directory | loaded | not loaded |

The original measurements used Claude Code 2.1.284. The [RC13 acceptance record](maintainer/0.2.0-rc.13-validation.md#isolation-probe-on-claude-code-21326) preserves a repeat on 2.1.326. These are dated observations, not measurements repeated on every run or on the currently installed CLI. Claude receipt metadata still carries the earlier 2.1.284 baseline and conservative `gaps`; the later acceptance record does not rewrite historical receipts.

`--restricted` removes WebFetch but not WebSearch. A canary under `--permission-mode plan --restricted --strict-mcp-config` with Claude Code 2.1.291 recorded two web searches, so earlier live reviews could search the web. The adapter also passes `--disallowedTools WebSearch`. The saved 2.1.326 adapter/control streams show WebSearch absent with that flag and offered and called without it. This historical measurement is not incorporated into the adapter's conservative receipt gap text and does not establish the behavior of other CLI versions. `--restricted` is not a tool allowlist either: in a Claude cloud session with Claude Code 2.1.355 it still offered the critic messaging, notification, scheduling, agent, edit and skill tools. The adapter therefore also passes `--tools Read,Glob,Grep` and `--disable-slash-commands`; with them that version offered only those three tools and the CLI's structured-output tool. The probe now observes tool events and requires successful completion; running it spends a live critic call. Other network access is not constrained. Context that the Claude CLI injects from its own environment, such as the signed-in user's identity and harness reminders, still reached the critic in both modes. The Codex adapter's read-only sandbox limits writes, not reads, and has not been measured; its receipt says so.

A Codex critic is therefore not limited to the packet. `--ignore-user-config` skips Codex's `config.toml`, not everything in the user's setup: in a live review with codex-cli 0.180.0, Codex tried to load a skill from the user's personal skills directory. Whether text from any skill reached the critic is not known, and the receipt's `gaps` do not mention it.

If a critic must not see some local files, settings or credentials, run the review in an isolated environment that does not contain them, such as a separate user account or a container. Choosing the Claude reviewer is not a substitute: its limits are the flags above, as measured on those versions.

## Approval rules

An `APPROVED` judgment is admissible only when the maintained validation rules hold.

At the current contract, that includes:

- the judgment binds to the packet hash;
- there are no material findings;
- there are no unsupported or ambiguous claims recorded by the critic;
- every `evidenceChecked` entry is `PASS` (the list is the critic's own log and may be empty; no minimum is enforced);
- every acceptance criterion and worker claim has exactly one verdict, and each is `PASS`;
- the packet's declared checks required for approval have passed;
- the judgment's `criticRouting.returnTo` is `Landing`, a consistency check on the judgment that grants no landing authority;
- reviewer execution and required workspace observations permit approval.

If the judgment contradicts those conditions, deterministic validation does not admit it as approval.

These rules act on what the critic recorded, plus one fact the kernel reads from the packet itself: a failed or timed-out declared check blocks approval whatever the critic recorded. Deterministic validation cannot detect a material problem the critic failed to record, and it does not review source semantics.

Treat findings, example values and suggested tests as the critic's claims.
Compare them with the packet before acting. Report contradictions separately
from the recorded route; a valid receipt can carry a false example or a wrong line number. Before
relying on a proposed regression, check that it fails when the defect is
present. If that check is declared in a later review and fails, the kernel
cannot admit approval. The [evidence-integrity changelog](../CHANGELOG.md#evidence-integrity)
records an example from rc.13. [Critic diligence](integration-protocol.md#what-is-enforced-and-what-is-measured)
is measured separately from admission.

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

Command-line summaries are convenience output. The stored artifacts are the durable inspection surface. Packet and receipt are kept together in one run directory, survive disposal of the prepared review repository, and are retained until an operator removes them. Packets contain source, diffs, check output and project information; TORTURE creates artifact directories and files owner-only where the platform supports it, but it is not a secret store. The same holds for [the capture](high-level-review.md#what-is-captured) of raw check and critic output. Any process of the same user, including a later declared check, can change it, so its hashes identify the stored bytes and do not authenticate them.

If receipt persistence fails after a completed review, the completed receipt value may still be returned in structured output, but it has no durable artifact authority until that same value is persisted and successfully verifies against its packet.

## Verification

`torture verify` performs a zero-model verification of stored artifacts.

It can re-check supported structural and binding invariants, including packet identity, judgment validity under the supported receipt rules, and route derivation. For a receipt that records a critic judgment, judgment validity means the validity flag and the ordered rule ids of recorded violations, re-derived from that judgment and the packet, not their wording. For a receipt that records no judgment (a skipped review, or critic output that could not be read as a judgment), verify checks only that the receipt records `valid: false`; the recorded rule ids are not re-derived.

It also compares what a review records twice. The judgment must match the reviewer output kept beside it (for the bundled runtimes, from receipt 1.3), the receipt and packet versions must be a pair some kernel wrote, and a file or run directory that still has the name TORTURE gave it must hold the receipt and packet it was named for.

A receipt keeps only the first 4000 bytes of a reviewer's output. The whole output is in the capture directory, which `verify` does not read and which proves nothing about the receipt. In longer output, `verify` compares the values that text shows and takes the last one shown for a repeated JSON key, as the reviewer adapter did. Text that stops being JSON before the cut agrees with no judgment.

One genuine receipt can therefore fail: reviewer output over 4000 bytes that gives a key a second, different value only after the cut. The kept text then shows just the replaced value, which looks the same as an edited judgment, so `verify` refuses it with `verify.binding.judgment.output`. No such receipt is known. `verify` cannot tell the two apart, so do not read that refusal as proof of tampering.

It does not rerun the original critic or authenticate the artifacts, reviewer, or model. Check provenance separately if you need to establish who produced an artifact.

### What an edited artifact can still pass

Hashes and repeated records show that the artifacts agree with each other. Anyone who can write to a run directory can also recompute every hash and rewrite every copy, so `verified` never says who wrote a receipt or that the review took place. `tests/forged-approval.ts` keeps each of these as an expected failure:

- a judgment rewritten together with the recorded reviewer output, or under a reviewer name TORTURE does not bundle, or a whole packet and receipt rebuilt;
- a fact the receipt records once, edited: the workspace observation, the reviewer's exit status, the reported model or effort;
- judgment text beyond the first 4000 bytes of recorded output;
- a receipt relabelled as an older version, with the newer fields removed. The receipt version is not part of any hash. The packet version is, so a rule gated on the packet version is harder to dodge than one gated on the receipt version;
- a genuine run presented for another commit. `torture verify` is not told which commit you expect. Compare the packet's `candidate` or `candidateTree` with your own, or pass the preparation result to `torture handoff`, which compares them.

If you need more than consistency, rely on a copy the author of the change cannot write: the result `torture review` returned directly to you, or a digest of the receipt stored somewhere else. Whether TORTURE should provide such an anchor is an [open question](governance.md#open-questions).

## Scope of one review

TORTURE owns one review cycle.

A changed candidate requires a new review.

Repair, retry, merge, deployment, and multi-cycle orchestration are decisions outside this kernel.

This separation keeps a receipt tied to one exact question and one exact evidence set rather than silently carrying approval across changed work.
