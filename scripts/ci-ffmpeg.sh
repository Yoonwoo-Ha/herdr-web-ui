#!/usr/bin/env bash
# Prints the path of the ffmpeg the relay media run encodes its test video with (FFMPEG in
# scripts/relay-media-browser-qa.ts): a static Linux x64 build pinned by release and SHA-256, as
# actionlint-asset.ts pins actionlint. Locally, a matching ffmpeg on PATH or in the cache is fine.
# CI uses --pinned to stage bytes, then --verify-pinned to run the version check without the token.
set -euo pipefail

release_token=${GITHUB_TOKEN-}
export -n release_token
unset GITHUB_TOKEN

release="b6.1.1"
version="7.0.2-static"
sha256="bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa"

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$script_dir/.." && pwd)"

reports_pinned() { "$1" -hide_banner -version 2>/dev/null | head -n 1 | grep -q "^ffmpeg version $version "; }

if [ -z "${1-}" ] && found="$(command -v ffmpeg)" && reports_pinned "$found"; then
  printf '%s\n' "$found"
  exit 0
fi
if [ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]; then
  printf '%s\n' "[setup] the pinned ffmpeg is a Linux x64 build; set FFMPEG to an ffmpeg with libx264 instead" >&2
  exit 1
fi

dir="$repo/node_modules/.cache/ffmpeg-$release"
binary="$dir/ffmpeg"
verify_pinned() { reports_pinned "$binary" || { printf '%s\n' "[setup] the pinned ffmpeg does not report version $version" >&2; return 1; }; }

if [ "${1-}" = "--verify-pinned" ]; then
  verify_pinned
elif [ "${1-}" = "--pinned" ] || [ ! -x "$binary" ] || ! reports_pinned "$binary"; then
  mkdir -p "$dir"
  if [ -n "${FFMPEG_PREBAKED:-}" ] && [ -r "$FFMPEG_PREBAKED" ]; then
    printf '%s\n' "[setup] Using pre-baked ffmpeg $version ($FFMPEG_PREBAKED)..." >&2
    cp "$FFMPEG_PREBAKED" "$dir/ffmpeg.gz"
  else
    printf '%s\n' "[setup] Fetching ffmpeg $version (ffmpeg-static $release)..." >&2
    GITHUB_TOKEN="$release_token" bun "$script_dir/release-asset.ts" \
      "https://github.com/eugeneware/ffmpeg-static/releases/download/$release/ffmpeg-linux-x64.gz" "$dir/ffmpeg.gz"
  fi
  echo "$sha256  $dir/ffmpeg.gz" | sha256sum --check --quiet
  gunzip --force "$dir/ffmpeg.gz"
  chmod +x "$binary"
  if [ "${1-}" != "--pinned" ]; then verify_pinned; fi
fi
printf '%s\n' "$binary"
