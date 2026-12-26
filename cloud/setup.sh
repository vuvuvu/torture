#!/usr/bin/env bash
# Sets TORTURE up in a Claude Code cloud container: the CLI on PATH, run by
# a supported Node, and the skill in ~/.claude/skills. Safe to run again.
#
#   bash cloud/setup.sh                                      from a checkout
#   bash <prefix>/node_modules/torture/cloud/setup.sh        from an install
#
# From a checkout it builds and installs that checkout first. It downloads
# nothing itself; npm fetches the locked dev dependencies, with install
# scripts disabled. It reads no credentials and changes no PATH or default
# Node, so a project's own checks keep the Node version they expect.
# Reference: docs/claude-cloud.md
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
prefix="${TORTURE_TOOLING_DIR:-$HOME/torture-tools}"
skill_dir="$HOME/.claude/skills/torture"
marker="# torture launcher written by cloud/setup.sh"

fail() { echo "torture setup: $*" >&2; exit 1; }

# Keep in step with "engines" in package.json: 22.19 or newer in 22, 24, 26.
supported() {
  [ -x "$1/node" ] || return 1
  [[ "$("$1/node" --version 2>/dev/null)" =~ ^v([0-9]+)\.([0-9]+)\. ]] || return 1
  case "${BASH_REMATCH[1]}" in
    22) [ "${BASH_REMATCH[2]}" -ge 19 ] ;;
    24|26) return 0 ;;
    *) return 1 ;;
  esac
}

node_bin=""
path_node="$(command -v node || true)"
for dir in ${path_node:+"$(dirname "$path_node")"} /opt/node24/bin /opt/node26/bin /opt/node22/bin "$HOME"/.nvm/versions/node/v2[46].*/bin "$HOME"/.nvm/versions/node/v22.*/bin; do
  if supported "$dir"; then node_bin="$dir"; break; fi
done
[ -n "$node_bin" ] || fail "needs Node 22 (22.19 or newer), 24 or 26; found none on PATH, in /opt or in ~/.nvm"

if [ -f "$root/src/cli.ts" ]; then
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  (
    export PATH="$node_bin:$PATH"
    cd "$root"
    npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
    npm run --silent build:publish
    npm pack --ignore-scripts --silent --pack-destination "$work" >/dev/null
    mkdir -p "$prefix"
    # npm keeps an installed copy whose version matches, even if it is stale.
    rm -rf "$prefix/node_modules/torture"
    npm install --prefix "$prefix" --no-save --ignore-scripts --no-audit --no-fund --loglevel=error "$work"/torture-*.tgz
  )
  package="$prefix/node_modules/torture"
else
  package="$root"
fi
[ -f "$package/dist/cli.js" ] || fail "no built CLI at $package/dist/cli.js"

bin_dir="${TORTURE_BIN_DIR:-/usr/local/bin}"
if [ ! -w "$bin_dir" ]; then bin_dir="$HOME/.local/bin"; mkdir -p "$bin_dir"; fi
launcher="$bin_dir/torture"
if [ -e "$launcher" ] || [ -L "$launcher" ]; then
  grep -qF "$marker" "$launcher" || fail "$launcher exists and is not ours; not replacing it"
fi
printf '#!/usr/bin/env bash\n%s\nexec %q %q "$@"\n' "$marker" "$node_bin/node" "$package/dist/cli.js" > "$launcher"
chmod 755 "$launcher"

mkdir -p "$skill_dir"
cp -R "$package/skills/torture/." "$skill_dir/"

echo "torture $("$launcher" --version) installed: $launcher ($("$node_bin/node" --version)), skill in $skill_dir"
