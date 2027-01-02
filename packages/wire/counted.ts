/**
 * All that is counted of the screens, by name (docs/guide.md#anonymous-usage-counts says it to whoever is counted): a PC takes
 * nothing else from a page (apps/host/services/next-counts.ts), and tells of nothing else.
 */

/** The number of the words the notice of the counts has now: whoever saw older ones is asked again. */
export const NOTICE = 7;

/** What the server counts itself, once it has done it. */
export const DONE = [
  "chat_send", "close_pane_by_button", "composer_stop", "file_save", "model_change", "new_tab_by_button", "new_workspace_by_button", "session_resume", "split_by_button", "stopped_restore", "worktree_create", "worktree_open", "worktree_remove",
  "layout_alone", "layout_bring", "layout_close_tab", "layout_close_workspace", "layout_name", "layout_name_tab", "layout_name_workspace", "layout_order_workspaces", "layout_own_tab", "layout_place_tab", "layout_put", "layout_share", "layout_swap", "layout_to_workspace",
] as const;
/** What only the page knows, by the names it had before these screens. */
export const PRESSED = [
  "agent_group", "agent_install", "agent_lock", "agent_pin", "agent_skills", "beside_open", "browser_takeover", "commit_compare", "composer_attach", "composer_long_paste", "composer_quick_reply", "composer_slash", "composer_suggestion", "conversation_search",
  "files_by_button", "files_by_menu", "github_start", "herdr_prefix", "in_app_alert", "key_bar_own_key", "minimap_jump", "own_shortcut", "pr_merge", "pull_requests_open", "runtime_move", "sent_message_pick", "session_history_open", "settings_by_button",
  "sidebar_by_button", "sidebar_filter", "status_bar_waiting", "subagent_open", "tab_pin", "terminal_attach", "terminal_double_tap_paste", "terminal_password_field", "theme_file", "usage_open", "workspace_pin",
] as const;
/**
 * Every other control, by the part of the screens it stands in: a press on it, or words or a choice in it, is counted as
 * `<part>_<control>`. It is told as shown as well while it stands there, so that what nobody uses can be told from what
 * nobody sees. scripts/counted-controls.test.ts refuses a control without a name, and a name without a control.
 */
