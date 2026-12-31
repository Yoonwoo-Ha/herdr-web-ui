/**
 * What is counted of the new Ovis, by the names today's counts have (packages/protocol/telemetry.ts; the host that keeps
 * them holds this list to those). Beside these, a switch between a pane's chat and its terminal is counted as
 * `view_chat_…` or `view_terminal_…`, by the agent that runs there and by how it was asked for.
 */

/** The number of the words the notice of the counts has now: whoever saw older ones is asked again. */
export const NOTICE = 7;

/** What the server counts itself, once it has done it. */
export const DONE = [
  "chat_send", "close_pane_by_button", "composer_stop", "file_save", "model_change", "new_tab_by_button", "new_workspace_by_button", "session_resume", "split_by_button", "stopped_restore",
] as const;
/** What only the page knows: it was pressed there, and nothing is asked of the server. `to_next`: somebody came from today's page. */
export const PRESSED = [
  "agent_group", "agent_pin", "composer_attach", "composer_quick_reply", "composer_slash", "composer_suggestion", "files_by_button", "files_by_menu", "github_start", "herdr_prefix", "in_app_alert", "key_bar_own_key", "minimap_jump", "own_shortcut", "pull_requests_open",
  "settings_by_button", "sidebar_by_button", "sidebar_filter", "status_bar_waiting", "tab_pin", "terminal_attach", "terminal_double_tap_paste", "terminal_password_field", "theme_file", "to_next", "usage_open", "workspace_pin",
] as const;
/** The agents a switch of the view is told of by name. Any other is `other`: a name somebody gave theirs goes nowhere. */
export const AGENTS = ["agy", "claude", "cmd", "codex", "copilot", "devin", "dsh-tui", "gemini", "gjc", "grok", "hermes", "kimi", "kiro", "muse", "omo", "omp", "opencode", "pi"] as const;
/** What does not always stand there, so that nobody using it can be told from nobody having seen it. */
export const SHOWN = ["agent_pinned", "composer", "composer_quick_reply", "composer_stop", "composer_suggestion", "in_app_alert", "minimap", "model_picker", "pr_badge", "status_bar", "stopped_sessions", "terminal_password_field", "view_switch_header"] as const;
