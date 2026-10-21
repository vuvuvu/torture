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
readiness check (torture doctor)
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

The worker makes or handles the change. The caller invokes the skill; in normal use, the same coding agent may be both worker and caller. The critic receives the admitted packet, not the worker's conversation or hidden reasoning, and runs under a non-editing reviewer contract. You choose what to check and retain authority over what happens after the review.

## Status

- **Tested:** the deterministic guarantees, covered by the protocol-conformance tests and the installed-package check, on the platforms CI exercises (Linux, Node 24 and 26).
- **Not claimed:** that the critic catches every defect, or that TORTURE outperforms ordinary review.
- **Pre-1.0:** interfaces may change.

## Install and use

You need Node.js 24 or 26, Git 2.42 or newer (for `--attr-source`), and an installed, authenticated Codex or Claude reviewer CLI for a live review. A live review always names its reviewer runtime; TORTURE does not pick one for you. A live review passes the packet (source, diffs, check output and project information) to that reviewer CLI, which normally sends it to its vendor's hosted model; see the [trust model](docs/trust-model.md#reviewer-boundary).

Install TORTURE in your coding agent's tooling environment, outside the project being reviewed. For example, from a dedicated tooling directory:

```sh
mkdir -p "$HOME/torture-tools"
cd "$HOME/torture-tools"
npm install --prefix "$HOME/torture-tools" --no-save torture
export PATH="$HOME/torture-tools/node_modules/.bin:$PATH"
```

`--prefix` keeps the install in `torture-tools`. Without it, npm installs into the nearest parent directory that has a `package.json` or a `node_modules` directory, such as your home directory, and `torture` may then run an older copy found elsewhere on your `PATH`, or none.

If `torture --version` prints 0.1.x, only `run` and `verify` are available; the other commands described here need 0.2.0 or later.

The package contains both the CLI and `node_modules/torture/skills/torture`. Copy that **whole skill directory** into a skill directory supported by your coding agent, under the name `torture`. For example, after setting `AGENT_SKILLS_DIR` to your agent's documented skills directory:

```sh
cp -R node_modules/torture/skills/torture "$AGENT_SKILLS_DIR/torture"
```

The skill directory location depends on the agent; follow that agent's registration instructions. Give the agent the `PATH` above when it runs. Installing the npm package alone does not register the skill. Keep the tooling directory so its executable and bundled skill remain available. This installation does not change the reviewed project's `package.json` or lockfile. Copy the skill again after every upgrade: the copy carries the version it shipped with, and its readiness check stops when that differs from the installed CLI.

Check readiness in the same environment your agent uses (same user, `PATH`, home directory and reviewer login):

```sh
torture doctor
```

It reports Node, Git, where artifacts will go, and which reviewer CLIs are installed and admitted. TORTURE itself creates or changes no files during doctor; the only commands it runs are `git --version` and each reviewer CLI's readiness probe commands (such as `--version` and its authentication status), which behave as that CLI does. It invokes no critic and chooses no reviewer. The skill runs it first; see [getting started](docs/getting-started.md) and [reviewer setup](docs/reviewer-setup.md).

Then ask your coding agent:

```text
Use the TORTURE skill to review my current changes.
```

```text
Use TORTURE to check whether this implementation satisfies <requirement>.
```

To choose the reviewer, name it: "Use the TORTURE skill with the Codex reviewer to review my current changes." If you name none, the skill may use the only installed reviewer CLI and tells you which; if both are installed, it asks you.

Readiness checks, in `doctor` and again when `run` admits the reviewer, run the reviewer CLI's probe commands. Beyond those, one live review cycle makes at most one critic invocation through the selected reviewer runtime, under that CLI's own account, and TORTURE never retries it; TORTURE makes no claim about how many provider or model requests the CLI makes inside it. Declared checks are commands in the review intent: they run on your machine in the temporary review repository, can execute the code under review, and run under `--prepare-only` too.

Your source repository may be dirty. Staged and unstaged work, deletions, renames, and untracked files can be represented in a temporary review repository without committing or cleaning your project. The skill may create an ephemeral commit **there** so the kernel can review an exact candidate. For current work, preparation includes every tracked change and all non-ignored untracked files, not only files already known to be relevant; the caller must inspect `includedUntracked` and the candidate scope to ensure unrelated files have not been swept into the review. Ignored untracked files are excluded by default and are not discovered or reported automatically; the calling agent must inspect them separately, and a material ignored file must be explicitly incorporated into the review candidate or disclosed as omitted evidence. An existing committed candidate can be reviewed separately even while your current worktree is dirty.

## What the result means

| Route | Meaning |
| --- | --- |
| `APPROVED` | No material issue was found for this mission against this evidence. |
| `LOOP` | The critic found concrete issues that may be repairable. |
| `BLOCKED` | The review could not reach an admissible decision. |
| `ESCALATE` | A decision belongs to the human or another authorized owner. |

The agent reports the route, material findings or blocker (or, for a refused judgment, the admission rules that refused it), check results, and receipt. A route is review information. It grants no authority to repair, buy another reviewer call, merge, or deploy. A changed candidate needs a fresh review.

Each review writes its packet and receipt to one new run directory under `~/.torture/runs` (or `$TORTURE_HOME/runs`). Run directories are kept; TORTURE never prunes them. After the handoff, or after a lifecycle that stopped earlier, the skill runs `torture cleanup-subject`, which removes the temporary review repository only when its ownership record validates. If cleanup refuses, the agent reports the disposable state left behind. Packets and receipts stay durable either way. If something goes wrong, see [troubleshooting](docs/troubleshooting.md).

## How it works underneath

The skill identifies the requested source state and creates a disposable review repository. For current uncommitted work it reproduces the tracked changes and all non-ignored untracked files, then makes a temporary candidate commit there. The source branch, index, HEAD, and working files are left alone. The skill chooses an appropriate original base commit; `HEAD~1` is not a universal base.

The kernel requires the repository named by `intent.repo` to be Git-clean and checked out at the exact candidate. That requirement applies to the **review repository**, not your active source worktree. It captures the base-to-candidate Git evidence, runs declared checks on a clean extraction, builds and binds the packet, invokes one fresh non-editing critic, validates the structured judgment, derives the route, and writes a receipt. Receipt verification checks recorded artifact consistency; it does not prove software correctness.

The `torture` CLI is the low-level integration mechanism for harness authors and programmatic callers: `torture doctor` reports readiness, `torture prepare-subject` prepares the review subject, `torture run` reviews it, `torture handoff` assembles the verified lifecycle handoff, and `torture cleanup-subject` disposes of the prepared subject only when its ownership record checks out. A live review always names the reviewer runtime:

```sh
torture run --intent /absolute/path/to/intent.json --reviewer claude
```

`--reviewer codex` works the same way; without `--reviewer`, `run` refuses with a usage error unless `--prepare-only` is given. See the [CLI integration contract](docs/calling-torture.md) for `intent.json`, invocation, and artifact details. The [integration protocol](docs/integration-protocol.md) states what every integration must preserve, from preparation to cleanup.

## Documentation

- [Getting started](docs/getting-started.md) takes you from install to a first review, and where each piece lives.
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