export const CONTROLS = {
  // the list of work and of the agents, with what puts them in order
  list: ["agent", "background", "all_pcs", "fold", "folded_row", "folded_search", "helpers", "manage_pcs", "menu", "new", "page", "pc", "resize", "resize_agents", "waiting", "workspace"],
  sort: ["activity", "name", "reverse", "state", "waiting", "within", "workspace"],
  // the menus of a workspace, an agent and a PC
  workspace: ["close", "close_group", "delete_worktree", "new_worktree", "open_worktree", "rename"],
  agent: ["close_picked", "mute"],
  pc: ["again", "disconnect", "move", "old_page", "remove", "rename", "sort", "update", "why"],
  // the tabs, a pane of one with its menus, and what asked for a menu
  tab: ["close", "close_others", "double_click", "menu", "middle_click", "move", "new", "new_agent", "open", "pane", "rename", "rest", "to_workspace"],
  pane: ["alerts", "back", "bring", "changes", "clear_name", "close", "copy_link", "double_click", "last", "menu", "next_waiting", "rename", "search", "split_down", "split_right", "swap", "web_page", "zoom"],
  menu: ["by_finger", "by_keys", "by_mouse"],
  // the shortcuts, by the name each has in apps/web/client/keys.ts
  key: ["agentAfter", "agentBefore", "begin", "closePane", "closeTab", "down", "face", "find", "list", "mine", "newTab", "paneAfter", "paneBefore", "quote", "renameTab", "reopen", "search", "settings", "splitDown", "splitRight", "tabAfter", "tabBefore", "up", "waiting", "workspaceAfter", "workspaceBefore", "write", "zoom"],
  // what stands beside a pane
  box: ["agent_face", "away", "back", "pin", "reopen", "resize", "resize_height", "swipe"],
  // a chat: its words, steps and tasks, its limit, its pictures and what finds words in it
  chat: ["answer_as_message", "between", "comment", "copy_code", "copy_message", "edit_unsent", "link", "more_files", "older", "open_artifact", "open_file", "open_handed", "picture", "quote", "read_now", "remove_comment", "save_comment", "send_again", "show_page", "side_add", "side_ask", "side_copy", "side_earlier", "side_fold", "side_open", "side_unfold", "take_back", "tasks_ended", "to_end", "to_mine", "unfold_code", "unfold_message", "unfold_note", "unfold_step", "unfold_thought", "unfold_work", "wrap_code"],
  limit: ["cancel", "go_on", "go_on_then", "other_model"],
  picture: ["copy", "download", "open", "step", "zoom"],
  find: ["all", "chat", "lines", "pick", "step", "terminal"],
  // the message box, the choice of a model, and a question on its card
  composer: ["allows", "chat_key", "held_followup", "drop_file", "paste_file", "pick", "remove_file", "take_suggestion", "unfold_file"],
  model: ["effort", "more", "open", "pick", "search", "source", "star"],
  card: ["answer", "back", "key", "own_words", "submit", "type", "whole"],
  ask: ["no", "sign_in", "yes"],
  // the alert in the open app, and the line over all screens
  note: ["answer"],
  notice: ["install", "open", "reload", "turn_on"],
  // files and folders, what changed in them, web pages and the browser that an agent has
  file: ["beside", "choose", "close_all", "close_tab", "conflict", "contents", "copy_all", "copy_link", "copy_path", "download", "edit", "large", "open_alone", "open_raw", "pdf_link", "read", "reload", "run_scripts", "source", "tab", "wrap"],
  files: ["changes", "documents", "files"],
  folder: ["copy_path", "find", "hidden", "home", "new_file", "new_folder", "open_file", "reload", "turn", "up"],
  changes: ["add_note", "base", "between", "copy_patch", "copy_path", "file", "find", "fold", "fold_around", "layout", "note", "open_file", "reload", "scope", "tests", "viewed"],
  web: ["in_browser", "open_alone", "reload"],
  browser: ["address", "asks", "back", "close_page", "close_tab", "close_window", "dialog", "file_from_device", "file_from_pc", "forward", "give", "keyboard", "new_tab", "pick", "reload", "settings", "tab", "which"],
  link: ["local_tab", "local_panel", "copy", "open", "share"],
  // new work, pull requests and the plan's limits
  new: ["browse", "browse_find", "browse_folder", "browse_hidden", "browse_use", "effort", "first_message", "folder", "git", "git_address", "git_into", "git_only", "git_settings", "group", "make_folder", "model", "name", "pc", "permissions", "recent_folder", "resume_filter", "resume_pick", "start", "tree_make", "tree_none", "tree_open", "worktree_field", "worktree_pick"],
  pull: ["choose", "on_github", "reload", "send", "start", "unfold"],
  limits: ["count", "models", "reload", "sign_in", "sort", "source"],
  // the terminal with its key bar, and the editor of that
  terminal: ["copy", "find", "fit", "fold_bar", "insert_line", "paste", "quote", "select", "send_line", "to_end", "unsent", "wrap"],
  bar: ["alt", "ArrowDown", "ArrowLeft", "ArrowRight", "arrows", "ArrowUp", "Backspace", "BackTab", "clear_history", "ctrl", "ctrl-c", "ctrl-d", "ctrl-z", "Delete", "End", "Enter", "Escape", "F1", "F10", "F11", "F12", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "history", "Home", "Insert", "keyboard", "line", "pad", "PageDown", "PageUp", "paste", "pipe", "replies", "reply", "send", "shift", "slash", "Tab", "tilde"],
  keybar: ["add_own", "edit", "forget", "new", "open", "pick", "style", "turn"],
  // what is there once something went wrong or an agent stopped
  trouble: ["again", "details"],
  unsent: ["copy", "discard", "look", "send"],
  stopped: ["all", "choose", "earlier", "later", "one"],
  // agents that are updated, the move to herdr-core, and Collie
  updates: ["all", "copy", "log", "run"],
  move: ["cancel", "end_agent", "end_all", "end_shells", "install", "open", "open_pane", "reopen", "switch_only"],
  collie: ["agent", "change", "face", "gone", "half", "new", "new_talk", "old_talk", "open", "put_away", "save"],
  // the pages of the settings, and what is done there. What is chosen there is told as a setting
  page: ["about", "account", "agents", "alerts", "appearance", "browser", "chat", "devices", "experimental", "github", "key-bar", "models", "permissions", "runtime", "shortcuts", "terminal", "usage"],
  preference: ["markdown", "sidebar_rows", "tab_names", "working_style", "agent_marks", "background_workspaces", "fold_helpers", "collapse", "queue", "web_links", "chat_keys", "dark_theme", "light_theme",
    "theme", "language", "ui_size", "terminal_size", "thinking", "density", "ui_font", "terminal_font", "chat_font", "line_height", "worktree_names", "sidebar_peek", "context_left", "agent_tree", "agents_hidden", "status_signs", "default_view", "chat_width", "delegated", "new_tab", "enter_sends", "long_paste", "artifacts", "suggestions", "quick_replies", "file_size", "file_open", "wrap_lines",
    "input_mode", "display_mode", "herdr_window", "wheel_speed", "password_field", "clipboard", "images", "bar_layout",
    "alerts", "alert_sound", "alert_input", "alert_permission", "alert_error", "alert_done", "alert_workers", "alert_pcs", "permission", "model",
    "usage", "usage_limit", "usage_count", "usage_source", "usage_sort", "go_on", "skip_all"],
  settings: ["font_browse", "font_pick", "font_search", "agent_sign_in", "agents_check", "agents_pc", "alerts_anew", "alerts_on", "alerts_test", "copy_command", "found", "github", "links", "record_key", "reload", "restore", "runtime", "search", "skills_remove", "theme_docs", "unfold", "update", "update_herdr", "what_is_sent"],
  account: ["add_pc", "add_way", "erase", "how", "remove", "sign_in", "sign_out"],
  accounts: ["add", "hide", "hub", "move", "remove", "restore", "sign_in"],
  devices: ["account", "add_pc", "check", "connect", "copy_address", "reconnect", "remove", "rename", "reset_relay", "revoke_all", "show_pc", "sign_out", "tailscale"],
  connect: ["account", "add_found", "add_pc", "copy_code", "copy_link", "get_code", "pair_self", "relay", "route", "show_qr", "ssh", "tab_device", "tab_pc", "tailscale"],
  signin: ["copy_code", "in_terminal", "open_page", "send_code"],
  chrome: ["begin", "choose", "connect", "connect_this", "end", "forbid", "go_on", "how", "other"],
  // the small window of the desktop app
  tray: ["agent", "card", "more", "open", "quit", "terminal", "update"],
} as const;
/** One of them, as it is counted. */
export type Control = { [Part in keyof typeof CONTROLS]: `${Part}_${typeof CONTROLS[Part][number]}` }[keyof typeof CONTROLS];
export const CONTROL_NAMES = Object.entries(CONTROLS).flatMap(([part, names]) => names.map((name) => `${part}_${name}`)) as Control[];

