/** The rows of the settings at a desk, page by page, `> ` before one that waits in a fold, beside a PC that runs herdr. */
export const SETTINGS_ROWS = {
  appearance: ["Language", "Interface font size", "Terminal font size", "Sidebar rows", "Show thinking",
    "> Density", "> Theme file", "> Interface font", "> Terminal font", "> Chat font", "> Terminal line height",
    "> Name tabs from the first message", "> Name worktrees after their conversation", "> Show the sidebar on hover", "> Background workspaces apart", "> Fold helpers under their agent", "> Agent logos", "> Context left on agent rows", "> Agents under workspaces", "> Status indicators",
    "> Panes open in", "> Chat width", "> Collapse work", "> Show delegated tasks", "> Tab row + button", "> Chat Markdown", "> Working indicator",
    "> File text size", "> Open files", "> Web links", "> Wrap long lines",
    "> Enter sends", "> Send queued messages automatically", "> Attach long pastes", "> Artifacts button (Claude Code)", "> Show above the message box"],
  terminal: ["Terminal input mode", "Key bar layout", "Keys on the bar", "> Terminal display mode", "> Wheel scroll speed", "> herdr window", "> Clipboard from a pane", "> Password field"],
  alerts: ["Get alerts", "Play sounds", "Also while Ovis is closed", "> Turns that count as finished", "> Task for another agent finished", "> 쓰래드리퍼", "> 맥미니", "> 호스트해치"],
  shortcuts: ["Command palette", "Find in terminal", "Switch chat / terminal", "Focus pane input", "Quote it in your message", "Scroll pane up", "Scroll pane down", "Toggle sidebar", "New workspace", "New tab", "Rename tab", "Split pane right", "Split pane down", "Zoom or unzoom pane", "Close pane", "Close tab", "Reopen closed panel", "Previous pane", "Next pane", "Previous tab", "Next tab", "Previous workspace", "Next workspace", "Previous agent", "Next agent", "Settings", "Hold message in chat", "Open next waiting pane", "Jump to my message",
    "Use herdr's prefix keys"],
  experimental: ["Named agent groups", "Lock pinned agents", "Codex panes: let Codex select and scroll", "OMP: side conversations chip", "OpenCode: subagent ends from their session", "OMP on macOS herdr-core: chat from the session it holds open"],
} as const satisfies Record<string, readonly string[]>;
