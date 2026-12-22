#!/bin/sh
# herdr runs this first when it installs the plugin (herdr-plugin.toml, [[build]]), with its own
# environment rather than your shell's. It says in one line what is missing, instead of a failed
# `bun install` some steps later. The startup hook runs with the same PATH, so a bun that is
# missing here would also keep the app from starting with herdr. Also looks in the usual bun
# install places (~/.bun/bin, Homebrew, etc.) to handle GUI app PATH scenarios.
set -u
. "$(dirname "$0")/bun-path.sh"
fail=0
if command -v bun >/dev/null 2>&1; then
  # its version against package.json's engines.bun, and what updates it (Homebrew's own is Homebrew's to update)
  bun "$(dirname "$0")/bun-floor.ts" || fail=1
else
  echo "Ovis needs Bun, and 'bun' is not on the PATH of the shell that started herdr."
  echo "Install it (https://bun.sh), start herdr from a shell where 'bun --version' works, then install again."
  fail=1
fi
exit $fail