/** The agents a change of the view is told of by name. Any other is `other`: a name somebody gave theirs goes nowhere. */
export const AGENTS = ["agy", "claude", "cmd", "codex", "copilot", "devin", "dsh-tui", "gemini", "gjc", "grok", "hermes", "kimi", "kiro", "muse", "omo", "omp", "opencode", "pi"] as const;
/** From a pane's terminal to its chat or back, which is counted twice: by the agent that runs there, and by what asked for it. */
export type View = `view_${"chat" | "terminal"}_${typeof AGENTS[number] | "other" | "shell" | "by_header" | "by_pane" | "by_shortcut"}`;
export const VIEWS = ["chat", "terminal"].flatMap((to) => [...AGENTS, "other", "shell", "by_header", "by_pane", "by_shortcut"].map((by) => `view_${to}_${by}`)) as View[];

const SIZE = ["smaller", "larger"] as const, ON_OFF = ["on", "off"] as const;
/**
 * Which list of settings this is, those of the PC with it (apps/host/services/telemetry-settings.ts). One more each time a setting comes or
 * goes, or is another as it comes; that file then says from which list on it is meant so. A PC takes what a page says by its own list only.
 *  1: the settings of 0.6.0, the first that tells of any
 *  2: appearance, sidebar, message queue, link and touch preferences restored from 0.5.19
 *  3: every row of the appearance, the terminal, the alerts and the agents, told as it is seen and as it is changed
 */
