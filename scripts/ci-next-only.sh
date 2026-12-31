#!/usr/bin/env bash
# Whether the commits after <base> up to <head> change files of next/ and nothing else: exit 0 when they do.
# apps/web/bridge/lib/ does not count as next/ here: it speaks to the account and the relay, whose tests are among what is left
# out. Nor does packages/api/lib/, which the older server loads as well. Any other change, none at all, a base that is not behind the head, or a git that fails is a no.
# The merge queue then leaves the browser scripts and the integration tests to the daily run (ci.yml's Detect changes), and
# main's push run takes that queue run for its own (scripts/ci-queue-covered.ts): both ask here, so neither skips what the
# other would not.
#   bash scripts/ci-next-only.sh <base> <head>     in the repository's root folder
set -euo pipefail

git merge-base --is-ancestor "$1" "$2"
changed=$(git diff --no-renames --name-only "$1" "$2")
outside=$(git diff --no-renames --name-only "$1" "$2" -- . ':(exclude)apps/web/client/' ':(exclude)apps/web/bridge/' ':(exclude)apps/web/demo/' ':(exclude)apps/web/ways/' ':(exclude)packages/api/' ':(exclude)packages/agents/' ':(exclude)packages/wire/')
both=$(git diff --no-renames --name-only "$1" "$2" -- apps/web/bridge/lib/ packages/api/lib/)
[ -n "$changed" ] && [ -z "$outside" ] && [ -z "$both" ]
