#!/usr/bin/env bash
# Reads a pull request's changed paths, one a line, and prints server=false when every one of them is the client's
# own (src/, public/, index.html) or a changelog fragment, server=true otherwise. The jobs it gates (herdr-core live
# contract, Rust PTY host, Native macOS session identity) build crates/ and run bun tests of server/, shared/, tui/
# and scripts/, which load none of those files but the client's account and relay code that the ovis command
# (scripts/plugin.ts, which the terminal client's tests start) shares, with what that code loads (i18n, settings,
# themes and the sidebar and file helpers they reach), and none of them builds the client: Fast
# checks, Integration tests and the Browser regression jobs keep testing the client. Any other path keeps the jobs,
# and so does a path this script cannot read; scripts/ci-server-reach.test.ts fails when a file those jobs' tests
# load, by import or by a path read beside them, is left out.
set -euo pipefail

client='^(src|public|changelog\.d)/.|^index\.html$'
shared='^src/lib/(account|relay|i18n)/|^src/lib/(nativeApp|shellMode|pcNames|phone|settings|agentLaunchMode|keyBar|keys|shortcutBindings|webPanel|i18n(\.(ko|ja|zh))?|themes(\.generated)?|theme(Boot|Contrast|Derive|For|Roles)|colorMath|customThemes|fontFamily|typography|filePaths|filePresentation|namedAgentGroups|sidebarPins|workspaceOrder|tabOrder)\.ts$'

seen=0
while IFS= read -r path || [ -n "$path" ]; do
  [ -n "$path" ] || continue
  seen=1
  if [[ $path =~ $client ]] && ! [[ $path =~ $shared ]]; then continue; fi
  echo "server=true"; exit 0
done
if [ "$seen" = 1 ]; then echo "server=false"; else echo "server=true"; fi
