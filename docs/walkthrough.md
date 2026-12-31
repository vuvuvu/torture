# Walkthrough — the single review cycle, stage by stage

This page describes TORTURE 0.4.0-rc.2.

TORTURE is a trust kernel that answers one bounded question: **did a
separate, fresh, non-editing critic find any material problem with this
change, against this evidence, at this time?** It answers it in exactly
one cycle — explicit evidence in, one decision receipt out — and refuses
to guess anywhere along the way: every undecided case routes to `BLOCKED`,
never to a silent default.

This document is a reader's guide to that cycle. Each stage describes
what goes in, what gets computed, what comes out, where the code lives,
and — most importantly — *why* the behavior is shaped this way. It
describes behavior only; the source and the deterministic fixture
oracle in `fixtures/` (zero model calls) remain the normative reference.

For normal agent use, see the bundled [TORTURE skill](../skills/torture/SKILL.md).
The [CLI integration contract](calling-torture.md) is for harness authors.
The source worktree may be dirty; the skill prepares the separate review
repository observed in the cycle below.

Orientation facts that shape everything below:

- No build step, no runtime dependencies: plain TypeScript functions run
  directly by Node, with the typechecker and the source invariants as the
  only enforcement surface.
- Hexagonal layout: `src/core/` is pure domain (no filesystem, no
  processes, no network); `src/ports/` declares the interfaces the core
  owns; `src/adapters/` implements them; `src/run.ts` composes one cycle;
  `src/cli.ts` parses arguments and prints.
- The kernel owns **one** cycle. `LOOP` is a route label meaning that
  what remains can be repaired; any repair loop is the calling harness re-invoking the
  kernel with fresh intents. Iteration lives outside, by design.

## The whole cycle at a glance

```mermaid
flowchart TD
    CLI["CLI entry<br/>src/cli.ts"] --> IV{"Intent and configuration valid?<br/>(budget; live: reviewer timeout)"}
    IV -- "no" --> OF["Operational failure, route null,<br/>exit 21 (no artifacts)"]
    IV -- "yes" --> RV{"Commit range valid?"}
    RV -- "no" --> B1["Operational failure, route null,<br/>exit 21 (no artifacts yet)"]
    RV -- "yes" --> WS{"Review workspace clean at the<br/>declared candidate?<br/>(prepared workspace rule)"}
    WS -- "no" --> B1
    WS -- "yes" --> AP{"Artifact base outside the<br/>review repository?"}
    AP -- "no" --> B1
    AP -- "yes" --> PO{"--prepare-only?"}
    PO -- "no" --> ADM{"Admitted reviewer runtime?<br/>probe gate"}
    ADM -- "no" --> B1
    ADM -- "yes" --> CG{"Judgment schema and critic<br/>prompt available?"}
    CG -- "no" --> B1
    CG -- "yes" --> EV["Evidence capture:<br/>diff, supporting files,<br/>then declared checks"]
    PO -- "yes" --> EV
    EV -- "failure, or over budget<br/>without any check results" --> B1
    EV -- "ok" --> PA["Packet assembly:<br/>canonical self-hash, byte budget,<br/>self-validation"]
    PA -- "over budget / invalid" --> B1
    PA -- "ok" --> WP["Create-only packet.json,<br/>re-read and re-validated from disk"]
    WP --> PO2{"--prepare-only?"}
    PO2 -- "yes" --> EXIT0["exit 0 — no kernel critic call"]
    PO2 -- "no" --> PC{"Workspace changed or<br/>unobservable after<br/>evidence capture?"}
    PC -- "yes" --> B1
    PC -- "no" --> FC["One fresh critic from a<br/>scratch directory,<br/>using the preflight reviewer,<br/>prompt and schema"]
    FC --> DV["Deterministic validation:<br/>shape, hash binding,<br/>logical contradictions"]
    DV --> MC{"Workspace changed or<br/>unobservable during<br/>the critic call?"}
    MC -- "changed" --> BR3["BLOCKED receipt<br/>critic-time-source-mutation"]
    MC -- "unobservable" --> BR5["BLOCKED receipt<br/>workspace-observation-unavailable"]
    MC -- "no" --> RC{"Reviewer process<br/>completed successfully?"}
    RC -- "no" --> BR4["BLOCKED receipt<br/>reviewer failure"]
    RC -- "yes" --> RR["Route = valid judgment status<br/>or BLOCKED if invalid;<br/>create-only receipt"]
```

Everything above evidence capture is preflight: it runs before any
declared, repository-controlled check executes, so a failure there costs no
check and leaves nothing on disk.

Two failure shapes exist, and the distinction matters. Before the critic
boundary, a failure is an **operational failure**: `route: null`, the stop
named in `problem`, exit 21, a JSON summary on stdout and no receipt (a
stop after the packet is written leaves the packet on disk). From the
critic boundary on, a failure
normally produces a `BLOCKED` **receipt** stored beside the packet — unless the
receipt itself cannot be persisted (then the result is `unpersisted`, exit
21, with the completed receipt returned in the structured output) or an
unexpected error escapes the cycle's own failure handling. Such an error may
leave partial artifacts and no structured summary. Inspect what actually exists.
A `--prepare-only` run never reaches the critic boundary, so it derives no
route: its stops are the same operational failures, with the same `problem`
and exit 21.
When storage succeeds, the refusal itself is recorded evidence.

---

## Stage 0 — CLI entry and the exit-code contract

**Source:** `src/cli.ts` (usage text, flag parsing, and command dispatch)

