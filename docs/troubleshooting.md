# Troubleshooting

This page describes TORTURE 0.4.0-rc.2.

Start with `torture doctor`, run in the environment your agent uses. Each
entry in its `problems` has a code and a `detail`; the codes are listed
first below. TORTURE itself creates or changes no files during doctor and
invokes no critic, so running it again costs nothing beyond the reviewer
CLIs' probe commands, which behave as each CLI does.

## Doctor problems

### `node-unsupported`

The Node running `torture` is outside the package's `engines` range (Node
22 (22.19 or newer), 24 or 26). Install a supported Node, for example from <https://nodejs.org> or
with a version manager (`nvm install 24`), and make sure the agent's `PATH`
finds it before any other: `torture` runs on the first `node` on that `PATH`.
Ask the agent to run `node --version` and `command -v node` through its own
shell tool; your terminal's answer can differ.

### `git-unavailable`

`git --version` did not run on the `PATH` doctor saw. Install Git, or add it
to the agent's `PATH`.

### `git-unsupported`

Git is older than 2.42, or printed no version doctor recognises. TORTURE
needs `git --attr-source`, added in 2.42; an older Git fails the review
during evidence capture.

### `artifact-root-invalid`

For a sandboxed agent, first compare the reported path with the agent's
writable roots. If the sandbox excludes the normal artifact directory, use
[native approval for a review](../skills/torture/references/environment-and-diagnostics.md#native-approval-for-a-review)
before changing permissions or moving artifacts. A ready doctor does not
test provider access or grant permission to run a live review.

The default artifact root cannot be used. Usually `TORTURE_HOME` is set to
a relative path (it must be absolute), the home directory cannot be
determined, or the nearest existing directory on the way to
`~/.torture/runs` is not writable. Set `TORTURE_HOME` to an absolute,
writable directory. This check is indicative: a destination that cannot be
written is found for certain only when a review writes its packet.

### `temp-parent-invalid`

The system temporary directory, where the disposable review repository is
created, does not resolve to a writable directory. Fix `TMPDIR` or the
directory's permissions.

### `version-mismatch`

The version passed with `--expect-version` differs from the installed CLI.
For the bundled skill this means your copy of the skill and the `torture`
the agent found come from different releases. Two common causes:

- The skill was not copied again after an upgrade. Copy it from the
  tooling directory with the commands in
  [getting started](getting-started.md#4-copy-the-skill-into-your-agent),
  then start a new agent session.
- The agent runs a different `torture` from the one you upgraded. Ask the
  agent to run `type -a torture` and `torture --version`; if an older copy
  comes first on its `PATH`, put `$TOOLING_DIR/node_modules/.bin` first (see
  [getting started](getting-started.md#5-make-torture-available-to-the-agent)).

Or install the version the skill expects. `detail` names both versions.

### `reviewer-configuration-unsupported`

`torture review` and `torture run` report this; doctor does not. The selected
reviewer is known not to honour `--reviewer-model` or
`--reviewer-effort` as given. `detail` says why. No check ran and no critic was
called. Correct the option, or drop it to use the reviewer's defaults;
TORTURE never substitutes a value. See
[what is refused](reviewer-setup.md#what-is-refused).

### `no-admitted-reviewer`

Doctor was run without `--reviewer` and no bundled reviewer runtime is
admitted. Check `installedReviewerRuntimes`: if it is empty, install Codex
or Claude, or put it on the agent's `PATH`; if a runtime is installed but
not admitted, its probe `errors` say why, usually that it is logged out.
See [reviewer setup](reviewer-setup.md).

### `selected-reviewer-not-admitted`

The runtime named with `--reviewer` is not admitted. Its probe `errors` say
why: the binary was not found, `--version` failed, or the CLI reports it is
logged out. A name other than `codex` or `claude` is never admitted.
Doctor and `run` never substitute another runtime; choosing a different
one is your decision.

## Installation and upgrade

### The agent reports `torture: command not found`

The agent's `PATH` does not include your tooling directory. An `export
PATH=...` typed in one terminal reaches only that shell and the processes
it starts, not an agent started from a desktop app, an IDE or another
terminal. Make the `PATH` change persistent where the agent's environment
comes from, then ask the agent to run `command -v torture` to confirm. See
[getting started](getting-started.md#5-make-torture-available-to-the-agent).

### `torture doctor` prints the usage text and exits 64

Check the invocation for unsupported arguments and run `torture --version`
and `type -a torture` from the agent. Version 0.1.3 has only `run` and
`verify`; an older binary on the agent's `PATH` may be the cause. For the
0.4.0-rc.2 skill, install the matching [CLI version](getting-started.md#3-install-the-cli-outside-your-project).

### The skill does not appear in the agent

Check that `SKILL.md` sits directly in `$AGENT_SKILLS_DIR/torture/` and that
`AGENT_SKILLS_DIR` is the agent's documented personal skills directory
(`$HOME/.agents/skills` for Codex, `~/.claude/skills` for Claude Code).
Codex detects new skills automatically; restart it if the skill is
missing. In Claude Code, run `/reload-skills` or start a new session when
`~/.claude/skills` did not exist when the session began.

### A nested `torture/torture` directory

The older copy command, `cp -R .../skills/torture "$AGENT_SKILLS_DIR/torture"`,
creates `$AGENT_SKILLS_DIR/torture/torture` when the target already exists
and leaves the top-level files unchanged. Copy with the commands in
[getting started](getting-started.md#4-copy-the-skill-into-your-agent),
which update the top-level files. They do not remove the nested copy; if it
holds only an old TORTURE copy, you can remove it yourself.

## Other failures

### `run` exits 64: "a live review needs --reviewer"

`torture run` reviews only with the reviewer runtime you name. Pass
`--reviewer codex` or `--reviewer claude`, or use `--prepare-only` to build
the packet without a review. The two cannot be combined, and `--reviewer`
needs a runtime name, not a missing, empty or option value.

### The packet is over budget

`packet-over-budget` means the evidence does not fit the limit (180,000
canonical bytes by default). No critic was invoked and no packet was kept. If
checks ran, their full output is in the capture directory the result names.
TORTURE never trims evidence to fit. When `detail` says the packet "would be at
least" some size, no check ran: the diff, supporting files and input are too
large on their own. When it gives the packet's exact size, the finished packet
was measured after declared-check processing. Its check evidence or another
field completed at that point can account for the difference. Drop supporting
files or line ranges the review does not need, or split the change and review
each part. For a change review you can also raise `--max-packet-bytes`, which
keeps the scope token valid; a pinned snapshot is held to 180,000. Do not
narrow the mission or criteria to fit without the authority to change them.

### The artifact directory cannot hold a capture

`capture-storage-unavailable` means TORTURE could not create a directory for
the check results under the artifact root or `--out`; `detail` gives the system
error. No check ran and no critic was invoked. Fix the path, its permissions or
the free space, then start again.

An `evidenceCapture` entry with `state: "failed"` is different: a check or the
critic ran and its output could not be stored. Copy the files at its
`temporaryPath` and `partialFiles` first, then fix the storage. See
[what is captured](high-level-review.md#what-is-captured).

### A declared check changed the review repository

Checks run in their own extraction of the candidate, so a check normally
cannot touch the review repository. One that writes there by absolute path
is found when TORTURE observes the repository again before the critic. The
review stops as an operational failure, `evidence-time-source-mutation`,
with the Git status in `detail`. No critic was invoked and no receipt was
written. Make the check write only inside its working directory, then start
a new review.

### The reviewer CLI fails when the review starts

Reviewer invocation features are not checked in advance, so a reviewer CLI
too old for the flags TORTURE passes is admitted and then rejects them. The
review stops as `BLOCKED` with a `routeReason` such as
`reviewer-nonzero-exit` and the CLI's error in the receipt. The critic
boundary was crossed, so another review needs fresh authority from you:
update the CLI, then start a new review.

### The provider fails or times out during the review

A provider outage, a quota limit or a timeout during the one critic
invocation stops the review as `BLOCKED` (`reviewer-nonzero-exit`,
`reviewer-timed-out` and similar). TORTURE never retries it. Another review
is another critic invocation and needs your authority.

### No reviewable change

For current work, `prepare-subject` fails with `no-reviewable-change`
(exit 21) when nothing differs from `HEAD`, and reports `prepared: false`
with `no-reviewable-superproject-change` (exit 0, no subject kept) when the
only differences are material it cannot represent, listed in
`omittedEvidence`. Select the committed candidate you meant, or review the
omitted material another way.

### Material omissions

Preparation lists what it left out in `omittedEvidence`, and ignored files
are never included automatically. If an omitted file matters to the review,
incorporate it into the candidate or disclose it in the intent; do not
present the review as covering it.

### `unsafe-current-index-flags`

Git reports a tracked entry marked assume-unchanged or skip-worktree. Those
flags can hide worktree changes, so preparation refuses `--current` before
creating a candidate. TORTURE does not modify the index. Use a checkout
without flagged entries or review a committed candidate. For low-level
callers this is preparation exit `21`, not a `BLOCKED` review route.

### A temporary review repository was left behind

Remove it only with `torture cleanup-subject --preparation <file>`, passing
the saved, complete `prepare-subject` result. Cleanup removes the subject
only when its ownership record matches, and refuses otherwise without
removing anything. Never delete it by name or path.

### Run directories accumulate

Each review keeps one run directory, holding its packet and receipt, under
`~/.torture/runs` (or `$TORTURE_HOME/runs`). TORTURE never prunes them.
Packets hold source and check output and are owner-only; delete old run
directories yourself when you no longer need their receipts.
