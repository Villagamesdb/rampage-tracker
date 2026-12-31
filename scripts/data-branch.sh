#!/usr/bin/env bash
# Keeps data/rampages.db in a one-commit "data" branch between workflow runs.
# Usage: data-branch.sh restore|save   (REMOTE overrides the repository URL)
set -euo pipefail
cd "$(dirname "$0")/.."
remote="${REMOTE:-$(git remote get-url origin)}"

case "$1" in
  restore)
    # ls-remote exits with 2 only when the branch doesn't exist. Any other failure must stop
    # the run, or an empty database would replace the saved one.
    code=0; git ls-remote --exit-code "$remote" refs/heads/data >/dev/null || code=$?
    if [ "$code" = 2 ]; then echo "No saved data yet, starting fresh"; exit 0; fi
    [ "$code" = 0 ] || exit "$code"
    git fetch --quiet --depth 1 "$remote" refs/heads/data
    git show FETCH_HEAD:rampages.db > data/rampages.db
    echo "Restored $(wc -c < data/rampages.db) bytes" ;;
  save)
    tmp="$(mktemp -d)"
    cp data/rampages.db "$tmp/"
    cd "$tmp"
    git init --quiet -b data
    git add rampages.db
    git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
      -c commit.gpgsign=false commit --quiet -m "Scan results"
    git push --quiet --force "$remote" data
    echo "Saved" ;;
esac
