# Reviewer setup

This page describes TORTURE 0.2.0-rc.14. Stable 0.2.0 is a future release.

TORTURE's critic is an installed coding-agent CLI that you have already
logged in to. The two bundled adapters are this subscription-CLI family:
Codex and Claude. You, or the skill acting for you, choose which one runs
each live review with `--reviewer`. TORTURE never chooses or substitutes a
reviewer runtime.

## Install and log in where the agent runs

Install the reviewer CLI by its vendor's instructions and log in as the
same user, with the same home directory, as the coding agent that runs
TORTURE. The reviewer runs as a child of `torture`, so it must be on the
agent's `PATH` and its login must be readable from the agent's
environment. Ask the agent to run the probe commands below through its own
shell tool; a check from another terminal can find a different binary or
login. If `type -a codex` or `type -a claude` lists several copies, the
first one on the agent's `PATH` is the one TORTURE probes and invokes.

## What TORTURE checks

`torture doctor` and every live `run` probe the reviewer runtime with its
own commands:

| Runtime | Binary on `PATH` | Version | Authentication |
| --- | --- | --- | --- |
| `claude` | `claude` | `claude --version` | `claude auth status` |
| `codex` | `codex` | `codex --version` | `codex login status` |

- **Installed** means the binary was found on `PATH`. It says nothing about
  authentication.
- **Admitted** means the version command succeeded and the CLI does not
  report that it is logged out. An authentication state TORTURE cannot read
  is admitted with a warning and may fail at invocation.
- `run` admits the selected runtime again on every live review. A doctor
  result is a point-in-time report and is never a selection.

Doctor's problem codes for reviewers are `no-admitted-reviewer` and
`selected-reviewer-not-admitted`; see [troubleshooting](troubleshooting.md).

## What is not checked in advance

Invocation features, the flags TORTURE passes when it reviews, are not
preflighted: no stable way to ask a CLI whether it supports them exists. A
reviewer CLI too old for those flags is admitted and then fails at
invocation. That review stops as `BLOCKED` with the CLI's error in the
receipt, and another review needs fresh authority. Update the CLI and
start a new review.

## Where the code goes

The [trust model](trust-model.md#reviewer-boundary) states this once: a
live review passes the packet to the reviewer CLI, which normally sends it
to its vendor's hosted model, and the Codex adapter's reads are not
confined to the packet.

## Isolation

- **Claude:** runs in plan mode with `--restricted`,
  `--disallowedTools WebSearch` and `--strict-mcp-config`. Its file tools
  are confined to the scratch directory holding the packet, it has no
  shell, and WebFetch is removed. `--disallowedTools` is passed to remove
  WebSearch. Saved adapter/control measurements on Claude Code 2.1.326
  observed that removal; the file-tool and shell measurements on 2.1.284
  were also repeated. These dated results do not establish behavior on your
  installed version, and receipt metadata retains its earlier conservative
  gaps. Network access is otherwise not constrained. These are permission flags, not an
  operating-system sandbox.
- **Codex:** runs with a read-only sandbox, which limits writes, not reads.
  Its read isolation has not been measured.

The receipt records the boundary each adapter used. The
[trust model](trust-model.md#reviewer-boundary) has the measurements.

## Model and effort

TORTURE passes no model or reasoning setting, and both adapters skip the
reviewer CLI's user configuration files:

- **Claude:** `--restricted` ignores user, project and local settings files.
  Managed settings still apply.
- **Codex:** `--ignore-user-config` skips `$CODEX_HOME/config.toml`.
  Authentication still uses `CODEX_HOME`.

A model or effort you set in those files therefore does not reach the critic.

The reviewer CLI does inherit the environment of the process that runs
TORTURE: the adapters pass it no environment of their own, unlike declared
checks, which run with a scrubbed one. An environment variable that the CLI
reads as configuration can therefore still set the model or effort. Which
variables a CLI reads is that CLI's behaviour; TORTURE neither lists nor
checks them.

The CLI's defaults, and any configuration it still reads from files or the
environment, decide the model and effort, and review quality depends partly
on them. The receipt records the runtime, its version and the flags it was
invoked with. It does not record the inherited environment, and it does not
attest which model answered. What reviewer identity a receipt should carry is
open question D2 in the
[integration protocol](integration-protocol.md#d2-reviewer-and-policy-identity).

## Cost

Readiness checks, in `doctor` and when `run` admits the reviewer, run the
reviewer CLI's probe commands (`--version` and its authentication status).
Beyond those, one live review cycle makes at most one critic invocation
through the selected reviewer runtime, under that CLI's own account, and
TORTURE never retries it. TORTURE makes no claim about how many provider or
model requests the CLI makes inside it. `doctor` and `run --prepare-only`
invoke no critic.
