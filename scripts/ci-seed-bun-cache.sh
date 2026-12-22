#!/usr/bin/env bash
# Self-hosted jobs: start Bun's install cache from the runner host's copy, which
# scripts/self-hosted-runner/run.sh builds from the default branch's lockfiles and mounts read-only,
# so `bun install --frozen-lockfile` downloads only what this checkout's lockfiles add.
set -euo pipefail

seed="${CI_HOST_BUN_CACHE:-/cache/bun/current}"
cache="${BUN_INSTALL_CACHE_DIR:?BUN_INSTALL_CACHE_DIR is required}"

# Resolve once. The launcher can replace current during the job and keeps the old tree for an hour.
seed="$(readlink -e "$seed" || true)"
if [[ -z "$seed" || ! -d "$seed" ]]; then
  echo "No Bun cache from the runner host: bun install downloads every package"
  exit 0
fi
if [[ -d "$cache" && -n "$(ls -A "$cache")" ]]; then
  echo "$cache already holds packages: left as it is"
  exit 0
fi

mkdir -p "$(dirname "$cache")"
tmp="$(mktemp -d "$cache.seed-XXXXXX")"

seed_packages() {
  if [[ -w "$seed" ]]; then
    cp -a "$seed/." "$tmp/"
    return
  fi

  # Only name@version directories are immutable. Bun writes its own indexes, temporary files
  # and extra versions, including siblings of a cached package inside the same @scope.
  local dir dest
  local -a packages
  shopt -s nullglob
  for dir in "$seed" "$seed"/@*; do
    packages=("$dir"/?*@*)
    (( ${#packages[@]} )) || continue
    dest="$tmp${dir#"$seed"}"
    mkdir -p "$dest" && ln -s -- "${packages[@]}" "$dest/" || return 1
  done
}

if seed_packages && { [[ ! -d "$cache" ]] || rmdir "$cache"; } && mv -T "$tmp" "$cache"; then
  echo "Bun cache seeded from the runner host ($(find "$cache" -mindepth 1 -maxdepth 1 | wc -l) entries)"
else
  rm -rf "$tmp"
  echo "::warning::Could not seed the Bun cache from the runner host; bun install downloads every package"
fi
