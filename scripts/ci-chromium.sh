#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd -- "$script_dir/.." && pwd)"
cd "$repo"

cli="node_modules/playwright-core/cli.js"
self_hosted_ci=0
if [ -n "${CI:-}" ] && [ "${RUNNER_ENVIRONMENT:-}" = "self-hosted" ]; then
  self_hosted_ci=1
fi

if [ "$self_hosted_ci" -eq 1 ]; then
  printf '%s\n' "[setup] Self-hosted runner: using Chromium from the runner image" >&2
else
  if [ -n "${CI:-}" ]; then
    bash scripts/ci-drop-microsoft-apt.sh
    printf '%s\n' "[setup] Installing Chromium system dependencies..." >&2
    bun_path="$(command -v bun)"
    # Run apt as root so the bounded retry can kill a timed-out apt process. The packages are downloaded first
    # (APT::Get::Download-Only): an attempt killed at its limit is then killed while apt downloads, never while dpkg
    # installs. A dpkg killed mid-way kept its lock and left an interrupted install, which failed the next attempts.
    # The install that follows takes them from apt's cache.
    download_only="$(mktemp)"
    printf '%s\n' 'APT::Get::Download-Only "true";' > "$download_only"
    if sudo env APT_CONFIG="$download_only" bash scripts/ci-bounded-retry.sh 300 "$bun_path" "$cli" install-deps chromium >&2 \
      && sudo bash scripts/ci-bounded-retry.sh 300 "$bun_path" "$cli" install-deps chromium >&2; then
      :
    else
      status=$?
      printf '%s\n' "[setup] Failed to install Chromium system dependencies" >&2
      exit "$status"
    fi
  fi

  printf '%s\n' "[setup] Installing Chromium browser..." >&2
  if bun "$cli" install chromium >&2; then
    :
  else
    status=$?
    printf '%s\n' "[setup] Failed to install Chromium browser" >&2
    exit "$status"
  fi
fi

if chrome_path="$(bun -e 'console.log(require("playwright-core").chromium.executablePath())')"; then
  :
else
  status=$?
  if [ "$self_hosted_ci" -eq 1 ]; then
    printf '%s\n' "[setup] Could not resolve Chromium from the self-hosted runner image. Rebuild the image with the lockfile's Playwright version and PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers." >&2
  else
    printf '%s\n' "[setup] Failed to resolve the Chromium executable from the project's playwright-core" >&2
  fi
  exit "$status"
fi

if [ -z "$chrome_path" ] || [[ "$chrome_path" == *$'\n'* ]] || [ ! -x "$chrome_path" ]; then
  if [ "$self_hosted_ci" -eq 1 ]; then
    printf "[setup] Self-hosted runner image is missing an executable Chromium at %s. Rebuild the image with the lockfile's Playwright version and PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers. Browser installation and dependency downloads are disabled on self-hosted runners.\n" "${chrome_path:-<empty>}" >&2
  else
    printf '[setup] Chromium executable is missing or not executable: %s\n' "${chrome_path:-<empty>}" >&2
  fi
  exit 1
fi

printf '%s\n' "$chrome_path"
