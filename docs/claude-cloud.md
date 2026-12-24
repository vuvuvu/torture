# Claude cloud sessions

This page describes TORTURE 0.3.0-rc.4. It covers running it inside a Claude Code cloud session
(Claude Code on the web). The review itself is the ordinary one in the
[review guide](high-level-review.md); this page covers what differs in a
cloud container.

## Set up

`cloud/setup.sh` installs the CLI in `~/torture-tools`, a `torture` launcher
on `PATH`, and the skill in `~/.claude/skills/torture`. The launcher runs
TORTURE with Node 24 or 26 even when the container's default is older. It
leaves the default alone, so your project's checks keep their Node version.

**A session with this repository.** Put this in the cloud environment's
setup script. It starts in the directory that holds the checkouts:

```sh
if [ -f torture/cloud/setup.sh ]; then bash torture/cloud/setup.sh; fi
```

This route has not yet been observed in a later session. If `torture` or its
skill is missing there, run the script in the session, as below.

In a session that is already running, ask Claude to run
`bash cloud/setup.sh`.

**Any other repository.** This needs a published version that contains
`cloud/setup.sh`. None is on npm yet: 0.2.0 does not have it, 0.2.1 was not
published, and this candidate is not published either. Until a later version
is released, install a tarball built from a checkout. After stable 0.3.0 is
published, name the exact version:

```sh
npm install --prefix "$HOME/torture-tools" --no-save --ignore-scripts torture@0.3.0
bash "$HOME/torture-tools/node_modules/torture/cloud/setup.sh"
```

Do not use 0.2.0 for live cloud reviews; see [the critic](#the-critic).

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
packet that may hold untrusted text. In a cloud session `--restricted` alone
left it tools that can message your other sessions, send notifications and
schedule work. The adapter now allows only `Read`, `Glob` and `Grep`. Release
0.2.0 does not have this allowlist. The process still inherits the session's
environment variables, but has no tool that can read them; see the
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

Packets and receipts are written to `~/.torture/runs` and are lost when the
container is reclaimed. Ask Claude to attach the packet and receipt if you
want to keep them. Think before committing them: the packet holds source,
diffs and check output.
