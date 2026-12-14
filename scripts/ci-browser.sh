#!/usr/bin/env bash
set -euo pipefail

# before any build: a PC marked no-heavy-here refuses at once (scripts/no-heavy-here.ts)
bun scripts/no-heavy-here.ts scripts/ci-browser.sh
bun run build:shell
if [ "${BROWSER_PARALLEL:-}" = "1" ]; then
  exec bun scripts/ci-browser-parallel.ts
fi
timings=""
HERDR_DEMO_BUILD=""
finish() {
  local code=$?
  # Reporting or cleanup must not replace the lane's exit code.
  set +e
  printf '\nBrowser script summary\n%-60s %7s %5s\n' "script" "seconds" "exit"
  printf '%s' "$timings"
  printf 'Browser lane total: seconds=%s exit=%s\n' "$SECONDS" "$code"
  if [ -n "$HERDR_DEMO_BUILD" ]; then rm -rf "$HERDR_DEMO_BUILD"; fi
  exit "$code"
}
trap finish EXIT

run_script() {
  local started=$SECONDS code=0 evidence="${UI_EVIDENCE_DIR:-}" line
  if [ -n "${CI:-}${CHECK_DIR:-}" ]; then
    # These evidence branches add viewport changes, assertions or font waits, not just captures.
    case "$1" in
      scripts/ui-regression.ts|scripts/ui-terminal-regression.ts|scripts/ui-ime-regression.ts|scripts/ui-access-regression.ts|scripts/ui-contexts-settings-regression.ts|scripts/ui-contexts-terminal-regression.ts|scripts/ui-contexts-layout-regression.ts|scripts/key-bar-customization-demo-regression.ts) evidence="";;
    esac
  fi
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
HERDR_DEMO_BUILD="$(mktemp -d)"
export HERDR_DEMO_BUILD
run_script scripts/demo-build.ts "$HERDR_DEMO_BUILD"
run_script scripts/ui-regression.ts
run_script scripts/ui-terminal-regression.ts
run_script scripts/ui-ime-regression.ts
run_script scripts/ui-access-regression.ts
run_script scripts/ui-contexts-settings-regression.ts
run_script scripts/ui-contexts-terminal-regression.ts
run_script scripts/ui-contexts-layout-regression.ts
run_script scripts/machine-events-browser-regression.ts
run_script scripts/workspace-rows-regression.ts
run_script scripts/pending-pane-switch-regression.ts
run_script scripts/lan-exposure-notice-regression.ts
run_script scripts/herdr-restart-regression.ts
run_script scripts/sticky-modifiers-regression.ts
run_script scripts/terminal-early-keys-demo-regression.ts
run_script scripts/terminal-arrows-clicks-regression.ts
run_script scripts/terminal-ime-echo-gap-regression.ts
run_script scripts/terminal-resize-redraw-regression.ts
run_script scripts/terminal-viewport-regression.ts
run_script scripts/omo-question-wheel-regression.ts
run_script scripts/mirror-scroll-demo-regression.ts
run_script scripts/core-history-scroll-demo-regression.ts
run_script scripts/core-kept-grid-demo-regression.ts
run_script scripts/terminal-tap-click-demo-regression.ts
run_script scripts/terminal-images-demo-regression.ts
run_script scripts/terminal-ghostty-demo-regression.ts
run_script scripts/terminal-webgl2-frame-demo-regression.ts
run_script scripts/tab-switch-keeps-scroll-demo-regression.ts
run_script scripts/terminal-selection-cell-bg-regression.ts
run_script scripts/terminal-sync-output-regression.ts
run_script scripts/chat-reading-position-demo-regression.ts
run_script scripts/key-bar-customization-demo-regression.ts
run_script scripts/key-bar-hold-repeat-regression.ts
run_script scripts/key-bar-pinned-history-regression.ts
run_script scripts/settings-pages-demo-regression.ts
run_script scripts/settings-rows-demo-regression.ts
run_script scripts/settings-account-layout-regression.ts
run_script scripts/alignment-demo-regression.ts
run_script scripts/agent-entry-points-demo-regression.ts
run_script scripts/setup-dialog-demo-regression.ts
run_script scripts/setup-row-demo-regression.ts
run_script scripts/docked-file-link-demo-regression.ts
run_script scripts/theme-first-paint-demo-regression.ts
run_script scripts/theme-file-demo-regression.ts
run_script scripts/boot-loading-demo-regression.ts
run_script scripts/old-safari-demo-regression.ts
run_script scripts/push-health-demo-regression.ts
run_script scripts/device-security-demo-regression.ts
run_script scripts/relay-orbit-map-demo-regression.ts
run_script scripts/account-device-list-regression.ts
run_script scripts/cliproxy-settings-regression.ts
run_script scripts/usage-account-management-regression.ts
run_script scripts/terminal-keyboard-demo-regression.ts
run_script scripts/portal-regression.ts
run_script scripts/deep-link-demo-regression.ts
run_script scripts/chat-history-browser-qa.ts
run_script scripts/chat-virtual-browser-qa.ts
run_script scripts/chat-hold-visible-row-regression.ts
run_script scripts/chat-fallback-browser-qa.ts
run_script scripts/grok-chat-browser-qa.ts
run_script scripts/copilot-chat-browser-qa.ts
run_script scripts/omo-plan-browser-regression.ts
run_script scripts/tap-targets-demo-regression.ts
run_script scripts/agent-skill-menu-demo-regression.ts
run_script scripts/math-browser-qa.ts
run_script scripts/file-viewer-regression.ts
run_script scripts/web-panel-mobile-regression.ts
run_script scripts/palette-local-page-demo-regression.ts
run_script scripts/pwa-update-browser-qa.ts
run_script scripts/install-state-demo-regression.ts
run_script scripts/markdown-outline-browser-qa.ts
run_script scripts/virtual-source-browser-qa.ts
run_script scripts/repo-diff-browser-qa.ts
run_script scripts/repo-diff-review-demo-regression.ts
run_script scripts/diff-find-demo-regression.ts
run_script scripts/keyboard-viewport-regression.ts
run_script scripts/file-viewer-mobile-regression.ts
run_script scripts/droplet-demo-regression.ts
run_script scripts/phone-glass-header-demo-regression.ts
run_script scripts/phone-safe-area-demo-regression.ts
run_script scripts/phone-back-demo-regression.ts
run_script scripts/reconnect-header-demo-regression.ts
run_script scripts/tab-agent-mark-demo-regression.ts
run_script scripts/header-context-demo-regression.ts
run_script scripts/chat-greeting-demo-regression.ts
run_script scripts/chat-local-send-follow-demo-regression.ts
run_script scripts/chat-quote-selection-end-regression.ts
run_script scripts/chat-selection-turn-end-demo-regression.ts
run_script scripts/diff-line-notes-demo-regression.ts
run_script scripts/chat-tool-paths-demo-regression.ts
run_script scripts/chat-list-markers-demo-regression.ts
run_script scripts/sent-waiting-phone-demo-regression.ts
run_script scripts/chat-request-details-demo-regression.ts
run_script scripts/chat-mermaid-remount-demo-regression.ts
run_script scripts/chat-mermaid-label-html-demo-regression.ts
run_script scripts/chat-math-demo-regression.ts
run_script scripts/composer-fit-demo-regression.ts
run_script scripts/composer-send-demo-regression.ts
run_script scripts/composer-draft-demo-regression.ts
run_script scripts/chat-working-line-demo-regression.ts
run_script scripts/replay-clipboard-demo-regression.ts
run_script scripts/idle-secret-demo-regression.ts
run_script scripts/prompt-card-lifetime-browser-qa.ts
run_script scripts/sidebar-activity-demo-regression.ts
run_script scripts/sidebar-filter-demo-regression.ts
run_script scripts/sidebar-declutter-demo-regression.ts
run_script scripts/drawer-modal-regression.ts
run_script scripts/sidebar-spacing-demo-regression.ts
run_script scripts/sidebar-split-demo-regression.ts
run_script scripts/sidebar-peek-demo-regression.ts
run_script scripts/sidebar-heads-demo-regression.ts
run_script scripts/sidebar-machine-layout-demo-regression.ts
run_script scripts/sidebar-machine-removal-demo-regression.ts
run_script scripts/sidebar-selection-contrast-demo-regression.ts
run_script scripts/hide-pc-demo-regression.ts
run_script scripts/sidebar-branch-line-demo-regression.ts
run_script scripts/sidebar-context-ring-demo-regression.ts
run_script scripts/pane-mute-demo-regression.ts
run_script scripts/prompt-dock-demo-regression.ts
run_script scripts/prompt-card-timing-demo-regression.ts
run_script scripts/opencode-prompt-regression.ts
run_script scripts/files-prompt-regression.ts
run_script scripts/palette-machines-demo-regression.ts
run_script scripts/narrow-pane-demo-regression.ts
run_script scripts/touch-long-press-demo-regression.ts
run_script scripts/render-crash-demo-regression.ts
run_script scripts/recent-folders-regression.ts
run_script scripts/unconfirmed-pc-notice-regression.ts
run_script scripts/notice-prompt-geometry-regression.ts
run_script scripts/my-pcs-row-layout-regression.ts
run_script scripts/relay-second-device-join-regression.ts
run_script scripts/relay-new-pc-press-regression.ts
run_script scripts/herdr-profiles-browser-qa.ts
run_script scripts/relay-e2e-regression.ts
run_script scripts/relay-shell-browser-qa.ts
run_script scripts/relay-client-skew-regression.ts
run_script scripts/relay-offline-reasons-regression.ts
run_script scripts/relay-media-browser-qa.ts
