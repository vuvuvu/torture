# PR #21: per-user attributes fidelity correction

## Scope and acceptance

Review and correction of PR #21, starting at
`473dc2914521275809a19b69ff7ebcd54eb07b03` on
`claude/project-thread-pzsr0x`. This is a bounded correction to the source/subject
Git configuration boundary, not a change to the preparation contract.

The invariant is conditional on the same source-side selected changes. Subject
construction must not transform selected untracked bytes because of the
preparer's per-user attributes. Source inspection must continue to use the
user's configuration. Cleanliness and byte fidelity are separate assertions.

Version remains `0.2.0-rc.6`. Schemas, receipts, critic policy, routes and reviewer
adapters are unchanged. No merge, tag, package publication or live critic run
is part of this work.

## Actual CLI reproduction before the correction

Environment:

- macOS 26.5.2, build 25F84; Darwin 25.5.0, arm64.
- Git 2.51.0.
- Node 26.0.0.
- PR head fetched from `origin` and confirmed equal to the local HEAD above.

A disposable source repository held a committed `base.md` containing `base\n`
and an untracked `crlf.txt` containing `a\r\nb\r\n`. Two isolated homes had empty
`.gitconfig` files. Only the hostile home had
`$XDG_CONFIG_HOME/git/attributes`, containing `*.txt text=auto`.
Neither home set `core.attributesFile`.

The reproduction harness used these commands, with paths and IDs substituted
by the harness. `root` was temporary scratch storage outside the source.
The CLI invocation used the actual `src/cli.ts`, not a Git-only approximation.

```sh
uname -srm
sw_vers
git --version
node --version

git init -q
git add base.md
git -c user.name=test -c user.email=test@localhost \
  -c commit.gpgsign=false commit -qm base
git rev-parse HEAD
```

For each home, the harness set `HOME` and `XDG_CONFIG_HOME`, removed inherited
`GIT_*` variables, and supplied `GIT_CONFIG_GLOBAL=/dev/null`,
`GIT_CONFIG_NOSYSTEM=1` and `GIT_OPTIONAL_LOCKS=0`. Preparation's own source
environment strips those `GIT_*` overrides; the isolated home and actual
source observations therefore matter.

```sh
git ls-files --others --exclude-standard -z
git diff --binary HEAD --
git check-attr text -- crlf.txt
node "$project/src/cli.ts" prepare-subject \
  --source "$source" --base "$base" --current --temp-parent "$root"
git cat-file blob "$candidate:crlf.txt"
git status --porcelain --untracked-files=all
```

The harness read source and subject files directly as buffers, recorded
`includedUntracked` and `candidateTree` from the CLI result, and invoked the
actual kernel snapshot reader in a child process under each same home:

```js
const reader = createGitSnapshotReader();
const workspace = reader.observeWorkspace(repo);
const evidence = reader.readEvidence({
  repo, base, candidate,
  checks: [{ command: "od -An -tx1 crlf.txt" }],
  supportingFiles: []
});
```

The declared check runs in the kernel's extracted candidate, not the source.
It invokes no critic. Recursive SHA-256 hashes of every source file, including
`.git` contents, matched before and after both preparations.

| Observation | Neutral home | Per-user `text=auto` |
|---|---|---|
| Source bytes, hex | `610d0a620d0a` | `610d0a620d0a` |
| Source-selected paths and CLI `includedUntracked` | `crlf.txt` | `crlf.txt` |
| Source tracked patch | Empty | Empty |
| Source `text` attribute | Unspecified | Auto |
| Candidate Git blob, hex | `610d0a620d0a` | `610a620a` |
| Candidate tree | `b7054cf6ca9352af71bef078c63c9bce0c80d3a3` | `345d126fa8426ee4c103951a5a11ec823888a022` |
| Prepared working file, hex | `610d0a620d0a` | `610d0a620d0a` |
| Git porcelain status | Empty | Empty |
| Kernel workspace observation | Observed, clean, at candidate | Observed, clean, at candidate |
| Kernel check's extracted file, hex | `610d0a620d0a` | `610a620a` |

Thus the defect affected complete TORTURE preparation, and clean status did not
detect it.

## Committed preparation and kernel evidence

