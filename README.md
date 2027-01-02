# TORTURE

**Evidence-bound verification for AI-generated work.**

TORTURE is an adversarial claim verification protocol designed to establish whether an AI agent's claims about its work are sufficiently supported by evidence.

Generating work and establishing that it satisfies a requirement are different problems. TORTURE focuses on the latter.

It combines independent AI review with deterministic validation to produce an auditable decision about a Git-based change.

## What TORTURE provides

These are properties of its verification process. The linked implementation and regression tests are from a [passing Linux CI run](https://github.com/vuvuvu/torture/actions/runs/53098808682).

- **Evidence-bound review.** Challenges an agent's claims against selected project evidence from an identifiable Git revision or change. The [evidence packet](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/src/core/build-packet.ts#L45-L87) defines what the critic is authorised to judge.
- **Separate criticism.** Invokes a fresh reviewer configured not to edit the work, rather than asking the agent that performed it to grade itself ([Claude](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/src/adapters/reviewer/claude.ts#L227-L248), [Codex](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/src/adapters/reviewer/codex.ts#L207-L225)).
- **Deterministic validation.** Binds the evidence packet to a hash and checks whether the critic's response satisfies the [review contract](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/src/core/validate-judgment.ts#L21-L85). A saved receipt can be verified without asking another model ([tampering tests](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/tests/forged-approval.ts#L208-L251)).
- **Inspectable results.** The packet and [receipt](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/src/core/receipt.ts#L34-L66) together record the obligations, claims, evidence, critic's judgments and resulting verdict, so the basis of a decision can be examined.
- **Explicit uncertainty.** Requires the critic to distinguish claims supported by the evidence, claims contradicted by it and claims the evidence does not establish ([verdict definitions](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/prompts/critic.md#L82-L100), [obligation coverage tests](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/tests/required-verdicts.ts#L41-L64)).
- **Accountability for findings.** Records evidence references, findings and material gaps, making both positive and negative judgments open to challenge ([result reporting tests](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/tests/review.ts#L555-L585)).

## What our experiments have shown

Our development experiments and reviews of real-world projects provide evidence for the following observations.

- TORTURE can expose overclaims, implementation mistakes and missing proof that an ordinary AI review overlooks. In a real-project comparison, each approach found issues the other did not report.
- Structured evidence and judgments make the result inspectable without depending solely on an agent's narrative description of its review.
- TORTURE can evaluate claims involving multiple interacting parts of real software, not just simple test fixtures.
- Controlled experiments have shown that relevant changes to the supplied evidence can appropriately change a claim's judgment, including withholding judgment when critical proof is missing.
- Retained evidence and receipts have helped us investigate verification failures, retest specific cases and guide development of TORTURE itself.

For a public example, the [live acceptance report](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/docs/maintainer/0.3.0-rc.6-live-acceptance.md#results) for 0.3.0-rc.6 records two reviewers finding a missing retry path despite a passing declared check, both with verified receipts. The [failure-retention tests](https://github.com/vuvuvu/torture/blob/ae685db63bc7fe203873663b9b1ff2059a164032/tests/evidence-capture.ts#L188-L233) also exercise preservation of failed checks and evidence that exceeds the packet budget.

TORTURE complements other forms of review. We are preparing reproducible case studies of the broader field experiments so readers can examine those results for themselves.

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
commands below require publication first.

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

The codes are kept for compatibility. They describe the review and do not tell you or your agent to do anything. The output also gives the critic's reason and its verdict on each criterion and claim, with counts. If the review stopped before reaching a result, there is no code, and the output names the problem. The [glossary](docs/glossary.md#reading-a-result) covers results that look alike and every other term.

TORTURE invokes at most one critic per review cycle and preserves the record for inspection. Receipt verification establishes consistency of that record, not proof that the judgment is true.

A verified route does not authorize merging, publishing or deploying.

Review evidence normally goes to the reviewer's provider. Agreed checks run with your session's access. A Codex critic can read local files outside the review packet and may load your personal skills. If a reviewer must not see something, run the review in an environment that does not contain it. See the trust model in [Further reading](#further-reading).

## Further reading

- [Claude Cloud setup](docs/claude-cloud.md)
- [Getting started](docs/getting-started.md)
- [Glossary](docs/glossary.md)
- [Review guide](docs/high-level-review.md)
- [Reviewer setup](docs/reviewer-setup.md)
- [Trust model](docs/trust-model.md)
- [Integration protocol](docs/integration-protocol.md)
- [Architecture](docs/architecture.md)
- [Troubleshooting](docs/troubleshooting.md)

The npm package includes this README, the glossary and the bundled skill. The longer guides are in the source repository.

Apache-2.0. See [LICENSE](LICENSE).
