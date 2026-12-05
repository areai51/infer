#!/usr/bin/env bash
# Publish @areai51/infer to npm.
set -euo pipefail

cd "$(dirname "$0")/.."

name=$(node -p "require('./package.json').name")
version=$(node -p "require('./package.json').version")

if ! npm whoami >/dev/null 2>&1; then
  echo "Not signed in to npm. Run 'npm login' first." >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree has uncommitted changes. Commit or stash them first." >&2
  exit 1
fi

echo "Publishing ${name}@${version}"
npm pack --dry-run

npm publish
