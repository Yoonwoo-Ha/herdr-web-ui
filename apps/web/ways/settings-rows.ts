/** The rows of the settings at a desk, page by page, `> ` before one that waits in a fold, beside a PC that runs herdr. */
export const SETTINGS_ROWS = {
  appearance: ["Theme", "Theme file", "Interface font size", "Interface font", "Terminal font", "Terminal line height", "Chat font", "Density", "Language", "Agents order", "Within a state", "Name worktrees after their conversation",
    "> Show the sidebar on hover", "> Context left on agent rows", "> Agents under workspaces", "> Status indicators", "> File text size"],
  chat: ["Panes open in", "Tab row + button", "Show thinking", "Chat width", "Show delegated tasks", "Enter sends", "Attach long pastes", "Artifacts button (Claude Code)", "Show above the message box", "Open files", "Wrap long lines"],
  terminal: ["Terminal input mode", "Terminal display mode", "herdr window", "Wheel scroll speed", "Password field", "Clipboard from a pane", "Key bar layout", "Keys on the bar"],
  alerts: ["Alerts on this device", "Play sounds", "Needs input", "Needs permission", "Stopped on an error", "Turn finished", "Task for another agent finished", "쓰래드리퍼", "맥미니", "호스트해치"],
  shortcuts: ["Command palette", "Find in terminal", "Switch chat / terminal", "Focus pane input", "Quote it in your message", "Scroll pane up", "Scroll pane down", "Toggle sidebar", "New workspace", "New tab", "Rename tab", "Split pane right", "Split pane down", "Zoom or unzoom pane", "Close pane", "Close tab", "Reopen closed panel", "Previous pane", "Next pane", "Previous tab", "Next tab", "Previous workspace", "Next workspace", "Previous agent", "Next agent", "Settings", "Hold message in chat", "Open next waiting pane", "Jump to my message",
    "Use herdr's prefix keys"],
  experimental: ["Named agent groups", "Lock pinned agents", "Codex panes: let Codex select and scroll", "OMP: side conversations chip", "OpenCode: subagent ends from their session", "OMP on macOS herdr-core: chat from the session it holds open"],
} as const satisfies Record<string, readonly string[]>;
