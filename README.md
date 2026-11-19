# TORTURE

TORTURE is an agent-facing, evidence-bound review skill backed by a deterministic CLI and kernel.

## Why use it

A coding agent can make a change and confidently explain why its own work is correct. Its summary and confidence are claims, not independent evidence. A reviewer that shares the worker's conversation may inherit the same assumptions.

TORTURE gives your coding agent a separate review step. The agent prepares the requested work in a temporary Git repository. TORTURE captures evidence from that exact candidate, runs declared checks, and gives a bounded packet to a fresh critic that has not seen the worker's conversation. The critic tries to defeat the stated claims with the packet's evidence and may report material problems the worker did not claim. The kernel can refuse an approval that contradicts what the critic recorded; it cannot tell whether the critic missed something. The kernel validates the critic's structured judgment and records a route and receipt.

## What happens

```text
you
 ↓
coding agent / worker
 ↓
TORTURE skill
 ↓
torture review: readiness check
 ↓
isolated temporary candidate
 ↓
evidence packet
 ↓
fresh critic
 ↓
deterministic validation
 ↓
route + receipt
 ↓
verified handoff, then ownership-guarded cleanup of the temporary candidate
```

One `torture review` command runs every step from readiness to cleanup and owns every intermediate file. You or your agent supply only the review's meaning, choose the reviewer and accept the prepared scope.

The worker makes or handles the change. The caller invokes the skill; in normal use, the same coding agent may be both worker and caller. The critic receives the admitted packet, not the worker's conversation or hidden reasoning, and runs under a non-editing reviewer contract. You choose what to check and retain authority over what happens after the review.

## Status

- **Tested:** the deterministic guarantees, covered by the protocol-conformance tests and the installed-package check, on the platforms CI exercises (Linux, Node 24 and 26). The 0.2.0 CI configuration adds macOS jobs; their passing is not claimed here.
- **Not claimed:** that the critic catches every defect, or that TORTURE outperforms ordinary review.
- **Pre-1.0:** interfaces may change.
- **Version:** this README describes the repository development candidate **0.2.0-rc.14**, installed from a local tarball below. Stable **0.2.0** is a future release. Public npm `latest` is **0.1.3**, checked 4 November 2026; it has only `run` and `verify` and cannot run this candidate's skill. Verify the installed version before continuing.

## Install and use

You need Node.js 24 or 26, Git 2.42 or newer (for `--attr-source`), and an installed, authenticated Codex or Claude reviewer CLI for a live review. A live review always names its reviewer runtime; TORTURE does not pick one for you. A live review passes the packet (source, diffs, check output and project information) to that reviewer CLI, which normally sends it to its vendor's hosted model; see the [trust model](docs/trust-model.md#reviewer-boundary).

[Getting started](docs/getting-started.md) covers building and installing the candidate tarball before publication, skill paths and activation for Codex and Claude Code, the agent's `PATH`, readiness, a first review, and upgrades from 0.1.3. Install the CLI outside any project you review, then copy the bundled skill into your agent's personal skills directory:

```sh
TOOLING_DIR="$HOME/torture-tools"
AGENT_SKILLS_DIR="$HOME/.agents/skills"    # Codex; Claude Code: "$HOME/.claude/skills"
mkdir -p "$TOOLING_DIR"

# In a checkout of the RC14 source; npm pack builds dist.
npm ci
npm pack --pack-destination "$TOOLING_DIR"
npm install --prefix "$TOOLING_DIR" --no-save "$TOOLING_DIR/torture-0.2.0-rc.14.tgz"

mkdir -p "$AGENT_SKILLS_DIR/torture"
cp -R "$TOOLING_DIR/node_modules/torture/skills/torture/." "$AGENT_SKILLS_DIR/torture/"
export PATH="$TOOLING_DIR/node_modules/.bin:$PATH"
```

