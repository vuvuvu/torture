# Getting started

This page takes you from nothing installed to a first TORTURE review, and
says where each piece lives. It assumes a coding agent that supports
skills, such as Codex or Claude Code.

Tested on Linux (Ubuntu 24.04) with Node 24 and 26. Other platforms are not
tested.

## 1. Prerequisites

- Node.js 24 or 26.
- Git 2.42 or newer (TORTURE needs `git --attr-source`).
- For a live review, a reviewer CLI: Codex or Claude, installed and logged
  in. See [reviewer setup](reviewer-setup.md). A live review passes the
  packet, which holds source, diffs, check output and project information,
  to that CLI, which normally sends it to its vendor's hosted model (see the
  [trust model](trust-model.md#reviewer-boundary)).

## 2. Install the CLI outside your project

```sh
mkdir -p "$HOME/torture-tools"
cd "$HOME/torture-tools"
npm install --prefix "$HOME/torture-tools" --no-save torture
export PATH="$HOME/torture-tools/node_modules/.bin:$PATH"
torture --version
```

`--prefix` keeps the install in `torture-tools`. Without it, npm installs
into the nearest parent directory that has a `package.json` or a
`node_modules` directory, such as your home directory, and `torture` may
then run an older copy found elsewhere on your `PATH`, or none.

If `torture --version` prints 0.1.x, only `run` and `verify` are available;
the other commands described here need 0.2.0 or later.

## 3. Copy the skill into your agent

Copy the whole `node_modules/torture/skills/torture` directory into the
skills directory your agent documents, under the name `torture`:

```sh
cp -R node_modules/torture/skills/torture "$AGENT_SKILLS_DIR/torture"
```

Copy it again after every upgrade. The copy carries the version it shipped
with; its readiness check stops when that differs from the installed CLI.

## 4. Check readiness

```sh
torture doctor
```

TORTURE itself creates or changes no files during doctor; the only commands
it runs are `git --version` and each reviewer CLI's probe commands (such as
`--version` and its authentication status), which behave as that CLI does.
It reports the installed version, Node, Git, where artifacts will go, the
temporary parent, and every bundled reviewer runtime with whether it is
installed and admitted. It invokes no critic and chooses no reviewer. Exit
0 means ready; exit 21 lists `problems`, each explained in
[troubleshooting](troubleshooting.md). Add `--reviewer codex` or
`--reviewer claude` to check only that one.

The skill runs doctor itself before every review, so this step is for you
to see the state up front.

## 5. Ask for a review

Ask your agent, for example:

```text
Use the TORTURE skill with the Claude reviewer to review my current changes.
```

If you name no reviewer, the skill uses the only installed reviewer CLI and
tells you which, or asks you when both are installed. Apart from the
reviewer CLI's readiness probe commands, each live review cycle makes at
most one critic invocation through the selected reviewer runtime, under
that CLI's own account, and TORTURE never retries it. Declared checks run
on your machine in the temporary review repository and can execute the code
under review.

The agent reports the route (`APPROVED`, `LOOP`, `BLOCKED` or `ESCALATE`),
findings or the blocker, the checks, whether the review verified, and where
the receipt is. A route is review information: it grants no authority to
repair, re-review, merge or deploy.

## Environment topology

Six places are involved:

| Place | What lives there |
| --- | --- |
| Tooling directory (for example `~/torture-tools`) | The `torture` CLI and the bundled skill it shipped with |
| The agent's skill directory | Your copy of the skill |
| The agent's `PATH` | `torture`, `git` and the reviewer CLI, with its own login |
| Your source repository | Your work. TORTURE never writes to it |
| The temporary parent (normally the system temp directory) | The disposable review repository. `cleanup-subject` removes it only when its ownership record validates; a refusal is reported |
| `~/.torture/runs`, or `$TORTURE_HOME/runs` | One run directory per review, holding the packet and receipt. Kept; never pruned |

Doctor, `run` and the reviewer must all run in the environment the agent
uses: the same user, `PATH`, home directory and reviewer login. A doctor
result from a different shell, container, sandbox or machine says nothing
about the agent's environment.

## Next

- [Reviewer setup](reviewer-setup.md) for each reviewer CLI.
- [Troubleshooting](troubleshooting.md) when something stops.
- [CLI integration contract](calling-torture.md) if you are writing a
  harness rather than using the skill.
