# npm packaging and CI protocol

This page describes TORTURE 0.3.2.

Status: active release-engineering protocol.

This protocol governs how TORTURE is built, validated, packaged, and published
through npm and CI. It does not define or modify kernel behavior, product
guarantees, schemas, review semantics, or the commitments in
[Governance](governance.md).

The npm package must faithfully package a verified source revision. Packaging
must not add product behavior.

## Principles

### Source is authoritative

The Git repository is the development source. Generated build output is not
source and should not normally be committed. `dist/` remains generated and
gitignored unless a concrete requirement later justifies changing that.

### The tarball is the release artifact

Tests and publication act on the package produced by `npm pack`, not the
development working tree. A source build alone is not release evidence.

### Keep the build small

Use the standard TypeScript and npm toolchain:

```text
TypeScript source
    -> tsc
    -> dist/
    -> npm pack
    -> npm tarball
```

Do not add a bundler, release framework, monorepo tool, or build dependency
without a demonstrated requirement.

### Package contents are explicit

`package.json#files` is the package allow-list. It contains emitted
JavaScript, runtime schemas and prompts, the consumer-facing TORTURE skill, the
glossary, and the cloud setup script.
Repository presence alone is not a reason to ship a file.

Development tests, fixtures, source, local artifacts, receipts, maintainer
agent files, and internal or historical records stay out of the package. The
consumer skill is agent-facing product material and ships in full.

### Test what users receive

The packed/offline consumer scenario is a permanent release-quality check
unless stronger equivalent coverage deliberately replaces it. A package that
builds but fails that scenario is not releasable.

## Build protocol

The normal package build is:

```text
remove generated dist/
    -> compile with tsconfig.publish.json
    -> produce dist/
    -> package with npm
```

The current `prepack` script owns artifact preparation and delegates to
`build:publish`. Installation must not compile the package or depend on an
install-time hook.

Generated `dist/` and `*.tgz` files remain ignored.

## Package contents

The current package allow-list admits:

- `dist/`
- `prompts/`
- `schemas/`
- `skills/torture/`
- `cloud/`
- `docs/glossary.md`, the only file under `docs/` that ships
- `LICENSE`

npm also includes required package metadata and standard public files such as
`package.json` and `README.md`. The installed-consumer check asserts the
effective tarball contains the executable, runtime prompt, judgment schema,
the complete consumer skill, package metadata, README, and license. It also
rejects development-only paths and checks that `skillVersion` and the
skill's Step 0 `torture doctor --expect-version` literal match the package
version.

The consumer check also executes the documented skill-copy commands on a fresh
installation and on an older copy twice. It checks that bundled skill files
are refreshed at the top level, no nested `torture/torture` is created, and
other skills and files beside the installation survive. An offline installation
fixture with a parent `package.json` checks that `--prefix` keeps the CLI in
the intended tooling directory without changing the parent project.

Before release, run `npm pack --dry-run` and inspect the effective file list.
Confirm that:

- `dist/cli.js` exists and the `torture` bin resolves to it;
- the prompt and runtime schemas are present;
- private and development-only files are absent; and
- no unexpected generated files are included.

The exact list follows runtime requirements. Do not ship files merely because
they already exist in the repository.

## Verification protocol

A releasable revision must pass:

```sh
npm ci
npm run check
npm run check:concurrency
npm pack --dry-run
```

`npm run check` covers type checking, the deterministic fixture oracle, the
focused tests (including `tests/doctor.ts`), protocol conformance, and the
packed/offline installed-consumer scenario. The consumer scenario runs
`npm pack`, installs the resulting tarball into a fresh temporary package with
install scripts disabled, and exercises the installed CLI and runtime assets.
It then runs one lifecycle through the installed public commands on
critic-free paths only: `prepare-subject` of current work, `run
--prepare-only` on the prepared subject, a live `run` without `--reviewer`
refused as a usage error, `run` stopped before the critic when the selected
reviewer is not admitted, `verify` over every frozen receipt and a tampered
one, `handoff`, and `cleanup-subject`, including a refused forged ownership
token and the copied-out skill's preparation. It then runs the installed
`doctor` as the skill writes it, on a reviewer-free `PATH`: the version
matches and the result is not ready because no reviewer runtime is
admitted, and an older expected version does not match. A marker-writing `claude` and
`codex` first on `PATH` show that no reviewer runs. The package ships no
test reviewer, so a route-bearing installed run needs a real critic and is
not part of the check.
It also accepts `--tarball <path>` so the release workflow can exercise the
exact retained artifact that it will publish without packing it again.

`npm run check:concurrency` is the separately maintained
exclusive-create persistence stress check. Keeping it as a named gate makes its
release role visible without changing the ordinary project check contract.

## CI protocol

CI determines whether an exact Git revision can produce a valid npm package:

```text
checkout triggering revision
    -> npm ci
    -> npm run check
    -> npm run check:concurrency
```