`--prefix` keeps the install in `TOOLING_DIR`. Without it, npm may install into a parent directory and `torture` may run an older copy found elsewhere on your `PATH`. This install does not change a reviewed project's `package.json` or lockfile. Installing the package does not register the skill; the copy does. Repeat the same copy after every upgrade: it overwrites the bundled skill files, replacing any edits you made to them, keeps other files in that directory, and never nests `torture/torture`. The `export` affects only the current shell and what it starts; the agent needs `torture` on its own `PATH`.

Check readiness in the same environment your agent uses (same user, `PATH`, home directory and reviewer login), ideally by asking the agent to run it:

```sh
torture --version                       # 0.2.0-rc.14
torture doctor --expect-version 0.2.0-rc.14
```

Doctor reports Node, Git, where artifacts will go, which reviewer CLIs are installed and admitted, and whether the CLI matches the expected version. TORTURE itself creates or changes no files during doctor; the only commands it runs are `git --version` and each reviewer CLI's readiness probe commands (such as `--version` and its authentication status), which behave as that CLI does. It invokes no critic and chooses no reviewer. `torture review` runs the same check first, and the skill passes its own version with `--expect-version`; see [reviewer setup](docs/reviewer-setup.md) and [troubleshooting](docs/troubleshooting.md).

Then ask your coding agent:

```text
Use the TORTURE skill to review my current changes.
```

Ask in the conversation where the change was made, or say what it was meant to do. The agent also needs the author's own account of the change, and asks for both if they are missing.

```text
Use TORTURE to check whether this implementation satisfies <requirement>.
```

To choose the reviewer, name it: "Use the TORTURE skill with the Codex reviewer to review my current changes." If you name none, the skill may use the only installed reviewer CLI and tells you which; if both are installed, it asks you.

Readiness checks, in `doctor` and again when the review admits the reviewer, run the reviewer CLI's probe commands. Beyond those, one live review cycle makes at most one critic invocation through the selected reviewer runtime, under that CLI's own account, and TORTURE never retries it; TORTURE makes no claim about how many provider or model requests the CLI makes inside it. Declared checks are commands in your review input: each runs on your machine with your normal access, in its own fresh candidate extraction, and can execute the code under review. The disposable candidate is not a sandbox.

Your source repository may be dirty. Staged and unstaged work, deletions, renames, and untracked files can be represented in a temporary review repository without committing or cleaning your project. TORTURE may create an ephemeral commit **there** so the kernel can review an exact candidate. For current work, preparation includes every tracked change and all non-ignored untracked files, not only files already known to be relevant. Before any check or critic runs, `torture review` shows the actual scope (changed paths, included untracked files and omissions) and waits for you to accept it, so you can see whether unrelated files were swept in. Ignored untracked files are excluded and are not discovered or reported; the caller must inspect them separately, and a material ignored file must be explicitly incorporated into the review candidate or disclosed as omitted evidence. An existing committed candidate can be reviewed separately even while your current worktree is dirty.

## Running a review yourself

A human at a terminal makes one interactive call. It asks for any missing review semantics (mission, acceptance criteria, worker claims, checks), shows the prepared scope and runs the review only if you type `yes`:

```sh
torture review --current --reviewer claude --interactive
```

An agent writes the semantic input to a file outside the reviewed repository and makes two calls with the same arguments. The first prepares and shows the scope, runs no check or critic, and exits 23. The second accepts exactly that scope with its token:

```sh
torture review --current --reviewer claude --input /path/outside/repo/review-input.json --expect-version 0.2.0-rc.14 --json
torture review --current --reviewer claude --input /path/outside/repo/review-input.json --expect-version 0.2.0-rc.14 --accept-scope <token> --json
```

Without `--interactive` the command never prompts. Use `--base <ref>` for a committed candidate, or `--current --base <ref>` for branch and working changes together. The [high-level review guide](docs/high-level-review.md) covers the input format, scope tokens, results, retained records and interruption.

## What the result means

| Route | Meaning |
| --- | --- |
| `APPROVED` | No material issue was found for this mission against this evidence. |
| `LOOP` | The critic found concrete issues that may be repairable. |
| `BLOCKED` | The review could not reach an admissible decision. |
| `ESCALATE` | A decision belongs to the human or another authorized owner. |