**In:** `process.argv` — a `run` command, a path to an intent file,
either `--reviewer <name>` or `--prepare-only` (exactly one), and optional
flags (`--out`, byte budget, critic timeout, critic model and effort).

**Computed:** unknown flags, missing required flag values, a live run
without a reviewer selection, `--reviewer` combined with `--prepare-only`,
a missing, empty or option-like `--reviewer` value, and invalid
byte-budget or reviewer-timeout values cause
usage to be printed and exit 64; a missing reviewer selection is named
on its own line before the usage, as are the other `--reviewer` errors. Numeric options
should be supplied as plain positive decimal integers; callers should not rely
on permissive parsing details. The intent file is read and parsed as JSON; an
unreadable or unparseable intent is an operational failure: it prints a
summary with `route: null` and a `problem`, and exits 21 immediately.

**Out:** the parsed intent is handed to `runCycle`, and the cycle's outcome is
printed as JSON. A receipt-bearing result normally uses its route as the
process exit code: `APPROVED=0`, `LOOP=20`, `BLOCKED=21`, `ESCALATE=22`
(`src/core/derive-route.ts`). A successful `--prepare-only` run also exits 0
without a critic or receipt; one that stops exits as its stop does, reports
`prepareOnly: true` and derives no route. An unpersisted completed receipt exits 21 for
storage failure.

**Why this shape:** the route-shaped exit code is the machine-readable verdict
for a completed persisted review. An outer coordinator can branch on it, but
must distinguish `--prepare-only` from approval and inspect
`receiptPersistence` before acting. Keeping flag names explicit and treating
unrecognized options as usage errors prevents silent fallback to unrelated
default behavior.

## Stage 1 — Intent validation

**Source:** `src/core/validate-intent.ts`, invoked at the start of
`runCycle` in `src/run.ts`

**In:** the intent object — repo path, `base` and `candidate` commit ids,
the caller-owned mission and acceptance criteria with their declared
`intentSource` (and the verbatim `callerRequest` when available), the
worker's explicit `workerClaims`, **at least one declared check**, optional supporting-file selectors, and optional
`knownRisks`/`omittedEvidence` disclosure lists.

