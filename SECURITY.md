# Security policy

## Supported versions

Security fixes go into the newest 0.3.x release. Earlier versions do not get
fixes. This is a small project: there is no guaranteed response time and no bug
bounty.

## Report a vulnerability

Do not describe a suspected vulnerability in a public issue, pull request or
comment.

1. Open [Security → Advisories](https://github.com/vuvuvu/torture/security/advisories)
   in this repository and select **Report a vulnerability**. Only the
   maintainers and people they add can see the report.
2. If that button is missing, open an issue that asks how to report a
   vulnerability privately. Put no details in it.

Include:

- the output of `torture --version`, `node --version` and `git --version`, your
  operating system, and the reviewer CLI and its version
- what you expected, what happened, and what an attacker could do with it
- the smallest example that shows the problem, made with invented code

Remove credentials, access links, private paths and proprietary code first. Do
not attach raw packets, receipts or run logs from a private project: they can
contain its source. Say that you have them, and wait for a maintainer to ask.

## Known limits

Some access is by design. Agreed checks run on your machine with your
session's access, and a Codex critic can read local files outside the review
packet. The [trust model](docs/trust-model.md) lists these limits. Going past
what it describes is worth reporting.
