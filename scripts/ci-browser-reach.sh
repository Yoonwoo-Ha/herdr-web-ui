#!/usr/bin/env bash
# Reads a pull request's changed paths, one a line, and prints browser=false when none of them can reach the
# Browser regression jobs, browser=true otherwise. Those jobs build the client and start the server, the relay
# shell, and their scripts read files all over the repository (a docs page's
# example, the notices the build bundles, a worker's folder they copy, every file of apps/web/public/), so only these are left out: unit tests beside the code they test, in the folders
# no browser job takes in whole (Fast checks and Integration tests run them), what is walked by the client's own ways alone
# (next/ways, next-ways.yml), the push worker, the site, the phone and native apps' own folders, the installers, the runner
# launcher, changelog fragments, and every workflow but
# ci.yml. Any other path keeps the jobs, and so does a path this script cannot read: a new folder runs them
# until it is added here, and scripts/ci-browser-reach.test.ts fails when a browser script names a path left out.
set -euo pipefail

apart='^(next/(ways|demo)|apps/push-relay|ovis-site|apps/mobile/(android|ios|store)|scripts/self-hosted-runner|changelog\.d)/.'
files='^(\.coderabbit\.yaml|install\.sh|install\.ps1)$'
tests='^((apps/host|apps/cli|server|packages/(protocol|crypto|mux|ghostty-wasm|hc)|apps/relay|next)/.+\.test\.ts|scripts/[^/]+\.test\.ts)$'
ci='^\.github/(workflows/ci\.yml$|actions/)'

seen=0
while IFS= read -r path || [ -n "$path" ]; do
  [ -n "$path" ] || continue
  seen=1
  if [[ $path == apps/host/fixtures/* ]]; then echo "browser=true"; exit 0; fi
  if [[ $path =~ $ci ]]; then echo "browser=true"; exit 0; fi
  if [[ $path == .github/* ]] || [[ $path =~ $apart ]] || [[ $path =~ $files ]] || [[ $path =~ $tests ]]; then continue; fi
  echo "browser=true"; exit 0
done
if [ "$seen" = 0 ]; then echo "browser=true"
else echo "browser=false"
fi