A second disposable source cloned the base and committed the CRLF file under
neutral rules:

```sh
git clone --quiet --no-hardlinks "$source" "$committed"
git -c core.attributesFile=/dev/null -c core.autocrlf=false add crlf.txt
git -c user.name=test -c user.email=test@localhost \
  -c commit.gpgsign=false commit -qm candidate
node "$project/src/cli.ts" prepare-subject \
  --source "$committed" --base "$base" \
  --candidate "$candidate" --temp-parent "$root"
```

Both homes preserved that committed blob, tree and working file in this
`text=auto` fixture. The kernel observed both subjects clean and extracted the
CRLF bytes. The committed source's recursive content hashes stayed unchanged.
Committed preparation does not stage copied untracked files, so the reported
staging transformation does not rewrite its existing tree. Its checkout still
used the shared environment and had the same per-user attributes exposure.
This experiment does not establish immunity to other attributes.

The kernel's reader was independently exposed. Changing the hostile per-user
file to `*.txt -diff` and calling `readEvidence` on the neutral committed subject
produced:

```text
Binary files /dev/null and b/crlf.txt differ
```

After the correction, the same reader emitted the ordinary text patch with
`+a\r\n+b\r\n`. The commit/tree and source did not change.

## Cause and correction

`GIT_CONFIG_GLOBAL=/dev/null` prevents reading global configuration, not Git's
default per-user attributes file. An empty-tree attribute source replaces
in-tree `.gitattributes`, not that per-user file. Both preparation and kernel
Git commands therefore still applied the default per-user attributes.

The shared `sanitizedGitEnv()` now injects command-scope configuration:

```text
GIT_CONFIG_COUNT=1
GIT_CONFIG_KEY_0=core.attributesFile
GIT_CONFIG_VALUE_0=<node:os devNull>
```

This explicitly points the attributes file at the platform's null device for
subject construction and kernel operations. It also overrides a file-based
repository-local value of this particular key. Source commands do not use this
environment; their selection and tracked patch representation remain under
the user's configuration. The existing empty-tree and global/system rules
remain in place.

Repeating the actual CLI experiment after the correction gave CRLF blob,
worktree and extracted-check bytes under both homes, the identical tree
`b7054cf6ca9352af71bef078c63c9bce0c80d3a3`, clean kernel observations, and
unchanged source content hashes.

## Regression and validation

`node tests/prepare-review.ts` now exercises the actual public CLI with default
per-user attributes and no user `core.attributesFile` override. It asserts:

- Identical source selection and empty tracked patches in the comparison.
- Included untracked CRLF bytes preserved in both candidate blobs.
- Identical candidate trees and unchanged source branch, HEAD, index, status
  and working files.
- Clean kernel observations under the hostile home as well as the runner's.
- Preserved committed-candidate identity and textual kernel evidence despite
  a per-user `-diff` rule.
- A separate CLI preparation honors a source-side global excludes file,
  proving that source inspection was not switched to the controlled rules.

The new byte assertion failed before the fix with actual LF bytes and expected
CRLF bytes, then passed after it. Existing in-tree `.gitattributes`, CRLF,
global-filter, hook and preparation regressions passed.

Local validation:

| Command | Node 24.19.0 | Node 26.0.0 |
|---|---|---|
| `npm run check` | Passed | Passed |
| `npm run check:concurrency` | Passed, 20/20 | Passed, 20/20 |
| `npm pack --dry-run` | Passed | Passed |

The supported CI matrix is Node 24 and 26 on Ubuntu 24.04. The starting PR head
had successful `check (24)` and `check (26)` jobs in
[run 38514333301](https://github.com/vuvuvu/torture/actions/runs/38514333301),
including both `npm run check` and `npm run check:concurrency`.
That run predates this correction; it is not evidence for the new regression.
Corrected-head CI results must be checked on the updated PR.

## Remaining limits

This corrects the per-user attributes boundary for the tested controlled Git
operations. It does not disable user configuration for source interpretation,
guarantee identical source selection across configurations, or defend against
all repository-local behavior, external processes, Git extensions or future
explicit command-line overrides. The manual reproduction ran on macOS with
Git 2.51.0, not the separately reported Linux/Git 2.47.3 environment.
