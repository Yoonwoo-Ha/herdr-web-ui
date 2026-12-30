#!/usr/bin/env bash
# Sets the repository variable CI_RUNNERS_SEEN to the time, in epoch seconds, while a runner that takes any of ci.yml's
# Linux tests, the browser job too, is online: scripts/ci-runner-route.sh sends them to no runner it has no fresh time for. Listing runners needs an
# administrator's token, which a workflow has not, so a timer on the maintainer PC runs this (README "When jobs come here").
# With no such runner online, or a call that fails, nothing is written and the time grows old.
set -euo pipefail

repo="${REPO:-ovis-sh/ovis}"
# before the list is read, so it is never later than what the list says
now=$(date +%s)
online=$(gh api --paginate "repos/$repo/actions/runners?per_page=100" --jq '.runners[] | select(.status == "online" and ([.labels[].name] | contains(["ovis-linux", "self-hosted-ovis-dedicated"]))) | .name')
if [ -z "$online" ]; then echo "no runner labelled ovis-linux and self-hosted-ovis-dedicated is online: CI_RUNNERS_SEEN not written" >&2; exit 0; fi
gh variable set CI_RUNNERS_SEEN --repo "$repo" --body "$now"
