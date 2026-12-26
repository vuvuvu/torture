# Getting started

This page takes you from nothing installed to a first TORTURE review, then
through scope acceptance, results and recovery. You can work at your own
terminal or through a coding agent that supports skills, such as Codex or
Claude Code. Terminal users can skip copying and activating the agent skill
in section 4; both paths need the same CLI and legitimate review inputs.

The check workflow is configured for Ubuntu 24.04 with Node 24. See
[packaging and CI](npm-packaging-and-ci.md#ci-protocol) for the distinction
between configured jobs and recorded test runs.

## Which version this page describes

This page describes TORTURE **0.3.0-rc.6**, an unpublished development candidate
for a later 0.3.0.
Install it from its local package tarball
([section 3a](#3a-before-publication-install-the-candidate-tarball)).
The registry instructions in section 3b apply only after publication.
Version **0.1.3** has only `run` and `verify` and cannot run the 0.3.0-rc.6
skill. If you have it installed, see [upgrading from 0.1.3](#upgrading-from-013);
for 0.2.0, see [upgrading from 0.2.0](#upgrading-from-020).

## 1. Prerequisites

- Node.js 24 or 26, for example from <https://nodejs.org> or a version
  manager (`nvm install 24`). Check with `node --version`.
- Git 2.42 or newer (TORTURE needs `git --attr-source`).
- For a live review, a reviewer CLI: Codex or Claude, installed and logged
  in. See [reviewer setup](reviewer-setup.md).

## 2. Choose the two directories

Two shell variables appear in every command below. Set them in the shell
you install from:

```sh
TOOLING_DIR="$HOME/torture-tools"          # holds the CLI; outside every project
AGENT_SKILLS_DIR="$HOME/.agents/skills"    # Codex personal skills
# AGENT_SKILLS_DIR="$HOME/.claude/skills"  # Claude Code personal skills
mkdir -p "$TOOLING_DIR"
```

`TOOLING_DIR` is any directory outside the projects you review. Keep it:
the agent runs the CLI from it, and later skill copies come from it.

`AGENT_SKILLS_DIR` is the personal skills directory your agent documents.
These two come from the agents' documentation (checked November 2026):

| Agent | Personal skills directory | Source |
| --- | --- | --- |
| Codex | `$HOME/.agents/skills` | [Codex skills](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills) |
| Claude Code | `~/.claude/skills` | [Claude Code skills](https://code.claude.com/docs/en/skills) |

For another agent, use the directory its documentation names. TORTURE
cannot check that you picked the right one.

## 3. Install the CLI outside your project

### 3a. Before publication: install the candidate tarball

You need the candidate's package tarball, `torture-0.3.0-rc.6.tgz`. If the
maintainer gave you one, place it at `$TOOLING_DIR/torture-0.3.0-rc.6.tgz` or
substitute its absolute path in the install command. Otherwise build it
from a source checkout of the candidate commit. Obtain the full commit ID
from the candidate handoff; a version label alone does not identify its source.
If no one handed you a commit ID, the candidate is the commit you cloned:
record `git rev-parse HEAD` before building, as below, and keep it with the
tarball hash.
To obtain a separate checkout, run `git clone https://github.com/vuvuvu/torture.git`,
then `cd torture` and `git checkout --detach <candidate-commit>` with that ID.
Use the guide in that checkout, rather than the guide on a moving `main`.

Before building, record the revision and check that the source is clean:

```sh
# in the selected candidate checkout
git rev-parse HEAD
git status --short    # expect no output; resolve unexpected changes before building
npm ci
npm pack --pack-destination "$TOOLING_DIR"
shasum -a 256 "$TOOLING_DIR/torture-0.3.0-rc.6.tgz"
```

`npm pack` builds `dist` and writes `torture-0.3.0-rc.6.tgz` into
`TOOLING_DIR`. Keep the source revision and tarball SHA-256 together. On
systems without `shasum`, use `sha256sum`. For a supplied tarball, compare
its hash with the maintainer's handoff and obtain the matching source/guide;
its filename and `--version` output cannot prove that relationship.

The package includes `README.md`, `skills/torture` and its references, but
not `docs/`. The packaged README carries the essential setup steps, and the
skill's references carry the doctor remedies. Keep the matching checkout for
this longer guide and its documentation links. The installed semantic reference is
`$TOOLING_DIR/node_modules/torture/skills/torture/references/intent-preparation.md`.
Then install the tarball:

```sh
npm install --prefix "$TOOLING_DIR" --no-save "$TOOLING_DIR/torture-0.3.0-rc.6.tgz"
"$TOOLING_DIR/node_modules/.bin/torture" --version    # 0.3.0-rc.6
```

### 3b. After publication: install from npm

Release candidates such as 0.3.0-rc.6 are never published to npm, so this section
does not apply to this version. Once stable 0.3.0 is on npm, name the
version, so you get that version even if `latest` has moved:

```sh
npm install --prefix "$TOOLING_DIR" --no-save torture@0.3.0
"$TOOLING_DIR/node_modules/.bin/torture" --version    # 0.3.0
```

The copied skill and installed CLI must match the version you installed. For
the stable version, use 0.3.0 wherever this page shows 0.3.0-rc.6.

`--prefix` keeps the install in `TOOLING_DIR`. Without it, npm installs
into the nearest parent directory that has a `package.json` or a
`node_modules` directory, such as your home directory, and `torture` may
then run an older copy found elsewhere on your `PATH`, or none. Neither
form changes a reviewed project's `package.json` or lockfile.

## 4. Copy the skill into your agent

The package bundles the skill at `node_modules/torture/skills/torture`.
Installing the package does not register it with any agent. Copy its
**contents** into `$AGENT_SKILLS_DIR/torture`:

```sh
mkdir -p "$AGENT_SKILLS_DIR/torture"
cp -R "$TOOLING_DIR/node_modules/torture/skills/torture/." "$AGENT_SKILLS_DIR/torture/"
```

Run the same two commands after every upgrade. They create the directory
on first use. On later runs they overwrite the bundled files (`SKILL.md`,
`references/`, `scripts/`) with the new version and leave any other files
in that directory alone; they delete nothing. If you edited a bundled file,
the copy replaces your edit.

Do not use the older `cp -R .../skills/torture "$AGENT_SKILLS_DIR/torture"`
form for upgrades. When the target already exists, that form creates a
nested `torture/torture` copy and leaves the old top-level files unchanged.

Check that the copy matches the CLI:

```sh
grep '^skillVersion:' "$AGENT_SKILLS_DIR/torture/SKILL.md"   # skillVersion: "0.3.0-rc.6"
```

Make the agent load the skill:

- **Codex** detects new and changed skills automatically; if `torture`
  does not appear, restart Codex. Invoke it explicitly with `$torture` or
  through `/skills`, or let Codex choose it from the skill's description.
- **Claude Code** picks up changes under `~/.claude/skills/` during a
  session. If `~/.claude/skills` did not exist when the session started,
  run `/reload-skills` or start a new session. Invoke it as `/torture`, or
  ask for a TORTURE review in your own words.

After an upgrade, start a new agent session, so no session keeps using
skill text it loaded earlier.

## 5. Make `torture` available to the agent

The agent runs `torture` by name, so `torture` must be on the agent's
`PATH`, not only on the `PATH` of the terminal you installed from. These
can differ:

- `export PATH=...` changes only the current shell and the processes it
  starts. An agent started from that shell inherits it. An agent started
  some other way does not: from a desktop app, an IDE, a new terminal, a
  service or a scheduled task.
- To make it persistent, add the line to your shell's startup file
  yourself (for example `~/.zshrc` or `~/.bashrc`), or to whatever
  configures the agent's environment. Which files an agent's command shell
  reads is that agent's behaviour, so test it from the agent, not only from
  your terminal.

```sh
export PATH="$TOOLING_DIR/node_modules/.bin:$PATH"
```

Write the expanded path if the startup file does not set `TOOLING_DIR`,
for example `export PATH="$HOME/torture-tools/node_modules/.bin:$PATH"`.

Then ask the agent to run these commands **through its own shell tool**
and show you the output:

```sh
command -v torture    # expect $TOOLING_DIR/node_modules/.bin/torture
type -a torture       # every torture on PATH, in lookup order
torture --version     # expect 0.3.0-rc.6, the same as skillVersion
torture review --help # expect --input, --interactive, --json and --accept-scope
command -v node       # the node that will run torture
node --version        # expect v24 or v26
```

`torture` starts with `#!/usr/bin/env node`, so it runs on the first `node`
on the agent's `PATH`, not necessarily the one you built or installed with.
That `node` must be version 24 or 26.

If `type -a` lists more than one `torture`, the first one wins. An older
copy earlier on the `PATH`, such as one installed globally or by the 0.1.3
instructions into a parent directory, shadows the one you just installed.
Put `$TOOLING_DIR/node_modules/.bin` first, or remove the stale copy yourself
after checking what it is. The readiness check in the next section, which
every review repeats, also stops when the CLI it finds differs from the
skill copy.

## 6. Check readiness

```sh
torture doctor --expect-version 0.3.0-rc.6
```

`torture review` runs this same check before every review, and the skill
passes the version from its own `skillVersion` with `--expect-version`. Run
it on its own to see what is installed before your first review. TORTURE itself creates or changes no
files during doctor; the only commands it runs are `git --version` and
each reviewer CLI's probe commands (such as `--version` and its
authentication status), which behave as that CLI does. It reports the
installed version, Node, Git, where artifacts will go, the temporary
parent, and every bundled reviewer runtime with whether it is installed
and admitted. It invokes no critic and chooses no reviewer. Exit 0 means
ready; exit 21 lists `problems`, each explained in
[troubleshooting](troubleshooting.md). Add `--reviewer codex` or
`--reviewer claude` to check only that one. Inside `torture review`, a
failed readiness check is reported as `readiness-failed` (exit 24) with the
doctor result in `stages.doctor.result`.

Run it where the agent runs: same user, `PATH`, home directory and
reviewer login. A doctor result from a different shell, container, sandbox
or machine says nothing about the agent's environment. Asking the agent to
run it is the reliable way.

## 7. Ask for a review

First gather the caller's actual request and the author's explicit account
of the change. Use the existing [intent-preparation reference](../skills/torture/references/intent-preparation.md#write-the-semantic-input)
to prepare mission, criteria, truthful intent provenance, genuine worker
claims, meaningful check commands and relevant evidence. It includes the
semantic JSON example used by both paths. The shorter
[evidence guide](../skills/torture/references/evidence-guide.md) helps choose
checks whose output would differ if a claim were false. For `verbatim-request`, include
the human's request word for word as `callerRequest`. Do not infer worker
claims from code or invent missing requirements to get past validation.
If the necessary account is unavailable, stop and obtain it.

Save input JSON outside the source repository, so current-state selection
does not accidentally include it. Checks run in fresh candidate extractions;
include dependency setup in the check command when needed.

There are two ways in. Both use the same `torture review` command, which
runs readiness, preparation, one review cycle, the verified handoff and
guarded cleanup, and writes every intermediate file itself. The full
reference is the [high-level review guide](high-level-review.md).

### Through your agent

Ask your agent, for example:

```text
Use the TORTURE skill with the Claude reviewer to review my current changes.
```

For a substantive review request, if you name no reviewer, the skill uses
the only installed reviewer CLI and tells you which, or asks you when both
are installed. A short request can be enough; the agent asks about material
ambiguity rather than inventing requirements or the worker's claims.

If you invoke just `$torture`, the skill first observes the current project
and installed tooling, then offers three choices: review the most likely
recent work, diagnose TORTURE in this environment, or provide your own review
request. It does not select a reviewer, prepare a candidate, run declared
checks or call a critic during that scan. Readiness problems remain visible
alongside the choices. See [environment discovery and diagnostics](../skills/torture/references/environment-and-diagnostics.md).
The menu is an agent chat response; noninteractive CLI behavior is unchanged.
Selecting diagnostics permits a local synthetic fixture, while a live
reviewer call requires separate explicit permission.

The review also needs the change author's explicit claims, separately from
your requirements. A worker report, commit message or PR description can
supply them. If none are available, the agent should request that missing
account rather than invent claims from the implementation to satisfy intent
validation. A caller-written interpretation is not the author's statement.

The agent writes these semantics (mission, acceptance criteria, worker
claims, checks) to a small input file outside your repository. That file
is the only one it writes. It then calls `torture review` with `--json`. The
first call prepares the candidate, shows the actual scope (changed paths,
included untracked files, omissions) and exits 23 without running any check
or critic. The agent inspects the scope, tells you if it is not the review
you asked for, and otherwise repeats the same call with
`--accept-scope <token>`. The token only detects change: if the scope or
the review input changed in between, the second call stops again before any
check runs.

### At your own terminal

```sh
torture review --current --reviewer claude --interactive
```

Run this inside the source repository. You can supply the same semantic
JSON as the agent path with `--input /absolute/path/review-input.json`, or
answer the missing-field prompts. Each criterion, claim and check command
is entered on its own line; a blank line ends that list. Blank required
answers remain absent and the command stops with `needs-input` before
preparation. Optional evidence fields can be supplied in the input file.
When the inputs are complete, it shows the prepared scope and runs the review only if you type
`yes`. Ctrl-C at the prompt rejects it. Without `--interactive`, the command
never prompts, even at a terminal. Use `--base <ref>` instead of `--current`
to review a committed candidate.

### Inspect the scope before accepting

For either path, compare the changed paths, base and candidate, included
untracked files and every omission with the requested review. Current mode
includes all non-ignored untracked files, which can include unrelated work.
It refuses tracked entries marked assume-unchanged or skip-worktree rather
than presenting a scope that may omit tracked edits.
Ignored untracked files are neither enumerated nor included; check for
material missing evidence yourself. Reject or revise an unintended selection.
A temporary commit is made again on each call, so its id can differ
between the scope call and the review; the token covers the candidate tree.
A scope token detects changes; accepting it is the caller's decision, not
proof that the scope is adequate.

### Exit codes

| Exit | Meaning |
| --- | --- |
| 0, 20, 21, 22 | A verified review with route `APPROVED`, `LOOP`, `BLOCKED` or `ESCALATE` |
| 23 | Needs input: semantics, a reviewer, a selection, or scope acceptance |
| 24 | Operational failure: readiness, preparation, storage, verification, cleanup or interruption |

Read `status` and `route` in the result; do not infer a route from an exit
code. A route appears only when TORTURE verified the receipt. An `exitCode`
inside `stages` belongs to that low-level command, not to the review: a
scope stop (exit 23) can carry `stages.handoff.exitCode` 21, which means the
handoff's lifecycle is incomplete, not `BLOCKED`.

### What leaves your machine and what runs on it

- **Sent to the reviewer:** a live review passes the packet (source, diffs,
  check output and project information) to the reviewer CLI, which
  normally sends it to its vendor's hosted model, under that CLI's own
  account. The Codex adapter's reads are not confined to the packet. See
  the [trust model](trust-model.md#reviewer-boundary).
- **Run locally:** declared checks are commands in your review input. Each
  runs on your machine with your normal access, in its own fresh candidate
  extraction, with a scrubbed environment, and can execute the code under
  review. The disposable candidate is not a sandbox; a check can modify files
  outside its extraction, including your source repository.
- **Calls:** apart from the reviewer CLI's readiness probe commands, each
  live review cycle makes at most one critic invocation, and TORTURE never
  retries it. TORTURE makes no claim about how many provider or model
  requests the CLI makes inside it.

### What a result looks like

The exchange below is **illustrative**: it shows the shape of a report,
not output from a real review. Your agent's wording will differ; the
fields come from the `torture review` result.

```text
You:   Use the TORTURE skill with the Codex reviewer to check that the new
       retry limit in src/fetch.ts never retries a 4xx response.

Agent: TORTURE review, lifecycle verified.
       Route: LOOP (valid-judgment)
       Reviewer: codex <version>, chosen by you
       Claim tested: requests that fail with 4xx are not retried.
       Scope: src/fetch.ts, test/fetch.test.ts; accepted by the agent
         after inspection; no untracked files included.
       Findings:
         - major, IMPLEMENTATION_DEFECT: a 429 response is retried, but the
           mission says no 4xx response is retried (src/fetch.ts:42).
       Checks: npm test -- fetch passed (exit 0).
       Evidence: base 3f2a9c1…, candidate e81b07d… (temporary review commit
         in a disposable repository); no omitted evidence.
       Verification: verified.
       Receipt: ~/.torture/runs/review-<id>/<receipt file>
       Cleanup: temporary review repository removed.
       The route is review information. It does not authorize a fix,
       another review, a merge or a deploy.
```

The four routes are `APPROVED`, `LOOP`, `BLOCKED` and `ESCALATE`; the
[README](../README.md#read-the-result) gives their meanings and
[routes](routes.md) how they are derived. "Verified" means the receipt is
consistent with its packet; it does not prove the software correct, or
that the critic missed nothing. A changed candidate needs a fresh review.
The `review-*` directory, holding the lifecycle records, packet and
receipt, stays after cleanup. If the process is killed before cleanup, run
`torture cleanup-subject --preparation <that directory>/preparation.json`;
it removes the disposable repository only when the ownership record
matches.

Report source preservation as an observation, not a capability guarantee.
Preparing a disposable clone does not make it impossible to write to the
source: declared checks run commands on your machine and are not an OS
sandbox. A before-and-after comparison can show that the source stayed
unchanged during this review. If source preservation is one of the critic's
criteria, disclose any missing observation in the packet; a comparison made
afterward does not retroactively become evidence in that receipt. Keep a
valid `BLOCKED` result when that evidence is missing, and identify any later
comparison as a separate caller observation.

### Recover from a stop

Read `status`, `invocation.state`, `verification.state` and the top-level
`route` together. Follow the [result reference](../skills/torture/references/results-and-follow-up.md)
for the full field meanings.

| Observed state | Next step |
| --- | --- |
| `needs-input`, invocation `not-invoked` | Supply the missing input or inspect and accept the scope. No critic ran. |
| Readiness or preparation failure, invocation `not-invoked` | Diagnose the reported stage. A new call still requires the original authority and the protocol's same-review conditions. |
| Invocation `invoked` | Inspect retained records and any verified result. Do not retry the critic automatically, including after verification or cleanup failure. |
| Invocation `indeterminate`, or missing/malformed output | Establish what happened from retained records. Do not assume the critic was never called or start another call without authority. |

An operational failure can retain a verified route, for example when cleanup
is refused after verification. Report both the failure and that route. A raw
route inside `stages` is not a verified outcome. Before critic invocation,
checks may still have run and had effects. See [interruption and recovery](high-level-review.md#interruption-and-recovery)
for guarded cleanup, and the [integration protocol](integration-protocol.md)
for retry authority. TORTURE does not retry a critic automatically.

## 8. Upgrade

Use the same `TOOLING_DIR` and `AGENT_SKILLS_DIR`:

1. Install the new version into `TOOLING_DIR`, with the tarball
   ([3a](#3a-before-publication-install-the-candidate-tarball)) or the
   pinned npm version ([3b](#3b-after-publication-install-from-npm)).
2. Copy the skill again with the two commands in
   [section 4](#4-copy-the-skill-into-your-agent).
3. Check that `grep '^skillVersion:' "$AGENT_SKILLS_DIR/torture/SKILL.md"`
   and `torture --version`, run by the agent, print the same version.
4. Start a new agent session and run
   `torture doctor --expect-version <that-version>` with the installed version.

The 0.3.0-rc.6 skill stops with `version-mismatch` when its copy and the
installed CLI differ. A 0.1.3 copy runs no readiness check and does not catch a mismatch, so
re-copying is required, not optional.

### Upgrading from 0.2.0

0.2.0 is the published npm release; 0.3.0 is planned and unpublished. Follow the
steps above for both the CLI and the skill. With a 0.2.0 CLI, the 0.3.0-rc.6
skill stops with `version-mismatch`.

- **Critic tools:** 0.2.0 starts the Claude critic without a tool allowlist. In
  a Claude Code cloud session that left the critic able to message, notify and
  schedule; see [the critic](claude-cloud.md#the-critic).
- **Receipts:** 0.2.0 cannot verify the receipts this version writes. This
  version still verifies receipts from 0.2.0. Upgrade every place that verifies.
- **Missing in 0.2.0:** packet inspection, snapshot reviews and
  `--reviewer-model` or `--reviewer-effort`.

### Upgrading from 0.1.3

- **CLI:** 0.1.3 has only `run` and `verify`. Run there, `torture review`
  and `torture doctor` print the usage text and exit 64, so the 0.3.0-rc.6 skill
  using a 0.1.3 CLI stops at its first command as a usage error. Install 0.3.0-rc.6 as above.
- **Where 0.1.3 went:** the 0.1.3 instructions ran `npm install` without
  `--prefix`, so that copy may sit in a parent directory's `node_modules`
  rather than in `torture-tools`. Use `type -a torture` from the agent to
  find every copy (see [section 5](#5-make-torture-available-to-the-agent)).
- **Skill:** repeating the 0.1.3 copy command on an existing skill
  directory created `$AGENT_SKILLS_DIR/torture/torture`. Check with
  `ls "$AGENT_SKILLS_DIR/torture"`. The section 4 commands update the
  top-level files and do not remove the nested copy. If it holds only an
  old TORTURE copy, you can remove it yourself.
- **Intents written by hand:** 0.3.0-rc.6 refuses intent version `"1"`.
  `torture review` binds intent version `"2"` to the prepared subject for
  you; its semantic input needs `intentSource` and `workerClaims`. A harness
  that writes its own intents for `torture run` must add both; see the
  [CLI integration contract](calling-torture.md#intent).

## Environment topology

Six places are involved:

| Place | What lives there |
| --- | --- |
| `TOOLING_DIR` (for example `~/torture-tools`) | The `torture` CLI and the bundled skill it shipped with |
| `$AGENT_SKILLS_DIR/torture` | Your copy of the skill, which must match the CLI's version |
| The agent's `PATH` | `torture`, `git` and the reviewer CLI, with its own login |
| Your source repository | Your work. Preparation leaves it unchanged; declared checks are not confined to the disposable copy |
| The temporary parent (normally the system temp directory) | The disposable review repository. `torture review` removes it through the ownership-guarded cleanup; a refusal is reported (exit 24) |
| `~/.torture/runs`, or `$TORTURE_HOME/runs` | One owner-only `review-*` directory per review, holding the lifecycle records (your input as received, readiness, preparation, scope, intent, run, handoff, cleanup, final result), the packet and the receipt. Kept; never pruned |

## Next

- [High-level review](high-level-review.md) for `torture review` input,
  scope tokens, results and recovery.
- [Reviewer setup](reviewer-setup.md) for each reviewer CLI.
- [Troubleshooting](troubleshooting.md) when something stops.
- [Trust model](trust-model.md) for what the review does and does not
  establish.
- [CLI integration contract](calling-torture.md) if you are writing a
  harness rather than using the skill.
