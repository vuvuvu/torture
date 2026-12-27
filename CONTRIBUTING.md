# Contributing to TORTURE

Bug reports, documentation fixes and focused code changes are welcome. For a
larger change, or one that affects receipts, schemas, the critic prompt or
routes, open an issue first. [Governance](docs/governance.md) lists what those
changes must preserve.

Report a suspected vulnerability through the [security policy](SECURITY.md), not
in an issue or pull request.

## Set up

You need Git 2.42 or newer and Node.js 22 (22.19 or newer), 24 or 26.

```sh
npm ci
npm run check
```

The checks need no signed-in reviewer and call no model.

## Make a change

1. Work on a branch and open a pull request into `main`. Do not push to `main`
   directly.
2. Keep the pull request to one purpose. Leave out unrelated fixes and
   formatting.
3. Add or update a test when behavior changes, and update the documents that
   describe it.
4. Run `npm run check` before you commit. If you touch how artifacts are saved,
   also run `npm run check:concurrency`.
5. Stage files by name. Do not commit `dist/`, packages, logs, review records,
   credentials or paths from your machine.

In the pull request, say what was wrong, what changed, which commands you ran
and what they returned. Name anything you did not test. Continuous integration
runs both check commands, and a maintainer decides whether to merge. A passing
check or a TORTURE route does not approve a merge.

## Report a bug

Give the versions of TORTURE, Node.js and Git, the command you ran, what you
expected and what happened. Include the smallest example you can share.

Do not post raw packets, receipts or run logs from a private project. They can
contain source code, local paths or credentials. Copy only the lines that
matter and redact them.
