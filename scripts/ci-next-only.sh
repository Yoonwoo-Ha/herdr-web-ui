#!/usr/bin/env bash
# Whether the commits after <base> up to <head> change files of the new Ovis (next/) and nothing else: exit 0 when they
# do. next/bridge/lib/ does not count as next/ here: the old Ovis's page is built from it too. Any other change, none at
# all, a base that is not behind the head, or a git that fails is a no.
# The merge queue then leaves the old Ovis's browser and integration tests out (ci.yml's Detect changes), and main's push
# run takes that queue run for its own (scripts/ci-queue-covered.ts): both ask here, so neither skips what the other would not.
#   bash scripts/ci-next-only.sh <base> <head>     in the repository's root folder
set -euo pipefail

git merge-base --is-ancestor "$1" "$2"
changed=$(git diff --no-renames --name-only "$1" "$2")
outside=$(git diff --no-renames --name-only "$1" "$2" -- . ':(exclude)next/')
both=$(git diff --no-renames --name-only "$1" "$2" -- next/bridge/lib/)
[ -n "$changed" ] && [ -z "$outside" ] && [ -z "$both" ]
