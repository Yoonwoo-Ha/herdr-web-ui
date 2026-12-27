#!/usr/bin/env bash
# Reads a pull request's changed paths, one a line, and prints browser=false when none of them can reach the
# Browser regression jobs, browser=true otherwise. Those jobs build the client and start the server, the relay
# shell and the demo, and their scripts read files all over the repository (a docs page's
# example, the notices the build bundles, a worker's folder they copy, every file of apps/web/public/ and of
# scripts/skill-menu-cases/), so only these are left out: unit tests beside the code they test, in the folders
# no browser job takes in whole (Fast checks and Integration tests run them), the new Ovis (next/), whose page only
# scripts/new-screens-regression.ts opens and whose own ways next-ways.yml walks (but for next/bridge/lib/, which the old
# page is built from too), the push worker, the site, the phone and
# native apps' own folders, the installers, the runner launcher, changelog fragments, and every workflow but
# ci.yml. Any other path keeps the jobs, and so does a path this script cannot read: a new folder runs them
# until it is added here, and scripts/ci-browser-reach.test.ts fails when a browser script names a path left out.
# Which of their scripts a change that keeps the jobs then runs is scripts/ci-browser-select.ts's to say.
set -euo pipefail

apart='^(next|apps/push-relay|ovis-site|apps/mobile/(android|ios|store)|scripts/self-hosted-runner|changelog\.d)/.'
files='^(\.coderabbit\.yaml|install\.sh|install\.ps1)$'
both='^next/bridge/lib/.'
tests='^((apps/host|apps/cli|server|packages/(protocol|crypto|mux|ghostty-wasm|hc)|apps/relay|next/bridge/lib)/.+\.test\.ts|apps/web/src/.+\.test\.tsx?|scripts/[^/]+\.test\.ts)$'
ci='^\.github/(workflows/ci\.yml$|actions/)'

seen=0
while IFS= read -r path || [ -n "$path" ]; do
  [ -n "$path" ] || continue
  seen=1
  if [[ $path == apps/host/fixtures/* ]]; then echo "browser=true"; exit 0; fi
  if [[ $path =~ $ci ]]; then echo "browser=true"; exit 0; fi
  if [[ $path =~ $both ]] && ! [[ $path =~ $tests ]]; then echo "browser=true"; exit 0; fi
  if [[ $path == .github/* ]] || [[ $path =~ $apart ]] || [[ $path =~ $files ]] || [[ $path =~ $tests ]]; then continue; fi
  echo "browser=true"; exit 0
done
if [ "$seen" = 0 ]; then echo "browser=true"
else echo "browser=false"
fi
