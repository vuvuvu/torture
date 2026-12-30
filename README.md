# TORTURE

**Evidence-bound verification for AI-generated work.**

TORTURE is an adversarial claim verification protocol designed to establish whether an AI agent's claims about its work are sufficiently supported by evidence.

Generating work and establishing that it satisfies a requirement are different problems. TORTURE focuses on the latter.

It combines independent AI review with deterministic validation to produce an auditable decision about a Git-based change.

## How it works

| Mechanism | Responsibility |
| --- | --- |
| Evidence capture | Record the original requirements, the worker's claims and supporting evidence from an identifiable Git change. |
| Adversarial review | Use an independent AI critic to look for contradictions, unsupported claims and material gaps. |
| Deterministic validation | Enforce the review contract and preserve the decision in a verifiable receipt. |

```text
Requirements + claims + evidence
                 ↓
         Independent critic
                 ↓
      Deterministic validation
                 ↓
           Review receipt
```

Your agent prepares the review and presents the scope before running checks or calling the critic. You decide what work is being reviewed; TORTURE records the evidence and outcome.

## Getting started

This README describes TORTURE **0.4.0-rc.1**, a test candidate. The pinned npm
commands below require publication first. Cloud sessions can test installation
and ordinary readiness. Experimental `--staged-judgment` is unsupported inside
Claude Code sessions, including cloud sessions. The default remains one call.

**Have Claude Code? The easiest start is to [open Claude Code on the web](https://claude.ai/code):**

1. Start a session on your own repository and branch. If this is your first one, [Anthropic's guide](https://code.claude.com/docs/en/web-quickstart) covers eligible plans and GitHub access.
2. Paste the [install prompt](#install-with-an-agent).
3. When setup is ready, ask for a review: "Use TORTURE to review my changes against the requirements we agreed on."

### Requirements

- Node.js 22.19+ ([supported versions](package.json)) and npm, with access to the npm registry
- Git 2.42 or newer, and a Git repository containing the change to review
- [Claude Code](https://code.claude.com/docs/en/setup) or the [Codex CLI](https://developers.openai.com/codex/cli), signed in and allowed to run shell commands

Your existing sign-in is enough; TORTURE needs no API key of its own. Each review counts toward your usage or costs with that provider. Cloud sessions usually include Node.js and Git, and `torture doctor` checks the versions and your sign-in.

### Install with an agent

You can give a coding agent the instructions below:

> Install TORTURE 0.4.0-rc.1 (npm package `torture`) for my environment. Before executing any downloaded code, confirm the package name, version and source; inspect its manifest, installation scripts and the code they invoke. Look for unexpected network requests, credential access, destructive operations, privilege escalation or writes outside the intended installation paths. Use installation with lifecycle scripts disabled. Inspect the installed setup script and entry points before running them. If anything looks suspicious or cannot be assessed, stop and explain the concern. Otherwise, complete the appropriate setup in the package's README, verify the CLI and skill versions, and run the readiness check. Do not invoke a critic as part of setup.

This is a useful security habit whenever an agent installs unfamiliar software.

### Claude Code on the web (recommended)

The cloud setup script writes a `torture` launcher that uses the Node.js already installed, and copies the Claude skill. It does not install Node.js or change your PATH.

In your Claude Cloud session, install the package without running its lifecycle scripts:

```sh
npm install --prefix "$HOME/torture-tools" --no-save --ignore-scripts torture@0.4.0-rc.1
```

Inspect the installed code and setup script before running:

```sh
bash "$HOME/torture-tools/node_modules/torture/cloud/setup.sh"
```

Setup prints the launcher's path. If that is in `~/.local/bin` and `torture` is not found, add the directory to PATH or use the printed path. Then confirm that the CLI and the copied skill are both 0.4.0-rc.1:

```sh
export PATH="$HOME/.local/bin:$PATH"  # only if the launcher is there
torture doctor --reviewer claude --expect-version 0.4.0-rc.1
grep '^skillVersion:' "$HOME/.claude/skills/torture/SKILL.md"
```

Once ready, ask Claude:

> Use TORTURE to review my changes against the requirements we agreed on.

See the Claude Cloud guide in [Further reading](#further-reading) for environment setup and keeping review records.

### Local development

Check the [requirements](#requirements), then install outside the project you are reviewing:

```sh
TOOLING_DIR="$HOME/torture-tools"
AGENT_SKILLS_DIR="$HOME/.claude/skills"  # Codex: "$HOME/.agents/skills"
npm install --prefix "$TOOLING_DIR" --no-save --ignore-scripts torture@0.4.0-rc.1
```

After the same security preflight, copy the [bundled skill](skills/torture/SKILL.md) and expose the CLI on your agent's PATH:

```sh
mkdir -p "$AGENT_SKILLS_DIR/torture"
cp -R "$TOOLING_DIR/node_modules/torture/skills/torture/." "$AGENT_SKILLS_DIR/torture/"
export PATH="$TOOLING_DIR/node_modules/.bin:$PATH"
torture doctor --expect-version 0.4.0-rc.1
```

Start a new agent session with that PATH. Repeat the skill copy after upgrades, keeping its version aligned with the CLI.

Earlier builds were tested for local CLI reviews and Claude Cloud setup, not this RC in the cloud. First-use onboarding in desktop applications has not yet been validated. See the getting started guide in [Further reading](#further-reading) for the complete local setup.

## Read the result

| Result | Code | What it tells you |
| --- | --- | --- |
| No material issue found in this review | `APPROVED` | The critic judged the requirements and claims supported by the selected evidence. It is not proof that the work is correct. |
| Repairable findings | `LOOP` | Each issue has a concrete repair. The repair can be missing evidence, not a defect. |
| No admissible review decision | `BLOCKED` | Something needed was missing, or the review failed. The route reason says which. The code alone does not mean the work is wrong. |
| Human decision required | `ESCALATE` | Someone with authority has to decide something first. |

The codes are kept for compatibility. They describe the review and do not tell you or your agent to do anything. If the review stopped before reaching a result, there is no code, and the output names the problem. The [glossary](docs/glossary.md#reading-a-result) covers results that look alike and every other term.

TORTURE invokes at most one critic per review cycle and preserves the record for inspection. Receipt verification establishes consistency of that record, not proof that the judgment is true.

A verified route does not authorize merging, publishing or deploying.

Review evidence normally goes to the reviewer's provider. Agreed checks run with your session's access. A Codex critic can read local files outside the review packet and may load your personal skills. If a reviewer must not see something, run the review in an environment that does not contain it. See the trust model in [Further reading](#further-reading).

## Further reading

- [Claude Cloud setup](docs/claude-cloud.md)
- [Getting started](docs/getting-started.md)
- [Glossary](docs/glossary.md)
- [Review guide](docs/high-level-review.md)
- [Reviewer setup](docs/reviewer-setup.md)
- [Assessment then judgment](docs/staged-judgment.md), an experimental Claude mode unavailable inside Claude Code sessions
- [Trust model](docs/trust-model.md)
- [Integration protocol](docs/integration-protocol.md)
- [Architecture](docs/architecture.md)
- [Troubleshooting](docs/troubleshooting.md)

The npm package includes this README, the glossary and the bundled skill. The longer guides are in the source repository.

Apache-2.0. See [LICENSE](LICENSE).
