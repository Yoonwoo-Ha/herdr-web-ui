#!/usr/bin/env bash
set -euo pipefail

# before any build: a PC marked no-heavy-here refuses at once (scripts/no-heavy-here.ts)
bun scripts/no-heavy-here.ts scripts/ci-browser.sh
bun run build:shell
if [ "${BROWSER_PARALLEL:-}" = "1" ]; then
  exec bun scripts/ci-browser-parallel.ts
fi
# the hosted shell just built, for the scripts that serve it (scripts/relay-shell-qa-harness.ts)
export SHELL_DIR="$PWD/dist-shell"
timings=""
finish() {
  local code=$?
  # Reporting or cleanup must not replace the lane's exit code.
  set +e
  printf '\nBrowser script summary\n%-60s %7s %5s\n' "script" "seconds" "exit"
  printf '%s' "$timings"
  printf 'Browser lane total: seconds=%s exit=%s\n' "$SECONDS" "$code"
  exit "$code"
}
trap finish EXIT

run_script() {
  local started=$SECONDS code=0 evidence="${UI_EVIDENCE_DIR:-}" line
  UI_EVIDENCE_DIR="$evidence" bun "$@" 2>&1 | while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      PASS\ *|FAIL\ *) printf '%s\n' "$line";;
      *) printf '[%s] %s\n' "$(date -Is)" "$line";;
    esac
  done || code=$?
  local seconds=$((SECONDS - started))
  printf 'TIMING %s seconds=%s exit=%s\n' "$1" "$seconds" "$code"
  timings="${timings}$(printf '%-60s %7s %5s' "$1" "$seconds" "$code")"$'\n'
  return "$code"
}

if [ -n "${CI:-}${CHECK_DIR:-}" ]; then
  export UI_EVIDENCE_DIR="${CHECK_DIR:-.ci}/browser-evidence"
  export CHECK_BROWSER_EVIDENCE_DIR="${CHECK_DIR:-.ci}/browser-evidence"
  mkdir -p "$UI_EVIDENCE_DIR" "$CHECK_BROWSER_EVIDENCE_DIR"
fi
CHROME_PATH="$(bash scripts/ci-chromium.sh)"
export CHROME_PATH
FFMPEG="${FFMPEG:-$(bash scripts/ci-ffmpeg.sh)}"
export FFMPEG
run_script scripts/relay-next-shell-qa.ts
run_script scripts/relay-two-relays-regression.ts
run_script scripts/relay-client-skew-regression.ts
run_script scripts/new-screens-regression.ts
run_script scripts/next-first-door-trial.ts
