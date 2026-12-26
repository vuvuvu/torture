# TORTURE

TORTURE is an agent-facing review protocol and CLI for Git changes. When an agent says it finished a task, TORTURE gives you a record you can inspect: what you asked for, what the worker claimed, what evidence was checked, and what a fresh critic concluded.

## What you get

`torture review` prepares a disposable Git candidate and shows you or your agent its scope before running checks or a critic. It records the caller's mission and acceptance criteria separately from the worker's claims. The packet binds an exact Git pair, the diff, declared check results, selected supporting content, and disclosed omissions.

The critic receives the packet in a fresh context. It tries to refute the criteria and claims against that evidence and flags other material defects it finds. The kernel validates the structured judgment against the packet and records the route in a receipt. You can inspect the packet and verify the receipt without another model call.

## Quick start

This README describes TORTURE **0.3.0** and ships in the package with everything setup needs. You need Node.js 24 or 26, Git 2.42 or newer, and a signed-in Claude Code or Codex CLI for live review.

1. Install the CLI and copy the bundled skill. Keep `TOOLING_DIR` outside every project you review.

   ```sh
   TOOLING_DIR="$HOME/torture-tools"
   AGENT_SKILLS_DIR="$HOME/.claude/skills"   # Claude Code; Codex uses "$HOME/.agents/skills"
   npm view torture@0.3.0 version            # prints 0.3.0 if npm has this version
   npm install --prefix "$TOOLING_DIR" --no-save torture@0.3.0
   mkdir -p "$AGENT_SKILLS_DIR/torture"
   cp -R "$TOOLING_DIR/node_modules/torture/skills/torture/." "$AGENT_SKILLS_DIR/torture/"
   ```

   If npm does not have 0.3.0, install a tarball: put the path to `torture-0.3.0.tgz` in place of `torture@0.3.0`. Use one you were given, after comparing its SHA-256 with the handoff, or build it with `npm pack` from a clean checkout of the release commit.

   Repeat the copy after every upgrade. It overwrites the bundled files and deletes nothing.

2. Put `$TOOLING_DIR/node_modules/.bin` first on the `PATH` the **agent** uses. Add `export PATH="$HOME/torture-tools/node_modules/.bin:$PATH"` to the shell startup file or other configuration the agent's shell reads. Then start a new agent session.

3. Ask the agent to run the readiness check through its own shell tool:

   ```sh
   torture doctor --expect-version 0.3.0
   ```

   Exit 0 means ready. Otherwise each entry in `problems` names a cause; the skill's [doctor problems](skills/torture/references/environment-and-diagnostics.md#doctor-problems) table gives the remedies.

4. Ask for a review in the conversation where the change was made, for example:

   > Use the TORTURE skill with the Claude reviewer to check my current changes against the requirements we agreed on.

   The agent owns the procedure in the [skill](skills/torture/SKILL.md): it gathers your requirements and the worker's claims, chooses evidence, shows you the scope, and reports the result.

At your own terminal, use `torture review --current --reviewer claude --interactive` from inside the repository. `--current` compares against `HEAD`; add `--base <ref>` to include earlier commits, or use `--base <ref>` alone for the committed `HEAD`. Inspect the changed paths, included untracked files, and omissions before accepting scope. Ignored untracked files are excluded; `--current` refuses tracked entries marked assume-unchanged or skip-worktree.

### Optional: inspect the packet before the critic

To have the agent check the evidence before the critic call, add "inspect the evidence before calling the critic" to the request above. The agent then decides whether the packet is fit to send. If you want to make that decision yourself, say so: the agent will wait for you, or stop before the critic call. This needs a CLI whose `torture review --help` lists `--inspect-packet`. Otherwise the agent says so and does not fall back silently. The agent runs both review calls through the skill's `scripts/inspect-review.mjs` helper, which works from ordinary one-shot shell commands (`start`, `status`, `accept`, `decline`) and adds `--inspect-packet` itself. After the checks and before the critic, the review pauses. The agent reads the packet's check output, supporting files and sensitive content. It then either confirms with the hash of the packet it read, or declines. Each session takes one decision; the helper refuses a hash that differs from the shown packet without using that decision, and the review checks the answer again. If a helper call is cut off, the agent recovers the session by its id with `status`. Repeating the same `start` is refused while that review runs or after it was accepted, so a cut-off call never runs the checks or the critic twice. A decline invokes no critic and starts nothing new. Any retry is a fresh scope and acceptance under the original request. Without the flag, the default flow above is unchanged.

## Read the result

| Verified route | Meaning |
| --- | --- |
| `APPROVED` | The admitted judgment supports the stated mission and claims against the selected evidence. |
| `LOOP` | Every remaining issue has a concrete repair, such as a change or specific missing evidence. |
| `BLOCKED` | The critic lacked something indispensable, or the cycle could not reach an admissible decision. Read the recorded reason. |
| `ESCALATE` | A decision needs the caller or another authorized owner. |

An operational stop can have no route. Read `status`, `route`, check outcomes, and any findings alongside the retained packet and receipt. A verified receipt establishes artifact consistency, not authenticity or the truth of the critic's assessment. A route grants no authority to edit, retry, commit, or merge.

## Before sharing evidence

- Authorize the selection and the check commands. Checks run in separate candidate extractions with your normal machine access and can modify accessible files, including the source. Preparation itself does not write to the source.
- A live review gives the selected reviewer CLI the packet, which normally goes to its vendor's hosted model. It can include source, diffs, and check output. Inspect scope and avoid sending sensitive evidence you have not authorized.
- Reviewer read restrictions depend on the CLI. Codex's read-only sandbox does not confine reads to the packet, and Codex may load your personal skills; Claude adapter flags are not an OS sandbox.

## Further reading

The npm package ships this README, the skill and its references. The guides below are in the source repository, not in the package; read them at the commit that matches your installed version.

- [Getting started](docs/getting-started.md) and the [review guide](docs/high-level-review.md) for the long-form setup, upgrades, options and recovery.
- [Reviewer setup](docs/reviewer-setup.md) and the [trust model](docs/trust-model.md) for what leaves your machine and what a review establishes.
- [Claude cloud sessions](docs/claude-cloud.md) for running reviews in Claude Code on the web.
- [Routes](docs/routes.md) and [troubleshooting](docs/troubleshooting.md) for interpreting results and stops.
- [CLI contract](docs/calling-torture.md) and [integration protocol](docs/integration-protocol.md) for callers that own individual stages.
- [Governance](docs/governance.md), [architecture](docs/architecture.md), and [packaging and CI](docs/npm-packaging-and-ci.md) for maintainers.

Apache-2.0. See [LICENSE](LICENSE).
