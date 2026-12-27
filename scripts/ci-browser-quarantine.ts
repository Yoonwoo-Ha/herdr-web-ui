/**
 * Browser scripts whose pass on the lane's second run still counts as a pass, each until its end
 * date (inclusive, UTC) and with an issue about it. Any other script that fails and
 * then passes when run again fails the lane (scripts/ci-browser-parallel.ts). An entry ends at most
 * QUARANTINE_MAX_DAYS ahead; once a script has stopped flaking, its entry goes.
 */
export interface QuarantineEntry {
  readonly until: string;
  readonly issue: number;
}

export const QUARANTINE_MAX_DAYS = 30;

/**
 * The scripts of the earlier screens that look only at how something is read, laid out or drawn. Those screens change no
 * more and go soon, and time alone fails one of these now and then (#8449). One that sends, answers, types or lets a
 * device in, if only in a part of it, is not here and fails the lane as ever.
 */
const EARLIER_SCREENS = [
  // where the reader stands, and how an answer is drawn
  "chat-reading-position-demo-regression", "tab-switch-keeps-scroll-demo-regression",
  "chat-hold-visible-row-regression", "chat-selection-turn-end-demo-regression",
  "chat-quote-selection-end-regression", "chat-history-browser-qa", "chat-virtual-part1-browser-qa",
  "chat-virtual-part2-browser-qa", "chat-virtual-part3-browser-qa", "chat-virtual-part4-browser-qa",
  "grok-chat-browser-qa", "chat-request-details-demo-regression",
  "chat-tool-paths-part1-demo-regression", "chat-tool-paths-part2-demo-regression",
  "chat-list-markers-demo-regression", "chat-math-demo-regression", "chat-mermaid-remount-demo-regression",
  "chat-mermaid-label-html-demo-regression", "chat-mermaid-contrast-regression", "math-browser-qa",
  "omo-plan-browser-regression", "side-question-scroll-regression",
  // the list, the header and how a window is divided
  "sidebar-spacing-demo-regression", "sidebar-split-part1-demo-regression", "sidebar-split-part2-demo-regression",
  "sidebar-peek-demo-regression", "sidebar-heads-part1-demo-regression", "sidebar-heads-part2-demo-regression",
  "sidebar-heads-part3-demo-regression", "sidebar-selection-contrast-demo-regression",
  "sidebar-branch-line-demo-regression", "sidebar-context-ring-demo-regression", "hide-pc-demo-regression",
  "my-pcs-row-layout-regression", "workspace-rows-regression", "tab-pins-regression",
  "tab-agent-mark-demo-regression", "header-context-demo-regression", "phone-safe-area-demo-regression",
  "phone-back-demo-regression", "keyboard-viewport-regression", "tap-targets-demo-regression",
  "touch-long-press-demo-regression", "pane-motion-demo-regression", "narrow-pane-demo-regression",
  "alignment-demo-regression", "render-crash-demo-regression", "notice-prompt-geometry-regression",
  // what a terminal draws and how it scrolls
  "terminal-resize-redraw-regression", "terminal-images-demo-regression", "terminal-webgl2-frame-demo-regression",
  "terminal-selection-cell-bg-regression", "terminal-sync-output-regression",
  // files, changes and pages beside a pane
  "file-viewer-mobile-regression", "file-link-other-pane-demo-regression", "web-panel-mobile-regression",
  "web-panel-split-regression", "palette-local-page-demo-regression", "markdown-outline-browser-qa",
  "virtual-source-browser-qa", "repo-diff-review-demo-regression", "diff-find-demo-regression",
  "browser-control-status-layout-regression",
  // settings, looks, alerts and the first start
  "settings-account-layout-regression", "theme-first-paint-part1-demo-regression",
  "theme-first-paint-part2-demo-regression", "theme-file-demo-regression", "boot-loading-demo-regression",
  "old-safari-demo-regression", "setup-row-demo-regression", "install-state-demo-regression",
  "droplet-demo-regression", "machine-events-browser-regression", "relay-usage-demo-regression",
];

export const QUARANTINE: Readonly<Record<string, QuarantineEntry>> = Object.fromEntries(
  EARLIER_SCREENS.map((name) => [`scripts/${name}.ts`, { until: "2027-01-10", issue: 8449 }]),
);
