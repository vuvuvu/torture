# TORTURE

TORTURE is an agent-facing review protocol and CLI for Git changes. When an agent says it finished a task, TORTURE gives you a record you can inspect: what you asked for, what the worker claimed, what evidence was checked, and what a fresh critic concluded.

## What you get

`torture review` prepares a disposable Git candidate and shows you or your agent its scope before running checks or a critic. It records the caller's mission and acceptance criteria separately from the worker's claims. The packet binds an exact Git pair, the diff, declared check results, selected supporting content, and disclosed omissions.

The critic receives the packet in a fresh context. It tries to refute the criteria and claims against that evidence and flags other material defects it finds. The kernel validates the structured judgment against the packet and records the route in a receipt. You can inspect the packet and verify the receipt without another model call.

## Quick start

This guide describes TORTURE **0.2.0**. Use [getting started](docs/getting-started.md) to build and install the tarball outside your project, copy its bundled skill into your agent, and put the CLI on the agent's `PATH`. You need Node.js 24 or 26, Git 2.42 or newer, and a signed-in Claude Code or Codex CLI for live review.

Check readiness in the agent's environment:

```sh
torture doctor --expect-version 0.2.0
```

Then ask in the conversation where the change was made, for example:

> Use the TORTURE skill with the Claude reviewer to check my current changes against the requirements we agreed on.

At your own terminal, use `torture review --current --reviewer claude --interactive`. `--current` defaults to comparing against `HEAD`; pass `--base <ref>` to include earlier commits. Inspect the changed paths, included untracked files, and omissions before accepting scope. Ignored untracked files are excluded; `--current` refuses tracked entries marked assume-unchanged or skip-worktree. You can select a committed candidate instead. See the [review guide](docs/high-level-review.md) for options and examples.

## Read the result

| Verified route | Meaning |
| --- | --- |
| `APPROVED` | The admitted judgment supports the stated mission and claims against the selected evidence. |
| `LOOP` | The critic reports concrete issues the worker may be able to address. |
| `BLOCKED` | The cycle could not reach an admissible normal decision. Read the recorded reason. |
| `ESCALATE` | A decision needs the caller or another authorized owner. |

An operational stop can have no route. Read `status`, `route`, check outcomes, and any findings alongside the retained packet and receipt. A verified receipt establishes artifact consistency, not authenticity or the truth of the critic's assessment. A route grants no authority to edit, retry, commit, or merge.

## Before sharing evidence

- Authorize the selection and the check commands. Checks run in separate candidate extractions with your normal machine access and can modify accessible files, including the source. Preparation itself does not write to the source.
- A live review gives the selected reviewer CLI the packet, which normally goes to its vendor's hosted model. It can include source, diffs, and check output. Inspect scope and avoid sending sensitive evidence you have not authorized.
- Reviewer read restrictions depend on the CLI. Codex's read-only sandbox does not confine reads to the packet; Claude adapter flags are not an OS sandbox. See [reviewer setup](docs/reviewer-setup.md) and the [trust model](docs/trust-model.md).

## Further reading

- [Claude cloud sessions](docs/claude-cloud.md) for running reviews in Claude Code on the web.
- [Routes](docs/routes.md) and [troubleshooting](docs/troubleshooting.md) for interpreting results and stops.
- [CLI contract](docs/calling-torture.md) and [integration protocol](docs/integration-protocol.md) for callers that own individual stages.
- [Governance](docs/governance.md), [architecture](docs/architecture.md), and [packaging and CI](docs/npm-packaging-and-ci.md) for maintainers.

Apache-2.0. See [LICENSE](LICENSE).
