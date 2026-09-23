# AGENTS.md

Guidance for AI coding agents working in this repository. Product behavior and
user-facing documentation live in the `README.md` and `docs/`.

## Verify before committing

Run `npm run check` and require a full pass — strict type checking, all
deterministic checks, and the offline packed-package consumer scenario —
before staging any commit. Run `npm run check:concurrency` as well when
touching artifact persistence.

## Commit discipline

- Stage files explicitly by name. Never use `git add -A`, `git add .`, or any
  wrapper that sweeps the working tree.
- Commits carry product changes only: source, schemas, prompts, fixtures,
  public documentation, and packaging. Session notes, plans, review
  transcripts, and other working material stay out of the repository.
- Do not rewrite published history on `main` and do not force-push.
- Release commits and tags follow `docs/npm-packaging-and-ci.md` exactly.
  Release tags must be stable SemVer (`vX.Y.Z`).

## Product rules that agents trip over

- Any change to `skills/torture/SKILL.md` must keep the `skillVersion` in its
  frontmatter in lockstep with the package version that ships it.
- Development files must not leak into the npm tarball. `package.json` `files`
  and `scripts/installed-package-check.ts` define the packed surface.
- The deterministic core must not import filesystem, process, network, or
  adapter modules; `check.ts` enforces this recursively.

## Reviewer boundaries

Do not run TORTURE reviewer cycles — or any external reviewer or model calls —
on your own changes without explicit owner authorization. The owner decides
when a review runs and what its result authorizes.

## Public-repository hygiene

This repository is public. Never commit secrets, local paths, private
predecessor material, or machine-specific notes. Documentation is
user-facing: describe behavior, contracts, and boundaries, not development
history.
