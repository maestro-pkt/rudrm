#!/bin/sh
# Commits the badges a CI run made to the `badges` branch, which the README shows.
# Usage: deploy/ci/publish-badges.sh <directory holding the downloaded reports>
# The branch holds only the SVG files. A badge missing from this run keeps its last value; a new
# branch starts from docs/badges/. Called by: .forgejo/workflows/ci.yml, job "badges".
set -eu

reports=$(cd "$1" && pwd)
repo=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'git -C "$repo" worktree remove --force "$work/tree" 2>/dev/null || true; rm -rf "$work"' EXIT

git -C "$repo" config user.name "rudrm-ci"
git -C "$repo" config user.email "ci@rudrm.invalid"

if git -C "$repo" fetch --depth=1 origin badges 2>/dev/null; then
  git -C "$repo" worktree add --detach "$work/tree" FETCH_HEAD
else
  git -C "$repo" worktree add --detach "$work/tree" HEAD
  git -C "$work/tree" checkout --orphan badges
  git -C "$work/tree" rm -rfq .
  cp "$repo"/docs/badges/*.svg "$work/tree/" 2>/dev/null || true
fi

for name in server-unit server-integration server-combined agent office-core office-addins browser-app; do
  made=$(find "$reports" -type f -name "$name.svg" | head -n 1)
  [ -z "$made" ] || cp "$made" "$work/tree/$name.svg"
done

git -C "$work/tree" add -- *.svg 2>/dev/null || { echo "no badges to publish"; exit 0; }
if git -C "$work/tree" diff --cached --quiet; then
  echo "badges unchanged"
  exit 0
fi
git -C "$work/tree" commit -qm "coverage badges for ${GITHUB_SHA:-a manual run}"
git -C "$work/tree" push origin HEAD:refs/heads/badges