export const LIST = 3;
/**
 * The settings that a device keeps for itself, each with the words that may be told of it. Of any other value, as of all
 * that somebody typed, only that it is not as it came. Those that all devices share the PC knows itself.
 */
export const SETTINGS = {
  workingStyle: ["spark", "minimal", "dot"], foldHelpers: [], sidebarBackgroundWorkspaces: [], foldWork: ["off", "commands"], webLinks: ["tab"], chatKeyRow: [],
  density: [], uiFontSize: SIZE, uiFontFamily: ["system", "noto"], chatFontSize: SIZE, chatFontFamily: [], terminalFontSize: SIZE, terminalFontFamily: [], terminalLineHeight: SIZE, fileFontSize: SIZE,
  listOrder: ["workspace", "waiting", "activity", "name"], listOrderWithin: ["wait", "name"], listOrderReverse: [], sidebarPeek: [], sidebarContext: [], sidebarAgentTree: [], sidebarHideAgentsList: [], statusIndicators: ["classic", "earlier", "dots", "symbols"], hiddenPcs: [], pcOrder: [], pcLoad: [],
  defaultView: ["chat", "terminal"], newTabButton: ["choose", "agent"], expandThinking: [], chatWidth: ["narrow", "wide", "full"], showDelegatedTasks: [], enterSends: ON_OFF, composerAttachLongPaste: [], composerArtifacts: [], composerBtw: [], suggestionChip: [], fileOpen: [], wrapCode: [], diffStyle: [],
  terminalInputMode: [], terminalDisplayMode: ["fit", "wrap", "original"], releasePaneAway: [], followHerdrFocus: [], terminalWheelSpeed: ["2_to_3", "4_to_6", "7_to_10"], terminalSecretField: ON_OFF, paneClipboard: [], terminalImages: [], codexDrag: [],
  keyBarItems: ["full", "custom"], keyBarOwnKeys: [], keyBarCustomStyle: [], terminalKeyboardOnRequest: [], terminalFoldKeyBar: [], terminalAttachButton: [], terminalDoubleTapPaste: [], keyBarHaptics: [], shortcutOverrides: [], herdrPrefixKeys: [],
  alertsOn: [], alertSound: [], alertInput: [], alertPermission: [], alertError: [], alertDone: ["off", "always"], alertWorkers: [], alertPcs: [], agentMoves: ["quiet", "off"], keepScreenOn: [],
} as const satisfies Record<string, readonly string[]>;
export type Setting = keyof typeof SETTINGS;

/** What is no control and does not always stand there. */
export const SHOWN = [
  "agent_pinned", "chat", "composer_stop", "in_app_alert", "minimap", "model_picker", "pr_badge", "status_bar", "stopped_sessions", "terminal", "view_switch_header",
  "browser_panel", "changes", "diagram", "file_audio", "file_image", "file_markdown", "file_other", "file_page", "file_pdf", "file_text", "file_video", "folder", "formula", "web_page",
] as const;
