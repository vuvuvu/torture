# Claude cloud sessions

This page describes TORTURE 0.4.0-rc.1. It covers running it inside a Claude Code cloud session
(Claude Code on the web). The review itself is the ordinary one in the
[review guide](high-level-review.md); this page covers what differs in a
cloud container. The npm instructions require the candidate to be published
first. Test setup and readiness here, not experimental `--staged-judgment`:
that option is refused inside Claude Code sessions, including cloud sessions.

## Set up

`cloud/setup.sh` writes a `torture` launcher and copies the skill to
`~/.claude/skills/torture`.

- **It needs Node 22 (22.19 or newer), 24 or 26 already installed.** It takes
  the first `node` on `PATH` if that is supported. Otherwise it looks in
  `/opt/node24`, `/opt/node26` and `/opt/node22`, then in `~/.nvm`. It installs
  no Node and stops if it finds none. The launcher uses the one it found; the container's
  default stays as it is, so your project's checks keep their Node version.
- **It does not check Git.** Reviews need Git 2.42 or newer, which
  `torture doctor` checks.
- **It does not change `PATH`.** The launcher goes in `/usr/local/bin`, or in
  `~/.local/bin` when that is not writable.

Setup has been tested in a fresh cloud session, up to a ready `torture doctor`,
with a package built from source and Node 24. That session ran no review. The
[0.3.0 release checklist](maintainer/0.3.0-release-checklist.md#cloud-setup-check) has
the details. First-use setup in a desktop app has not been validated.

### Install

Ask Claude to do this in the session. Install the package without running its
lifecycle scripts:

```sh
npm install --prefix "$HOME/torture-tools" --no-save --ignore-scripts torture@0.4.0-rc.1
```

Inspect the installed code and the setup script, then run it:

```sh
bash "$HOME/torture-tools/node_modules/torture/cloud/setup.sh"
```

### Check

The last line that setup prints names the launcher:

```text
torture 0.4.0-rc.1 installed: <launcher path> (<node version>), skill in <skill directory>
```

If the launcher is in `~/.local/bin` and `torture` is not found, add that
directory to `PATH`. An `export` lasts only for the shell that runs it, so
repeat it where later commands need it, or use the printed path. The skill's
packet inspection helper needs `torture` on `PATH`.

```sh
export PATH="$HOME/.local/bin:$PATH"    # only if the launcher is there
command -v torture                      # expect the printed launcher path
torture doctor --reviewer claude --expect-version 0.4.0-rc.1
grep '^skillVersion:' "$HOME/.claude/skills/torture/SKILL.md"    # expect 0.4.0-rc.1
```

If `command -v` prints another path, an older copy comes first. Use the printed
launcher path instead.

### From a source checkout

To build TORTURE from its repository instead, run `bash cloud/setup.sh` in the
checkout. It fetches the locked development dependencies with install scripts
disabled, builds the package and installs it in `~/torture-tools`. Check it the
same way, with that checkout's version.

For a cloud environment that includes this repository, the environment's setup
script can do that. It starts in the directory that holds the checkouts:

```sh
if [ -f torture/cloud/setup.sh ]; then bash torture/cloud/setup.sh; fi
```

This has not yet been observed in a later session. If `torture` or its skill is
missing there, run the script in the session.

## Review

Ask in the conversation, for example:

> Use the TORTURE skill with the Claude reviewer to check my current changes
> against the requirements we agreed on.

The container's `claude` CLI is already signed in, so there is no login step
or API key to add. Reviews count against the account that runs the session.
Codex is not installed in the container.

## What differs from your own machine

### The critic

The critic is a `claude` process started inside your session, and it reads a
packet that may hold untrusted text. The adapter passes flags that limit it to
`Read`, `Glob` and `Grep` and turn skills off. With them, Claude Code 2.1.355 in
a cloud session offered the critic only those tools and its structured-output
tool. With `--restricted` alone, as in 0.2.0, the same version also offered
tools that message your other sessions, send notifications and schedule work.

The CLI enforces these flags, not TORTURE, and other versions may behave
differently. The critic process also inherits the session's environment
variables. If the critic must not reach something, run the review in an isolated
environment that does not contain it. See the
[trust model](trust-model.md#reviewer-boundary).

### Declared checks

Checks run the code under review with your session's file access and network,
under the environment's network policy. TORTURE passes them the proxy address
and CA bundle paths, which npm needs, and does not pass them its tokens.
That is not a sandbox: a check can still read files in the home directory,
including the container's Claude login, and the environment of the `torture`
process that started it, including tokens. Do not declare checks that run code
you do not trust. Each check starts from a clean extraction
without `node_modules`, so include the install step: `npm ci && npm test`.
JVM build tools take proxy settings from `JAVA_TOOL_OPTIONS`, which is not
passed on.

### Records

Run records are written to `~/.torture/runs`, inside the container, and are lost
when it is reclaimed. They include what the checks and the critic returned, also
when a run stopped without a packet or receipt; see
[what is captured](high-level-review.md#what-is-captured). The skill tells
Claude to make a checksummed archive of them before it reports, following
[collecting the records](high-level-review.md#collecting-the-records).

That archive is still in the container. It is kept only once you have it
elsewhere, for example attached to the conversation and downloaded. Claude asks
before it exports anything, because the records hold source, diffs and raw
output. Do not commit them.
