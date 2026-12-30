# Reviewer setup

This page describes TORTURE 0.4.0-rc.1.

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
If that file changes between the probe and the launch, TORTURE refuses to
launch it. If the file is a wrapper script, only the script is compared, not
the program it starts. See the [trust model](trust-model.md#reviewer-boundary).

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

A live review passes the packet to the reviewer CLI, which normally sends
it to its vendor's hosted model. Review the source selection, supporting
files and check commands before authorizing that transfer. See the
[trust model](trust-model.md#reviewer-boundary).

## Isolation

- **Claude:** requests plan mode with `--restricted`,
  `--tools Read,Glob,Grep`, `--disable-slash-commands`,
  `--disallowedTools WebSearch` and `--strict-mcp-config` to limit file and
  tool access. The [historical measurements](trust-model.md#reviewer-boundary)
  describe observed file, shell and tool behavior on named CLI versions.
  These flags are not an OS sandbox or a general network restriction.
- **Codex:** requests a read-only sandbox. It restricts writes and does not
  confine reads to the packet; the reviewer can access other readable paths.
  Codex may also load your personal skills: `--ignore-user-config` did not stop
  codex-cli 0.180.0 from trying. Whether their text reaches the critic is not
  known.

The receipt records the boundary each adapter used. The
[trust model](trust-model.md#reviewer-boundary) has the measurements.

## Model and effort

TORTURE never chooses a model or a reasoning effort. You can, for one review:

```sh
torture review --base main --input review.json --reviewer claude \
  --reviewer-model <model> --reviewer-effort high
```

`torture run` takes the same two options, and both work with
`--inspect-packet`. Each is optional and independent. TORTURE passes the value
to the reviewer unchanged:

| Reviewer | `--reviewer-model` becomes | `--reviewer-effort` becomes |
| --- | --- | --- |
| `claude` | `--model <model>` | `--effort <effort>` |
| `codex` | `--model <model>` | `--config model_reasoning_effort="<effort>"` |

Effort is one of `low`, `medium`, `high`, `xhigh` or `max`. A model is any name
the reviewer accepts, including an alias. The scope token of `torture review`
binds both, so repeat them on the accepting call.

### What is refused

A selection the reviewer is known not to honour stops with
`reviewer-configuration-unsupported`, before declared checks and the critic.
Nothing is substituted. These cases were measured with the real CLIs against a
local stub server, with no provider call (Claude Code 2.1.357, codex 0.179.0
and 0.180.0):

- **Any other effort name.** Claude Code only warns about one it does not know
  and runs with its default. Codex lists `ultra` but sends `xhigh`, and
  describes it as delegating tasks, which does not fit one critic.
- **Claude with `CLAUDE_CODE_EFFORT_LEVEL` set to another value.** That variable
  replaces `--effort` without a message. Unset it or select the same value.
- **Claude without the option or the effort level.** The installed CLI's help
  must list both, because an older CLI replaces a level it does not know.
- **Codex with an effort its bundled catalog does not list for that model.** A
  model the catalog does not know is forwarded as given.

Codex 0.180.0 warns that this form of the effort option is deprecated and still
accepts it. TORTURE keeps it because 0.179.0 does not have the replacement. The
warning is kept in the receipt and does not affect the review.

Some cases cannot be settled beforehand. An unknown model name fails at the
provider, as a `BLOCKED` receipt. Claude Code leaves effort out, without a
message, for a model that does not take one, and TORTURE cannot detect that:
check that your Claude model supports effort.

### What the receipt records

Receipt 1.6 holds `reviewerBoundary.configuration`:

- `requested`: each setting is `omitted`, or `requested` with your value.
- `reported`: each setting is `observed` with the values the runtime's own
  output named and their source, or `unknown` with the reason. It is never
  filled in from the request. When `CLAUDE_CODE_EFFORT_LEVEL` is set, the
  reason for Claude's unknown effort names its level. That is a setting the
  critic inherited, not a report that it was used.

| Reviewer | Model reported | Effort reported |
| --- | --- | --- |
| `claude` | yes, from the result's `modelUsage` | no |
| `codex` | no | no |

`torture verify` refuses a 1.6 receipt whose `requested` values differ from
the model and effort in its recorded invocation flags. That shows the receipt
agrees with itself. It is not attestation of the model a provider served.

`modelUsage` is Claude Code's own record of the models it used. It can list a
model you did not select, and does not say what that model did. It is not the
model name in the provider's response, so `observed` is not proof of which
model answered.

`torture review` returns the same record as `reviewerConfiguration` with a
literal `comparison` for each setting: `not-requested`, `unknown`, `identical`,
`not-identical` or `additional-values`. An alias is not resolved, so it reads
as `not-identical` beside the full name. A difference is shown and never
changes the route.

### Without a selection

The reviewer CLI's defaults, and any configuration it still reads, decide both
settings. Both adapters skip its user configuration files:

- **Claude:** `--restricted` ignores user, project and local settings files.
  Managed settings still apply.
- **Codex:** `--ignore-user-config` skips `$CODEX_HOME/config.toml`.
  Authentication still uses `CODEX_HOME`.

A model or effort you set in those files does not reach the critic. The
reviewer does inherit the environment of the process that runs TORTURE, unlike
declared checks, which run with a scrubbed one. A variable the CLI reads as
configuration can therefore still set either one. The receipt names
`CLAUDE_CODE_EFFORT_LEVEL`, in the reason for the unknown effort, and records
nothing else of that environment. What attestation a receipt should carry is open
question D2 in the
[integration protocol](integration-protocol.md#d2-reviewer-and-policy-identity).

## Cost

Readiness checks, in `doctor` and when `run` admits the reviewer, run the
reviewer CLI's probe commands (`--version` and its authentication status).
Beyond those, one live review cycle makes at most one critic invocation
through the selected reviewer runtime, under that CLI's own account, and
TORTURE never retries it. With the opt-in, Claude-only
[`--staged-judgment`](staged-judgment.md), that invocation is two processes in
one session. TORTURE makes no claim about how many provider or
model requests the CLI makes inside it. `doctor` and `run --prepare-only`
invoke no critic.
