#!/usr/bin/env bash
# Reads a pull request's changed paths, one a line, and prints server=false when every one of them is the client's
# own (apps/web/public/, packages/terminal/, apps/web/client/, apps/web/bridge/) or a changelog fragment, server=true otherwise. The jobs it gates (herdr-core live
# contract, Rust PTY host, Native macOS session identity) build crates/ and run bun tests of server/, shared/ and
# scripts/, which load none of those files but the client's account and relay code that the ovis command
# (apps/cli/plugin.ts) shares, with what that code loads (i18n and a few helpers), and none of them builds the client: Fast
# checks, Integration tests and the Browser regression jobs keep testing the client. Any other path keeps the jobs,
# and so does a path this script cannot read; scripts/ci-server-reach.test.ts fails when a file those jobs' tests
# load, by import or by a path read beside them, is left out.
set -euo pipefail

client='^(apps/web/public|packages/terminal|apps/web/(client|bridge)|changelog\.d)/.'
shared='^apps/web/bridge/lib/(account|relay|i18n)/|^apps/web/bridge/lib/(nativeApp|shellMode|pcNames|phone)\.ts$|^packages/terminal/(colorMath|platform)\.ts$'

seen=0
while IFS= read -r path || [ -n "$path" ]; do
  [ -n "$path" ] || continue
  seen=1
  if [[ $path =~ $client ]] && ! [[ $path =~ $shared ]]; then continue; fi
  echo "server=true"; exit 0
done
if [ "$seen" = 1 ]; then echo "server=false"; else echo "server=true"; fi
