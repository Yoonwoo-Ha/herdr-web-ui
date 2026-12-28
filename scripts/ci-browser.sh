#!/usr/bin/env bash
set -euo pipefail

# before any build: a PC marked no-heavy-here refuses at once (scripts/no-heavy-here.ts)
bun scripts/no-heavy-here.ts scripts/ci-browser.sh
bun run build:shell
# the hosted shell just built, for the scripts that serve it (scripts/relay-shell-qa-harness.ts, next-first-door-trial.ts)
export SHELL_DIR="$PWD/dist-shell" FIRST_DOOR_SHELL="$PWD/dist-shell"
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

# seconds that one script may take, with all that still holds its output: one that hangs fails under its own name
limit="${BROWSER_SCRIPT_TIMEOUT_SECONDS:-600}"
bound=$(command -v timeout || command -v gtimeout || true)
[ -n "$bound" ] || printf 'NO LIMIT: neither timeout nor gtimeout is here, so a script that hangs is not ended\n'
run_once() {
  local started=$SECONDS code=0
  # in the foreground, so that whatever it leaves stays in the lane's process group, which check.ts ends
  ${bound:+"$bound" --foreground "$limit"} "$BASH" -c 'set -o pipefail
    bun "$@" 2>&1 | while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        PASS\ *|FAIL\ *) printf "%s\n" "$line";;
        *) printf "[%s] %s\n" "$(date -Is)" "$line";;
      esac
    done' lane "$@" || code=$?
  if [ "$code" = 124 ]; then printf 'TIMEOUT %s did not end within %s s\n' "$1" "$limit"; fi
  local seconds=$((SECONDS - started))
  printf 'TIMING %s seconds=%s exit=%s\n' "$1" "$seconds" "$code"
  timings="${timings}$(printf '%-60s %7s %5s' "$1" "$seconds" "$code")"$'\n'
  return "$code"
}
# in the merge queue one that fails runs once more: a chance failure is not to throw others out of it (scripts/queue-flakes.ts).
# One that hung does not: what it left still runs
run_script() {
  local code=0
  run_once "$@" || code=$?
  if [ "$code" != 0 ] && [ "$code" != 124 ] && [ "${GITHUB_EVENT_NAME:-}" = merge_group ]; then
    code=0
    run_once "$@" || code=$?
    if [ "$code" = 0 ]; then printf '::warning title=Flaky browser script::%s failed, then passed on its second run\n' "$1"; fi
  fi
  return "$code"
}

export UI_EVIDENCE_DIR="${UI_EVIDENCE_DIR:-}"
if [ -n "${CI:-}${CHECK_DIR:-}" ]; then
  UI_EVIDENCE_DIR="${CHECK_DIR:-.ci}/browser-evidence"
  export CHECK_BROWSER_EVIDENCE_DIR="${CHECK_DIR:-.ci}/browser-evidence"
  mkdir -p "$UI_EVIDENCE_DIR" "$CHECK_BROWSER_EVIDENCE_DIR"
fi
CHROME_PATH="$(bash scripts/ci-chromium.sh)"
export CHROME_PATH
run_script scripts/relay-next-shell-qa.ts
run_script scripts/relay-two-relays-regression.ts
run_script scripts/relay-client-skew-regression.ts
run_script scripts/new-screens-regression.ts
run_script scripts/next-first-door-trial.ts