The installed-consumer stage inside `npm run check` builds through `prepack`,
packs the package, installs the tarball offline, and runs the installed binary.
The current check workflow is configured for pushes to `main`, pull requests
targeting `main`, and manual dispatch, on Ubuntu 24.04 with Node 24 only.
This configuration does not establish a remote check result. The
[RC14 integration record](maintainer/0.2.0-rc.14-integration-validation.md)
documents what ran and the Actions setting at the time. Record actual
results and untested combinations for each candidate. The publish job is
configured for Ubuntu with Node 24.

Publishing must use the same source revision that passed the release gates. Do
not publish from an unverified working tree or silently rebuild from a
different source state after verification.

## Release-state requirements

Before producing a formal release artifact:

1. Commit the intended source changes.
2. Remove unrelated working-tree changes.
3. Record the release revision.
4. Verify that revision.
5. Inspect the effective package contents.
6. Pass the packed-consumer scenario.
7. Check package metadata and version.

A dirty working tree blocks a formal release unless the release process proves
that dirty files cannot affect the artifact. These state checks are release
operator responsibilities until a publishing workflow implements them
explicitly.

## Publishing protocol

Prefer CI-based npm publishing over publication from a developer workstation:

```text
verified Git revision
    -> release workflow
    -> pack and validate
    -> npm publish
    -> registry artifact tied to the revision
```

Where supported, use npm Trusted Publishing or workload identity instead of a
long-lived npm token. Preserve npm provenance for public releases when the
registry and workflow support it.

Provenance establishes artifact origin. It does not establish TORTURE's
semantic correctness or security.

This protocol does not itself authorize publishing, choose a release trigger,
or supply registry credentials. Those actions require a separately configured
release workflow and release authority.

### Automated publishing workflow

`.github/workflows/publish.yml` is the approved release path. A pushed tag is
the publication instruction, but the workflow accepts only stable SemVer tags
of the form `vX.Y.Z`. The tag must match both `package.json` and the root
package versions recorded in `package-lock.json`. Prerelease publication is not
part of this workflow. Successful releases explicitly update npm's `latest`
dist-tag.

The workflow runs the permanent verification gates from the tagged revision,
checks the dry-run package report, and then creates one retained tarball. It
passes that tarball to the installed-consumer check before publishing the same
file by path. `npm publish` must not rebuild a second release artifact.

Publishing uses npm Trusted Publishing from a GitHub-hosted runner. The npm
package configuration must register:

- GitHub owner `vuvuvu`;
- repository `torture`; and
- workflow filename `publish.yml`.

The workflow grants `contents: read` and `id-token: write`. It does not use an
`NPM_TOKEN`. npm's [automatic provenance](https://docs.npmjs.com/trusted-publishers/#automatic-provenance-generation)
requires a public source repository and a public package. Trusted Publishing
from a private repository does not generate provenance. No GitHub deployment
environment is required by the current protocol.

Publication runs are serialized per tag and are never cancelled in progress.
The workflow refuses a package version that npm already lists. A failed
release must be corrected in a new commit and version rather than by moving an
existing release tag or bypassing a gate.

## Versioning

Package versions describe npm releases. Changing a package version does not by
itself change kernel governance. Versions should reflect the actual release
contents and the project's chosen versioning policy.

Development builds before a release carry a prerelease version (for
0.2.0, `0.2.0-rc.N`). They are committed but never published: the publish
workflow accepts only stable tags. Receipts produced by such a build record
its prerelease version.

Do not infer new compatibility promises from the existence of an older npm
version. Receipt and schema compatibility remain governed separately.

## Boundary with kernel governance

Packaging work may improve compilation, package layout, CI, publication,
provenance, and release automation without reopening kernel governance.

Stop and treat the work as a separate product or governance change if it would
alter:

- schemas or receipt semantics;
- deterministic validation or reviewer behavior;
- evidence capture, binding, or routing;
- persistence semantics; or
- kernel boundaries.

TypeScript and zero-runtime-dependency packaging choices remain engineering
decisions, not behavioral kernel commitments.

## Release failure conditions

Stop a release when:

- project verification or compilation fails;
- the tarball lacks a required runtime file;
- the tarball contains an unexpected or private file;
- package metadata points to an incorrect entry point;
- the packed-consumer scenario fails;
- the release revision cannot be identified; or
- publication would use source different from the verified revision.

Do not bypass a failing release gate merely to publish. Fix the cause, or
change the relevant protocol or governance in a separate decision.

## Non-goals

This protocol does not require committed `dist/`, a bundler, Changesets, a
release framework, automatic semantic-version calculation, monorepo tooling,
generated release manifests, or complex deployment infrastructure.

Add such machinery only when a concrete requirement makes the current path
inadequate.

## Default release sequence

```text
clean committed source
    -> npm ci
    -> npm run check
    -> npm run check:concurrency
    -> npm pack --dry-run and inspect contents
    -> npm pack once
    -> verify the retained tarball as an installed consumer
    -> publish that exact tarball through CI
```

Build from known source, test the artifact users will receive, and publish that
exact artifact from a reproducible release path.
