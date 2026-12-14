#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$root"

if ! repo_root=$(git rev-parse --show-toplevel 2>/dev/null); then
  echo "Initialize a Git repository and configure an origin remote before deploying." >&2
  exit 1
fi
repo_root=$(CDPATH= cd -- "$repo_root" && pwd -P)
if [ "$repo_root" != "$root" ]; then
  echo "The ModStep folder must be the root of its Git repository." >&2
  exit 1
fi
if ! git remote get-url origin >/dev/null 2>&1; then
  echo "Configure the Git remote 'origin' before deploying." >&2
  exit 1
fi
if git worktree list --porcelain | grep -Fxq 'branch refs/heads/gh-pages'; then
  echo "The gh-pages branch is checked out in a worktree. Switch that worktree to another branch before deploying." >&2
  exit 1
fi

npm run build
if [ ! -f dist/index.html ]; then
  echo "The build did not produce dist/index.html; deployment was stopped." >&2
  exit 1
fi

git_dir=$(git rev-parse --absolute-git-dir)
index=$(mktemp "${TMPDIR:-/tmp}/modstep-pages-index.XXXXXX")
trap 'rm -f -- "$index"' EXIT
rm -f -- "$index"
export GIT_INDEX_FILE=$index

git read-tree --empty
git --git-dir="$git_dir" --work-tree="$root/dist" -C "$root/dist" add --force --all -- .
empty_blob=$(git hash-object -w --stdin </dev/null)
git update-index --add --cacheinfo "100644,$empty_blob,.nojekyll"
tree=$(git write-tree)
commit=$(printf '%s\n' "Deploy ModStep to GitHub Pages" | git commit-tree "$tree")

git branch --force gh-pages "$commit"
git push --force origin refs/heads/gh-pages:refs/heads/gh-pages
echo "Deployed the build to origin/gh-pages."
