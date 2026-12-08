#!/usr/bin/env bash
# Ship Split Control from your computer. Everything after the push happens on GitHub.
#
#   ./ship.sh                 Checks, then pushes main: GitHub builds the macOS and Windows
#                             test packages, and republishes the website if site/ or a look changed.
#   ./ship.sh release 1.2.0   Same, then sets the version, tags v1.2.0 and pushes the tag:
#                             GitHub publishes a release with the installers and every look,
#                             and the website's download buttons point to it.
#                             A suffix (1.2.0-beta.1) makes a pre-release the website doesn't offer.
#   ./ship.sh status          Shows the latest builds on GitHub (needs the gh tool).
#
# Set SKIP_CHECKS=1 to push without running the type check and tests first.
set -euo pipefail
cd "$(dirname "$0")"

# owner/repo from the origin remote, for links to GitHub
REPO="$(git remote get-url origin | sed -E 's#^(https://([^@/]+@)?github\.com/|git@github\.com:)##; s#\.git$##')"

sync_main() {
  if [[ -n "$(git status --porcelain)" ]]; then
    echo "✗ You have uncommitted changes. Commit them first (or stash them), then run this again."
    git status --short
    exit 1
  fi
  local branch
  branch="$(git branch --show-current)"
  if [[ "$branch" != "main" ]]; then
    echo "✗ You're on '$branch'. Builds and the website go out from main: merge it first"
    echo "  (open a pull request, or git switch main && git merge $branch), then run this again."
    exit 1
  fi
  echo "→ Syncing with GitHub…"
  git pull --no-rebase --no-edit
}

check() {
  if [[ "${SKIP_CHECKS:-}" == "1" ]]; then echo "⚠ Skipping the type check and tests."; return; fi
  if [[ ! -f node_modules/.package-lock.json || package-lock.json -nt node_modules/.package-lock.json ]]; then
    echo "→ Installing dependencies…"
    npm install
    touch node_modules/.package-lock.json
  fi
  echo "→ Type check…"
  npm run --silent type-check || { echo "✗ The type check failed. Fix it, or SKIP_CHECKS=1 ./ship.sh"; exit 1; }
  echo "→ Tests…"
  npx vitest run --silent || { echo "✗ Tests failed. Fix them, or SKIP_CHECKS=1 ./ship.sh"; exit 1; }
}

push_main() {
  echo "→ Pushing main…"
  git push origin main
}

case "${1:-deploy}" in
  deploy)
    sync_main
    check
    push_main
    echo "✓ Pushed. GitHub is building the test packages: https://github.com/$REPO/actions"
    echo "  The website updates too if site/ or a look changed."
    ;;
  release)
    VERSION="${2:-}"
    VERSION="${VERSION#v}"
    [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] \
      || { echo "✗ Give the new version, like: ./ship.sh release 1.2.0"; exit 1; }
    TAG="v$VERSION"
    sync_main
    git fetch --tags --quiet
    if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
      echo "✗ $TAG already exists. Pick a new version (now $(node -p 'require("./package.json").version'))."
      exit 1
    fi
    check
    CURRENT="$(node -p 'require("./package.json").version')"
    if [[ "$CURRENT" != "$VERSION" ]]; then
      echo "→ Setting the version: $CURRENT → $VERSION"
      npm version "$VERSION" --no-git-tag-version >/dev/null
      git add package.json package-lock.json
      git commit -q -m "Release $TAG"
    fi
    git tag -a "$TAG" -m "Split Control $VERSION"
    push_main
    echo "→ Pushing $TAG…"
    git push origin "$TAG"
    echo "✓ $TAG is on its way. GitHub builds the installers and publishes the release:"
    echo "  https://github.com/$REPO/actions"
    echo "  https://github.com/$REPO/releases/tag/$TAG (when the build finishes)"
    ;;
  status)
    command -v gh >/dev/null || { echo "✗ This needs the GitHub CLI (macOS: brew install gh)."; exit 1; }
    gh run list --repo "$REPO" --limit 8
    ;;
  *)
    echo "Usage: ./ship.sh [release <version>|status]"; exit 1 ;;
esac
