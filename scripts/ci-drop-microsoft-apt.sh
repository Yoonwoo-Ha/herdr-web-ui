#!/usr/bin/env bash
# Drop Microsoft apt sources on GitHub-hosted runners before apt-get / playwright install-deps.
# The hosted ubuntu-24.04 image preconfigures packages.microsoft.com, which intermittently returns
# 403 ("no longer signed") and breaks apt update even though none of our jobs install Microsoft
# packages. Self-hosted runners and local machines are untouched (RUNNER_ENVIRONMENT must be
# "github-hosted").
set -euo pipefail

if [ "${RUNNER_ENVIRONMENT:-}" != "github-hosted" ]; then
  exit 0
fi

sources_dir="${CI_APT_SOURCES_DIR:-/etc/apt/sources.list.d}"
if [ ! -d "$sources_dir" ]; then
  exit 0
fi

if [ "$(id -u)" -ne 0 ] && [ ! -w "$sources_dir" ]; then
  script_path="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/$(basename -- "${BASH_SOURCE[0]}")"
  exec sudo env RUNNER_ENVIRONMENT="$RUNNER_ENVIRONMENT" CI_APT_SOURCES_DIR="$sources_dir" bash "$script_path" "$@"
fi

is_ms_list() {
  awk '
    {
      sub(/\r$/, "")
      sub(/#.*/, "")
      sub(/^[[:space:]]+/, "")
      sub(/[[:space:]]+$/, "")
      if ($0 == "") next
      if ($0 !~ /^deb(-src)?[[:space:]]+/) next
      line = $0
      sub(/^deb(-src)?[[:space:]]+/, "", line)
      if (substr(line, 1, 1) == "[") {
        if (index(line, "]") == 0) { has_other = 1; next }
        sub(/^\[[^]]*\][[:space:]]*/, "", line)
      }
      split(line, parts, /[[:space:]]+/)
      uri = tolower(parts[1])
      if (uri ~ /^https?:\/\/packages\.microsoft\.com(:[0-9]+)?(\/|$)/) {
        has_ms = 1
      } else if (uri != "") {
        has_other = 1
      }
    }
    END { exit (has_ms && !has_other) ? 0 : 1 }
  ' "$1"
}

is_ms_sources() {
  awk '
    {
      sub(/\r$/, "")
      if ($0 ~ /^#/) next
      if ($0 ~ /^[[:space:]]*$/) { in_uris = 0; next }
      if ($0 ~ /^[[:space:]]+/) {
        if (!in_uris) next
        rest = $0
      } else if (tolower($0) ~ /^uris[[:space:]]*:/) {
        in_uris = 1
        rest = $0
        sub(/^[^:]*:[[:space:]]*/, "", rest)
      } else {
        in_uris = 0
        next
      }
      n = split(rest, parts, /[[:space:]]+/)
      for (i = 1; i <= n; i++) {
        uri = tolower(parts[i])
        if (uri == "") continue
        if (uri ~ /^https?:\/\/packages\.microsoft\.com(:[0-9]+)?(\/|$)/) {
          has_ms = 1
        } else {
          has_other = 1
        }
      }
    }
    END { exit (has_ms && !has_other) ? 0 : 1 }
  ' "$1"
}

shopt -s nullglob
removed=()

for file in "$sources_dir"/*.list; do
  if [ "$(basename -- "$file")" = "microsoft-prod.list" ]; then
    removed+=("$file")
  elif [ -f "$file" ] && is_ms_list "$file"; then
    removed+=("$file")
  fi
done

for file in "$sources_dir"/*.sources; do
  if [ -f "$file" ] && is_ms_sources "$file"; then
    removed+=("$file")
  fi
done

if [ "${#removed[@]}" -gt 0 ]; then
  rm -f -- "${removed[@]}"
  printf '[setup] Removed Microsoft apt sources: %s\n' "${removed[*]}" >&2
else
  printf '[setup] Removed Microsoft apt sources: none\n' >&2
fi