This page follows a change review. A pinned snapshot uses intent `"3"`,
packet 1.2 and receipt 1.6; see the
[review guide](high-level-review.md#pinned-snapshot-explicit-alternative-to-a-change).

**Computed:** pure shape validation. For a change review `intentVersion` must be `"2"` (version `"1"` merged caller intent and
worker claims and is refused); `intentSource` must be declared and
`workerClaims` must be non-empty; both
commit ids must be full 40–64 character lowercase hex git object ids (short
SHAs are rejected on purpose — a pinned subject must be unambiguous);
the mission, every criterion, every claim, a `callerRequest` when present,
every check command, and every `knownRisks` or `omittedEvidence` entry must
contain a non-whitespace character (values are
recorded as written, never trimmed). That refuses a blank check command, but
an accepted command can still prove nothing: `true` exits 0.

**Out:** a list of violations. Any violation ends the cycle as an
`invalid-intent` operational failure (exit 21, no route, no packet, no
receipt) before anything touches the repository.

**Why this shape:** the intent is the *question* being asked. If the
question itself is malformed, no answer can be trusted, so the kernel
refuses to proceed. Requiring at least one declared check is a deliberate
policy: a change review with zero evidence commands would ask the critic
to approve prose, not behavior — the intent author must declare the
command that proves the change. `knownRisks` and `omittedEvidence` give
the author an honest disclosure channel, which later becomes something
the critic can hold claims against.

## Stage 2 — Verifying and reading the review subject

**Source:** `src/adapters/git-snapshot-reader.ts` — range validation,
evidence capture, and supporting-content reads

**In:** the validated intent.

**Computed:** three things, all read from git objects rather than the
working tree:

1. **Range validation** — the repo must resolve (`git rev-parse
   --show-toplevel`), both commits must exist as commit objects
   (`git cat-file -e`), and `base` must be an ancestor of `candidate`
   (`git merge-base --is-ancestor`). A review of a non-linear or
   nonexistent range is refused.
2. **The diff** — `git diff` between the two commits, plus `--stat` and
   the changed-file list, captured from the pinned commits. An empty diff
   is refused: there is nothing to review.
3. **Supporting contents** — each requested file is read with
   `git show <candidate>:<path>`, either whole or as a validated line
   range, and every embedded content blob is hashed on the spot. This
   happens before Stage 3 runs any declared check, so a missing file or an
   unusable range (`supporting-content`) costs no check.

Then, still before Stage 3, the packet's smallest possible size is compared
with the byte limit. That is the canonical size of the packet Stage 4 would
build with no check evidence and an empty timestamp, the only two values not
known yet, so the real packet can never be smaller. If it is already over the
limit, the run stops as `packet-over-budget` and no check runs. The final
packet is still measured exactly in Stage 4.

The packet is JSON text, so each of these is decoded from Git's output as
strict UTF-8, keeping a leading BOM, line breaks and any U+FFFD the file
really contains. Output that is not valid UTF-8 is refused, never replaced:
a diff, stat or changed-file list stops the cycle as `evidence-not-utf8`,
and a supporting file as `supporting-content` with `content-not-utf8` in its
detail (`unsafe-or-non-utf8-blob` for a snapshot file), all before any check
runs and with no packet or receipt. Git writes `Binary files ... differ` for
content it classifies as binary, normally because it contains a NUL byte,
and that line is kept as evidence. A diff that adds, removes or shows as
context any other bytes that are not UTF-8 cannot be reviewed through the
packet.

**Out:** an evidence set (diff, diffStat, changedFiles, check evidence,
supporting contents with content hashes) — or a problem label that ends
the cycle as an operational failure (`route: null`).

**Why this shape:** source-code evidence given to the critic is captured from
**pinned commits**, never from an unpinned working tree; declared checks are
executed against the pinned candidate, while mission, criteria, risks, and
omissions remain explicit caller-supplied review inputs. A later reader can
re-derive the Git diff and selected committed file content from the pinned
subject. `includedContentSha256` binds each embedded supporting-content value
to the packet's internal consistency checks; it does not authenticate the
historical truth of that content or make the file independently immutable.

## Stage 3 — Declared checks in a clean extraction

**Source:** `src/adapters/check-runner.ts` — orchestration, extraction,
and one bounded check

**In:** the declared check commands and the candidate commit.

**Computed:** each check gets its own root, created under an unpredictable
name only after the previous check has exited and its root was removed.
The root holds a private index of the candidate tree and a fresh
`git checkout-index` extraction (a clean
tree with no `.git`, no working-tree noise, no uncommitted edits, and every
tracked file byte for byte: the candidate's own `.gitattributes` cannot
drop files with `export-ignore`, rewrite them with `export-subst`, or hide
diff content with `-diff`, because all kernel Git calls read attributes
from the empty tree). A later check's directory and index do not exist,
and cannot be derived from the current path, while an earlier check runs,
so writing into its own extraction or its parent cannot change what a later
check observes. This separates checks from each other; it is not a sandbox,
and a check can still write anywhere its user can. Each check command runs inside its extraction with a
scrubbed environment — only `PATH`, `HOME`,
`TMPDIR`, a fixed locale, and a `TORTURE_DECLARED_CHECK=1` marker. In a
Claude cloud session (`CLAUDE_CODE_REMOTE=true`) it also gets the
container's proxy address and CA bundle paths, which tools such as npm need
to reach the network there; a proxy URL that carries a login is withheld. Each
run captures exit status, wall-clock duration, timeout detection, and
stdout/stderr **each keeping at most 8000 bytes of output, with any omission explicitly marked**.
`timedOut` is true only when the check's own timeout fired, and that check
records exit status 124. A check that exits on its own records its own exit
status, whatever the size of its output. A check ended by a signal its
timeout did not send records the shell convention, 128 plus the signal
number (137 for SIGKILL, 143 for SIGTERM), with `timedOut` false. A command
the shell cannot find records the shell's 127, and 125 is kept for a check
TORTURE could not start at all. The extraction directory is
recorded as each check's `cwd`, and the candidate SHA is recorded as each
check's `commit`.

The check's stdout and stderr go to two files in its root, not to in-memory
pipes, so output size can never end a check. After the check exits, TORTURE
records each file whole if it holds at most 8000 bytes. A longer file keeps
its first 2000 and last 6000 bytes, joined by a marker
(`...[omitted M of N bytes: kept the first 2000 and the last 6000]...`)
giving the bytes omitted from the middle and the output's real size. The
marker is added beyond the 8000 bytes, as the earlier marker was. The
tail gets most of the budget because test runners print failures and totals
last; a failure printed only in the omitted middle is not in the packet. Each cut
falls between UTF-8 characters, so up to three bytes fewer may be kept on
each side, and the marker gives the counts actually kept. Receipts written
by earlier kernels, whose packets kept only the first 8000 bytes, still
verify. The approval gate uses each check's exit status and timeout, not its
output, but the critic reads the output, so what is kept can influence its
judgment.

The recorded bytes must be valid UTF-8, under the same rule as Stage 2. If
those of either stream are not, the run stops with `evidence-not-utf8`, whose
detail names the stream, the command and how the check ended. No later check
runs, and no packet or receipt is written. A check stopped in the middle of
writing a character can cause this too. Bytes in the omitted middle do not
enter the packet, so they are not examined.

Before any of this, the raw files are copied to the cycle's capture directory,
so a refusal here or a packet over budget later does not lose them. The packet
and the critic do not use that copy. See
[what is captured](high-level-review.md#what-is-captured).

Writing output to files has two consequences. Output is not capped while
the check runs, so a runaway check can fill the disk until its timeout
fires; a check could already write anywhere its user can, so this adds no
new reach. And the check ends when its shell exits or its time runs out: a
background process it left in its process group is stopped, not waited for,
before the next check starts. If TORTURE cannot confirm that, the run stops
with `check-processes-not-contained`. A stop request that arrives while a
check runs ends it, and the run stops with `check-cancelled` before any
further check or the critic. See the
[trust model](trust-model.md#what-torture-stops-when-a-command-ends).

**Out:** a list of check-evidence records bound to the candidate commit.

**Why this shape:** check evidence must be *about the candidate*, not
about whatever happens to be lying around in the working directory.
Running from a clean extraction establishes that the command's working
directory contains the extracted candidate rather than the review repository's
working tree, and makes "the checks passed" a claim about that pinned tree.
This is execution-context separation, not an OS/filesystem/network sandbox for
the check command. The schema layer
later cross-checks each record's `commit` against the packet's
`candidate`, so evidence cannot silently attach to the wrong revision.
Bounded output keeps receipts small and honest — truncation is visible,
never silent.

## Stage 4 — Packet assembly: self-hashing and the byte budget

**Source:** `src/core/build-packet.ts` (assembly),
`src/core/canonical.ts` (canonical form and hashing),
`src/core/budget.ts` (admission), and packet self-validation

**In:** the subject (repo, commits, mission, criteria, disclosures) and
the captured evidence.

**Computed:** the packet object is assembled with its identity fields
initially empty, then it hashes **itself**:

```mermaid
flowchart LR
    P["Packet object<br/>(identity fields empty)"] --> S["Strip the self-referential<br/>packetSha256 / packetBytes"]
    S --> Q["Recursively sort object keys,<br/>serialize compact JSON"]
    Q --> H["SHA-256 hex<br/>= packetSha256"]
    Q --> B["UTF-8 byte length<br/>= packetBytes"]
```

The canonical form (`src/core/canonical.ts`) sorts keys at every
nesting level and serializes without whitespace, and the hash excludes
the two self-referential header fields — so the identity is stable no
matter when it is assigned. The packet then declares its own
canonicalization in a `canonicalization` field, so an auditor can
re-verify the binding from the artifact alone. The byte budget
(default 180 KB) is evaluated on the *canonical* byte count of the finished
packet, including the check evidence and timestamp Stage 2 could not know;
finally the packet validates itself with the full packet validator
(`src/core/packet-schema.ts`), which re-derives the hash, the
byte count, and every content hash from the assembled object.

**Out:** a self-validating packet — or `packet-over-budget` /
`packet-self-validation-failed`, both operational failures (`route: null`).

**Why this shape:** the packet is the *entire admitted review input*, so it
carries an internal consistency binding: anyone can recompute its declared
hash and detect a mismatch between the stored packet value and that hash. This
does **not** prove the artifact was never edited or authenticate its history;
someone able to rewrite both content and hash could create a different
internally consistent packet. The byte budget is a policy lever for
reviewability —
an oversized change cannot be honestly reviewed in one pass, so the
kernel refuses it and asks for smaller coherent slices instead of
pretending. Self-validation before persistence means the kernel never
writes an artifact it has not already proven internally consistent.

## Stage 5 — Create-only persistence and re-verification

**Source:** `src/adapters/fs-artifact-store.ts` (store), the run-dir
resolution, containment check, write, and re-read in `src/run.ts`
(`resolveRunDir` → artifact-location refusal → `writePacket` →
`store.readPacket` re-validation, then the prepare-only branch)

**In:** the validated packet.

**Computed:** the run directory is named from the packet's own identity —
the creation timestamp plus the first eight hex characters of
`packetSha256` — under the caller's `--out` or, without it, the durable
default root (`$TORTURE_HOME/runs`, else `~/.torture/runs`; never the
working directory). The kernel checks on resolved (realpath-normalized)
paths that artifacts do **not** land inside the observed review repository,
including inside a Git-ignored directory: the artifact base in preflight,
before any declared check runs, and the run directory again here before
anything is written. A violation refuses with
`artifact-dir-inside-review-workspace` and no packet on disk (kernel writes
must neither dirty the workspace nor become review evidence). The packet is then written with a **create-only application-level guard**: if
`packet.json` already exists at that path the write is refused. After
writing, the kernel re-reads the JSON from disk and re-validates the
*persisted artifact value*, not merely the in-memory object it intended to
write.

**Out:** a stored, re-verified packet. If `--prepare-only` was given, the
cycle ends here — exit 0, no kernel critic invocation, no receipt. The
declared checks have already run and may carry their own costs and effects.

**Why this shape:** TORTURE refuses to overwrite an artifact path it has
already created, so normal TORTURE operation adds new run artifacts rather
than replacing earlier ones. This is **not** immutable or append-only
filesystem storage: another process with filesystem access can still alter or
delete files. A re-prepare can legitimately produce a new packet identity —
for example because recorded check observations such as duration differ — and
land in a new directory. Re-validating from disk closes the
gap between "what I meant to write" and "what was written" — the
persisted binding must be the one that was verified. The prepare-only
stop exists so evidence assembly can be inspected (or audited) before
any reviewer is invoked.

## Stage 6 — Reviewer admission: probe before spend

**Source:** `src/adapters/reviewer/resolve.ts` (resolution by name) and
the probes in `src/adapters/reviewer/claude.ts` and
`src/adapters/reviewer/codex.ts`, invoked from `admitLiveReview` in
`src/run.ts`

**When:** in preflight, after the workspace entry gate and before Stage 2's
evidence capture, so before any declared check runs. Prepare-only skips
this stage and Stage 7 entirely.

**In:** the caller's reviewer selection. TORTURE never chooses one: a
live cycle without it stops earlier as the operational failure
`reviewer-not-selected`, and the CLI refuses it as a usage error.

**Computed:** the selected runtime, and only that runtime, is *probed*,
not assumed: the binary
must be found on `PATH`, `--version` must succeed, and the CLI's own
auth-status command must not explicitly report "not logged in". If the auth
state cannot be recognized, the runtime may still be admitted and can fail
later at invocation. Probes are cheap local commands with a 15-second timeout
— no model calls. An unadmitted selection is refused, never replaced by
another runtime, and a resolution that returns a runtime other than the
one selected is refused too. The probe result is kept.

**Out:** a resolved, admitted runtime, kept for the one critic call and
never resolved or probed again — or an **operational failure** with
`problem` `no-admitted-reviewer` and the probe summarized in its
violations, with no route, no packet and no receipt. An invalid reviewer timeout is
caught earlier still, as the operational failure `invalid-reviewer-timeout`.

**Why this shape:** this is the kernel's spend gate. A reviewer that is
absent or explicitly reports it is logged out is refused before a live call;
an unknown auth state is not treated as proof of authentication and may still
fail when invoked. The refusal is recorded with the same seriousness as a
review verdict. The adapters pass a model or reasoning
effort only when the caller selected one, and a selection the runtime is
known not to honour is refused here as `reviewer-configuration-unsupported`.
They skip the reviewer CLI's user configuration files, so without a selection
the reviewer runs with the CLI's own defaults
(see [reviewer setup](reviewer-setup.md#model-and-effort)), and TORTURE
requests read-only/non-editing, ephemeral/fresh, and structured-output behavior
through the selected CLI's supported controls. The gate enforces at source
level that TORTURE names no model: the kernel reviews *an agent's* judgment, not a specific model's.

## Stage 7 — Contract guards before invocation

**Source:** `src/run.ts`

**In:** the admitted runtime and the kernel's own assets — the judgment
schema and the critic prompt.

**Computed:** in preflight, right after admission: the judgment schema file
must be readable, non-empty, and parseable JSON; the critic prompt file must
be readable. The loaded text is what the critic receives; neither file is
read again after the checks. Each failure is an operational failure, with
no route, packet or receipt, and `problem` `schema-unavailable` or
`prompt-unavailable`.

**Out:** guaranteed-enforceable output shaping, or a recorded refusal.
The receipt records `policyIdentity`, which says which critic policy judged
it. `effectiveCriticPromptSha256` is the sha256 of the exact prompt the
selected runtime passes the reviewer, including adapter-added instructions,
with the packet's own `packetSha256` replaced by the literal `<packetSha256>`
so one policy hashes the same across packets. `effectiveJudgmentSchemaSha256`
is the sha256 of the exact schema text the runtime hands the reviewer: for
Claude the `$schema`/`$id`-stripped JSON passed to `--json-schema`, with the
number of verdicts the packet needs, so it differs between packets that need
different numbers; for Codex the schema file written verbatim. It is null when no reviewer invocation was
built. Runtime version and flags are recorded separately in reviewer
provenance. `torture verify` checks its shape only; an older policy is
different, not invalid.

**Why this shape:** the judgment schema is what makes the critic's answer
machine-checkable. If the schema were missing and the kernel proceeded
anyway, output-shape enforcement would be silently absent — the kernel
would be accepting free-form prose and guessing at its meaning. So the
kernel fails closed before the critic call, with the reason in
`problem`.

## Stage 8 — One fresh critic from a scratch directory

**Source:** `src/run.ts` (orchestration), the invocation builders in
`src/adapters/reviewer/claude.ts` and `src/adapters/reviewer/codex.ts`,
isolation evidence in both adapters, and shared plumbing in
`src/adapters/reviewer/shared.ts`

**In:** the admitted runtime, the packet, the schema, the prompt, and a
timeout (default 30 minutes).

**Computed:** a fresh scratch directory is created as the critic's
working directory:

```mermaid
flowchart TB
    subgraph scratch["Ephemeral scratch directory (critic's cwd)"]
        PK["packet.json — canonical copy of the packet"]
        PV["packet/ — the same packet as readable files"]
        RV["required-verdicts.json — which verdicts the packet needs"]
        SJ["judgment.schema.json — the output contract"]
        OJ["judgment.json — where the answer must land"]
    end
    PROMPT["Critic prompt +<br/>'echo packetSha256 exactly'"] --> CLI["reviewer CLI with<br/>read-only + ephemeral +<br/>structured-output flags"]
    PK --> CLI
    PV --> CLI
    RV --> CLI
    SJ --> CLI
    CLI --> OJ
    REPO["Target repository —<br/>not present in the scratch dir"] -.->|"already reduced to<br/>the packet's evidence"| PK
```

The canonical copy is one line, which reviewer file tools may cut short on a
large packet. `packet/index.json` therefore holds the same packet with line
breaks, and each long text (the diff, check output, supporting content) is its
own file that the index names. These files add and drop nothing, have names
fixed by the kernel, are deleted with the scratch directory, and are not part
of the receipt. The kernel cannot tell whether a critic read them all.

`required-verdicts.json` pairs the zero-based address of every criterion and
claim with its exact packet text (the quote for a snapshot claim), retaining
its source address in `statedIn`. It is derived from the packet, using the same
list the validator requires (`src/core/obligations.ts`); numbering inside the
text does not change the address. A judgment that leaves one out is refused as a
whole, and the call is not repeated. For Claude the inline schema also asks for
exactly that many verdicts, so the CLI can have the critic complete its answer
within the call. Neither replaces the validator, which still decides whether
each obligation has one verdict. Codex gets the list, not the count.

The packet is copied in canonical JSON, including its hash and byte-count
fields. The hash and byte count both exclude those two self-referential
fields. The prompt appends the packet's hash and instructs the critic to
echo it exactly — the answer must bind itself to the specific evidence it
reviewed. The adapters request non-editing execution: `claude` uses plan
mode with restricted tool access, no session persistence and an
inline output schema; `codex` runs ephemeral, config-ignoring, in a
read-only sandbox, writing its structured answer to a file. After the
call, what the runtime returned is copied raw to the cycle's capture
directory and the scratch directory is deleted. The extraction step
(`extractJudgment`) pulls the judgment out of the runtime's output format
and accepts it only if it is judgment-shaped; token usage is summarized
when the runtime reports it.

The prompt itself assigns a falsification job, not a plausibility check.
It separates observed evidence (diff, checks as recorded, supporting
content) from declared review context (known risks and omissions, which
show only that something was disclosed) and from obligations and claims
(which say what must hold, not that it does). For each criterion and claim
the critic asks what observed evidence would make it fail, looks for it,
and examines the packet for contradictions, defects, unsafe assumptions,
omissions, overclaims, and evidence gaps. It also looks for unclaimed
problems: material, review-relevant problems the worker never claimed or
mentioned, bounded to the obligations, the change and the evidence offered
for it, so the critic does not become a general repository auditor.
Materiality decides whether a problem is recorded at all; cosmetic cleanup
and style preferences are not findings, and there is no channel for
non-blocking notes. An observed defect is reported as a finding with its
packet evidence; a claim the packet does not establish is reported
separately as unsupported or ambiguous, which is not the same as false.
Finding no material reason to reject is itself a bounded judgment, never
proof of correctness. The prompt can require this work; whether a given
critic performs it is measured separately (`scripts/adversarial-probe.ts`),
not proved by the kernel.

**Out:** a judgment object or null, a closed execution result, bounded raw
output and stderr, a usage summary, and the exact invocation flags used. The
execution result distinguishes completion from nonzero exit, signal, timeout,
spawn failure, and adapter-boundary error.

**Why this shape:** freshness (no session persistence, ephemeral config)
means each review is a first impression, not a continuation of a
conversation that could have been steered. The packet is the intended
review context: the scratch directory deliberately contains only the
packet in its two forms, the list of required verdicts, the judgment schema, and the answer file — the reviewed
repository is not copied in — and the prompt instructs the critic to
judge only the packet. That context boundary is a contract about what is
supplied, not a strong operating-system or filesystem isolation
guarantee: the non-editing flags govern what the runtime is asked to do,
and depending on the selected runtime a reviewer process may still be
able to read other accessible paths. The read-only flags are *defense in
depth* for writes. Stage 10 independently checks for Git-visible changes
at observation points. The
isolation evidence recorded on the receipt is deliberately humble,
`strongIsolationEquivalent: false` with named gaps, because a receipt
must not overclaim what a CLI flag contract proves.

## Stage 9 — Deterministic validation: the kernel's own court

**Source:** `src/core/judgment-schema.ts` (shape) and
`src/core/validate-judgment.ts` (binding and contradictions)

**In:** the extracted judgment and the packet.

**Computed:** the judgment is judged — by code, not by the model that
produced it:

```mermaid
flowchart TD
    J["Critic output"] --> O{"Judgment-shaped<br/>JSON object?"}
    O -- "no" --> INV["invalid"]
    O -- "yes" --> SH{"Shape: consts, enums,<br/>findings, evidenceChecked,<br/>claims, routing?"}
    SH -- "violation" --> INV
    SH -- "ok" --> BIND{"judgment.packetSha256 equals<br/>packet.packetSha256?"}
    BIND -- "no" --> INV
    BIND -- "yes" --> LOG{"Logical contradictions?<br/>APPROVED with any finding, claim,<br/>or non-PASS evidence; APPROVED with<br/>failed packet checks; LOOP without<br/>findings; routing mismatches"}
    LOG -- "violation" --> INV
    LOG -- "clean" --> VAL["valid"]
    INV --> BLK["route BLOCKED"]
    VAL --> RT["route = judgment.status"]
```

Shape rules pin the closed vocabulary (statuses, severities, fault
domains, routing targets) and require every finding to carry evidence,
required action, and required evidence. The binding rule ties the
judgment to one packet by hash. The contradiction rules encode the
review contract: **APPROVED with even one minor finding is invalid** —
findings are for material problems, so a proportionate approval records
none; APPROVED requires all-PASS checked evidence and no failed packet
checks; `LOOP` requires at least one finding. The judgment's `returnTo` is a
consistency label, not an instruction: `APPROVED` must carry `Landing`,
non-approval must not, and `ESCALATE` must carry `Human`. A `minor` finding is
still a material problem that must be resolved before approval, only narrower
in consequence.

These rules judge what the critic recorded, plus the packet's own check
results, which the kernel reads directly: a failed or timed-out declared
check refuses approval even if the critic recorded nothing. The validator
does not read the diff for defects. A well-formed approval that records
nothing against a defective change is admitted, because the validator has
no knowledge of a problem the critic did not record.

**Out:** a validation result (`valid` + violations), computed purely from
the two JSON inputs.

**Why this shape:** this is the constitutional core — **the LLM never
validates its own judgment**. A critic that answers in prose, approves
while carrying a NOT_RUN evidence entry, or blesses a packet it never
bound to produces an invalid judgment, and the kernel routes `BLOCKED`
with the precise violated rules named on the receipt. The validator is
under test from two directions: the fixture oracle freezes its
decisions, and `torture verify` re-runs it against any stored receipt
and packet pair.

## Stage 10 — Workspace observation: entry gate and critic-time change detection

**Source:** the entry gate and exit observation in `src/run.ts`, the closed
observation type in `src/ports/snapshot-reader.ts`, and the Git adapter's
`observeWorkspace` in `src/adapters/git-snapshot-reader.ts`

**In:** the prepared review workspace: a Git repository the caller has
checked out at the exact candidate commit.

In normal skill use this is a temporary repository representing the selected
source state. The user's active source worktree is separate and may be dirty.

**Computed:** one closed observation — resolved repository root, exact
`HEAD`, and a `git status --porcelain` cleanliness fact, or a bounded
unavailable result — is taken *before any evidence collection or artifact
write*. The workspace must be clean with `HEAD` equal to the intent's
candidate. A dirty workspace (`workspace-not-clean`), a mismatched `HEAD`
(`workspace-candidate-mismatch`), or an observation that cannot complete
(`workspace-observation-unavailable`) refuses the run before any packet
exists, as an operational failure: `route: null`, exit 21, live and
`--prepare-only` alike. On a live review the same observation is taken
again once the packet is persisted, before the critic is invoked: a dirty
tree or a changed `HEAD` there happened during evidence capture (a declared
check wrote into the review repository, for example) and stops the run as
the operational failure `evidence-time-source-mutation`, with no critic
call and no receipt. After the critic returns, the observation is taken a
third time: a change since the pre-critic observation forces `BLOCKED` with
`critic-time-source-mutation`; an unavailable exit observation forces
`BLOCKED` with `workspace-observation-unavailable` and cannot be masked by
a reviewer failure or a valid approval (receipt schema 1.3).

**Out:** the receipt's compact `mutationCheck` (`checked` / `changed` /
bounded `reason`) and, on the exit paths, the route override.

**Why this shape:** an APPROVED receipt asserts "the critic reviewed this
evidence and objected to none of it." If the workspace changed under the
review, that assertion is unmoored. The read-only flags from Stage 8 are a
contract the harness asked for; this check is a measurement the harness
took — and refusing to guess when the measurement is unavailable (rather
than treating it as "no mutation") keeps the receipt honest about what was
actually observed. The claim is deliberately bounded to Git-visible
cleanliness at three points: no continuous monitoring, no actor attribution
(the reason names the window in which a change was seen, and receipts from
kernels up to 0.2.0-rc.12 record it for the wider entry-to-exit window),
no ignored-file coverage, and no detection of transient changes restored
between the observations. The kernel never creates, resets, cleans,
commits, repairs, deletes, or transfers the workspace — an unprepared or
dirtied workspace is the caller's to fix, which is why entry refusals
happen before any packet exists rather than as a receipt.

## Stage 11 — Route, receipt, and exit code

**Source:** route composition in `src/run.ts`, the pure policy in
`src/core/derive-route.ts`, receipt construction in `src/core/receipt.ts`, and
persistence through the artifact store.

**In:** the validation result, the judgment, the mutation check, and the
recorded provenance. Schema 1.3 provenance includes runtime name and version,
invocation flags, the closed execution result, bounded stderr and output, and
usage. Schema 1.6 adds the requested model and effort and, apart from them,
what the runtime reported; neither affects the route.

**Computed:** one pure function derives the schema 1.3 route. The primary
post-review precedence is: observed workspace change, unavailable workspace
observation, failed reviewer execution, then an invalid or missing judgment.
Only a completed execution with a valid judgment over an unchanged,
observed-clean workspace can use the judgment's status:

| execution | judgment validation | workspace during review | route | exit |
| --- | --- | --- | --- | --- |
| completed | valid APPROVED | clean at candidate | APPROVED | 0 |
| completed | valid LOOP | clean at candidate | LOOP | 20 |
| completed | valid ESCALATE | clean at candidate | ESCALATE | 22 |
| completed | invalid or missing | clean at candidate | BLOCKED | 21 |
| failed | any | clean at candidate | BLOCKED | 21 |
| any | any | changed | BLOCKED | 21 |
| any | any | unobservable | BLOCKED | 21 |

Versions 1.0 through 1.2 keep their historical route interpretation. They
do not contain enough workspace facts for the schema-1.3 observation rule;
in particular, a 1.2 receipt whose status observation could not complete
still re-derives under its own era rules.

The receipt is assembled as one authority with many views: the subject
(repo, commits, mission, criteria), the evidence identity (packet hash
and byte count), the reviewer boundary (provenance, isolation evidence,
usage), the judgment itself, the validation result, the route with its
reason, and the mutation check. Its `receiptId` is derived from the
packet hash, runtime, timestamp, and a random nonce, so every receipt is
unique even for identical packets. It is written beside the packet using the
same exclusive create-only artifact-store rule. The cycle then reports
`receiptPersistence` as either `persisted`
with that durable path or `unpersisted` with bounded storage failure detail.
If persistence fails, the exact completed receipt is returned without changing
its route or invoking another critic, while the command exits 21. An outer
coordinator may persist that same value and run ordinary verification; the
kernel adds no retry or recovery lifecycle.

**Out:** normally one receipt on disk, the JSON outcome on stdout, and a
process exit code equal to the route. An unpersisted outcome includes the full
receipt but is not actionable and exits 21 even when the receipt route is
`APPROVED`. The caller verifies a persisted receipt before acting.

**Why this shape:** "one authority, many views" — anything anyone wants
to know about the decision must be a projection of the receipt, never a
side channel. The receipt deliberately over-includes (flags, versions,
bounded output, isolation gaps) because a promise is only as good as its
provenance: a later reader must be able to see *which critic, which
evidence, which rules* produced the verdict. `LOOP` here means that
the critic named repairs for what remains, to the candidate or to the
evidence. The kernel hands back the findings and exits; whether to repair and re-review is the calling harness's decision,
never the kernel's.

## Stage 12 — The BLOCKED family: every way a cycle refuses to guess

**Source:** `deriveRoute` in `src/core/derive-route.ts` and the guard sites
in `src/run.ts` listed below

Refusals before reviewer execution handling (invalid range, the prepared-workspace
entry refusals, the preflight refusals for artifact placement, reviewer
admission, schema and prompt, and the evidence and packet stops) are not in
this family: they are operational failures with `route: null`, the stop
named in `problem`, and no receipt. Release candidates up to 0.2.0-rc.12
reported them as route `BLOCKED` with no receipt. Kernels before `0.1.3+repair.5` found admission, schema and prompt
failures after the packet and wrote a skip receipt for them: a null reviewer
boundary carrying an explicit `skipReason`, a null judgment,
`validation.valid: false` with named violations, and `mutationCheck` marked
`checked: false` with reason `review-not-launched`. Those receipts still
verify; this kernel no longer writes them. After a receipt is built, a
persistence failure reports `unpersisted` instead. Configuration and input failures (invalid intent, an invalid budget
or timeout from the environment, an invalid default artifact-root
configuration, kernel-version loss) are operational failures too. A recoverable
unexpected exception reports `internal-error`, also an operational failure.
An operational failure is never itself a review route. Before route
derivation it reports `route: null`; after a review route has already been
derived, that `route` and `routeReason` are preserved, but the result stays
non-actionable because the required durable receipt was not persisted and
verified. An adapter failure building the invocation can yield `BLOCKED`
without entering `runtime.invoke`. The operational stops before reviewer
execution handling are named in `problem`:

| problem | guarded at | meaning |
| --- | --- | --- |
| `workspace-not-clean` | entry gate in `src/run.ts` | the review workspace carries Git-visible changes — refused before evidence, packet, or spend |
| `workspace-candidate-mismatch` | entry gate in `src/run.ts` | workspace `HEAD` is not the declared candidate |
| `workspace-observation-unavailable` | entry observation in `src/run.ts` | the workspace could not be observed |
| `evidence-time-source-mutation` | pre-critic observation in `src/run.ts` | the review workspace changed while declared checks ran or the packet was persisted; the packet exists, no critic was invoked |
| `workspace-observation-unavailable` | pre-critic observation in `src/run.ts` | the workspace could not be observed after evidence capture |
| `artifact-dir-inside-review-workspace` | preflight artifact-base check and run-dir containment check in `src/run.ts` | the artifact directory lies inside the review repository (Git-ignored ones included) |
| `no-admitted-reviewer` | preflight reviewer resolution | the selected runtime did not pass its probe; no kernel critic was invoked |
| `schema-unavailable` | preflight contract guards | judgment schema missing, empty, or unparseable |
| `prompt-unavailable` | preflight contract guards | critic prompt unreadable |

The `BLOCKED` family proper, each a `routeReason` recorded in a receipt:

| routeReason | guarded at | meaning |
| --- | --- | --- |
| `workspace-observation-unavailable` | exit observation in `src/run.ts` | the workspace could not be observed after the critic boundary; this blocks approval and outranks reviewer failure |
| `invalid-judgment` | deterministic validation | the critic answered, but the answer failed validation |
| `critic-time-source-mutation` | exit observation | the workspace changed across the critic boundary, since the pre-critic observation (dirty tree or changed `HEAD`) |
| `reviewer-nonzero-exit` | reviewer execution | the process returned a nonzero status |
| `reviewer-signalled` | reviewer execution | a signal ended the process |
| `reviewer-timed-out` | reviewer execution | the bounded invocation timed out |
| `reviewer-spawn-failed` | reviewer execution | the reviewer process could not start |
| `reviewer-adapter-error` | reviewer boundary | a reviewer-port method failed unexpectedly |

**Why this shape:** a skip is not a failure to review — it is a recorded
decision with a reason, which is precisely what downstream consumers need
to distinguish "the kernel decided no" from "the kernel never ran." A
`BLOCKED` receipt is never a guess and never an approval; it is the
system's way of saying *undecided*, out loud, with evidence.

## After the cycle — verify the result

Under normal TORTURE operation, the artifact store grows by adding run
directories under the durable default root (`$TORTURE_HOME/runs`, else
`~/.torture/runs`) or the caller's `--out`: one owner-only directory per
cycle, named by creation time and packet-hash prefix, holding `packet.json`
and, for reviewed cycles, one `receipt-<id>.json`. A `capture-<random>`
directory beside it holds the raw check and critic output. Packet and receipt stay
together because verifying the receipt needs the packet. Run directories
are retained after the disposable review repository, check extractions and
critic scratch are gone; TORTURE never prunes them. TORTURE refuses to
overwrite an existing artifact path, but it does not make the surrounding
filesystem append-only or immutable.
Two tracked zero-model checks cover the release path:

1. **The behavioral oracle** — `check.ts` runs the maintained
   deterministic check suite from `fixtures/` (judgment validation,
   canonical hashing, packet binding, budget, invocation contracts,
   cycle scenarios with a stub critic — including the workspace entry,
   exit, and artifact-location gates — plus source invariants).
   `npm run check` adds typechecking and an installed-package consumer
   scenario.
2. **Consumer re-derivation** — `torture verify --receipt <path>` re-checks
   one receipt against its packet: packet identity, hash binding, judgment
   validity under the supported receipt-version rules, and the route.
   For a receipt that records a critic judgment, judgment validity means
   the validity flag and the ordered rule ids, re-derived from that
   judgment; for one that records none, only that it records
   `valid: false`. Violation wording is diagnostic and is not compared.

**Why this matters:** the kernel's promise is deliberately bounded. APPROVED
means *this critic, this slice, this evidence, this time*, not "the code is
correct." The producer path and each stored result can be checked without
paying for another model call. Broader live and adversarial test programs
stay outside this repository.
