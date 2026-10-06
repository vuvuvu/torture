# Troubleshooting

Start with `torture doctor`, run in the environment your agent uses. Each
entry in its `problems` has a code and a `detail`; the codes are listed
first below. TORTURE itself creates or changes no files during doctor and
invokes no critic, so running it again costs nothing beyond the reviewer
CLIs' probe commands, which behave as each CLI does.

## Doctor problems

### `node-unsupported`

The Node running `torture` is outside the package's `engines` range (Node
24 or 26). Install a supported Node and make sure the agent's `PATH` finds
it before any other.

### `git-unavailable`

`git --version` did not run on the `PATH` doctor saw. Install Git, or add it
to the agent's `PATH`.

### `git-unsupported`

Git is older than 2.42, or printed no version doctor recognises. TORTURE
needs `git --attr-source`, added in 2.42; an older Git fails the review
during evidence capture.

### `artifact-root-invalid`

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
For the bundled skill this means your copy of the skill and the installed
CLI come from different releases: copy the skill again from
`node_modules/torture/skills/torture` in your tooling directory, or install
the version the skill expects.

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

## Other failures

### `run` exits 64: "a live review needs --reviewer"

`torture run` reviews only with the reviewer runtime you name. Pass
`--reviewer codex` or `--reviewer claude`, or use `--prepare-only` to build
the packet without a review. The two cannot be combined, and `--reviewer`
needs a runtime name, not a missing, empty or option value.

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
