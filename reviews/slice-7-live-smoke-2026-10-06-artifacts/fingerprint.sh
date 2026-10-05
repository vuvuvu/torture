#!/bin/sh
# Complete source fingerprint. Reads only: optional locks off so git never rewrites the index.
cd "$1" || exit 1
export GIT_OPTIONAL_LOCKS=0
echo "## every file under the repository, .git included (path, mode, size, sha256)"
find . -type f -print0 | sort -z | xargs -0 -I{} sh -c 'printf "%s %s %s " "$(stat -c %a "{}")" "$(stat -c %s "{}")" "{}"; sha256sum "{}" | cut -d" " -f1'
echo "## directories and symlinks"
find . \( -type d -o -type l \) | sort
echo "## HEAD"; git rev-parse HEAD; git symbolic-ref HEAD
echo "## refs"; git for-each-ref
echo "## stash"; git stash list
echo "## status"; git status --porcelain=v2 --branch --untracked-files=all --ignored
echo "## worktrees"; git worktree list --porcelain