`torture review` exits 0, 20, 21 or 22 for these routes (`APPROVED`, `LOOP`, `BLOCKED`, `ESCALATE`), and only for a verified review. Exit 23 means TORTURE needs something from you (input, a reviewer, a selection or scope acceptance); exit 24 means the command could not complete. Read `status` and `route` in the result rather than guessing from the exit code.

The agent reports the route, material findings or blocker (or, for a refused judgment, the admission rules that refused it), check results, and receipt. A route is review information. It grants no authority to repair, run another review, merge, or deploy. A changed candidate needs a fresh review.

Each review writes its lifecycle records, packet and receipt to one new owner-only `review-*` directory under `~/.torture/runs` (or `$TORTURE_HOME/runs`, or `--out`). These directories are kept; TORTURE never prunes them. After the handoff, or after a review that stopped earlier, `torture review` removes the temporary review repository through the ownership-guarded cleanup. If cleanup refuses, the result says so and exits 24; the agent reports the disposable state left behind. If the process is killed, the retained `preparation.json` supports `torture cleanup-subject --preparation <file>`. Packets and receipts stay durable either way. If something goes wrong, see [troubleshooting](docs/troubleshooting.md).

## How it works underneath

`torture review` resolves the source state you selected and creates a disposable review repository. For current uncommitted work it reproduces the tracked changes and all non-ignored untracked files, then makes a temporary candidate commit there. The source branch, index, HEAD, and working files are left alone. The base is the one you name, or `HEAD` for `--current`; TORTURE never guesses one, and `HEAD~1` is not a universal base.

The kernel requires the repository named by `intent.repo` to be Git-clean and checked out at the exact candidate. That requirement applies to the **review repository**, not your active source worktree. It captures the base-to-candidate Git evidence, runs declared checks on a clean extraction, builds and binds the packet, invokes one fresh non-editing critic, validates the structured judgment, derives the route, and writes a receipt. Receipt verification checks recorded artifact consistency; it does not prove software correctness.

`torture review` composes the low-level commands, which stay available for harness authors who need to own individual stages: `torture doctor` reports readiness, `torture prepare-subject` prepares the review subject, `torture run` reviews it, `torture handoff` assembles the verified lifecycle handoff, and `torture cleanup-subject` disposes of the prepared subject only when its ownership record checks out. A low-level live review also names the reviewer runtime:

```sh
torture run --intent /absolute/path/to/intent.json --reviewer claude
```

`--reviewer codex` works the same way; without `--reviewer`, `run` refuses with a usage error unless `--prepare-only` is given. See the [CLI integration contract](docs/calling-torture.md) for `intent.json`, invocation, and artifact details. The [integration protocol](docs/integration-protocol.md) states what every integration must preserve, from preparation to cleanup.

## Documentation

- [Getting started](docs/getting-started.md) takes you from install to a first review and through upgrades, and says where each piece lives.
- [High-level review](docs/high-level-review.md) is the `torture review` reference: input, scope acceptance, results and recovery.
- [Reviewer setup](docs/reviewer-setup.md) covers the Codex and Claude reviewer CLIs.
- [Troubleshooting](docs/troubleshooting.md) has one entry per readiness problem and common failures.

- [Trust model](docs/trust-model.md) explains context separation and runtime limits.
- [Walkthrough](docs/walkthrough.md) follows one kernel cycle.
- [Architecture](docs/architecture.md) describes the skill, kernel, and adapters.
- [Routes](docs/routes.md) defines route derivation and exit codes.
- [Integration protocol](docs/integration-protocol.md) defines actors, lifecycle, retry authority, and invariants for every integration.
- [Governance](docs/governance.md) records product guarantees and boundaries.
- [npm packaging and CI](docs/npm-packaging-and-ci.md) is for maintainers.

## Development

```sh
npm ci
npm run check
```

Apache-2.0. See [LICENSE](LICENSE).
