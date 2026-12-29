/**
 * The rows of today's settings at a desk, page by page, `> ` before one that waits in a fold. SettingsDialog.rows.test.tsx
 * holds it against today's settings, and ways.settings.ts against those of next/.
 */
export const TODAYS_ROWS = {
  appearance: ["Theme", "Light theme", "Theme file", "Chat Markdown", "Interface font size", "Interface font", "Terminal font", "Terminal line height", "Chat font", "Density", "Language", "Sidebar rows", "Agents order",
    "> Name tabs from the first message", "> Sidebar filter", "> Show the sidebar on hover", "> Background workspaces apart", "> Context left on agent rows", "> Agents under workspaces", "> List switch atop the sidebar", "> Fold helpers under their agent", "> Agent logos", "> Status indicators", "> File text size", "> Working indicator"],
  chat: ["Panes open in", "Show thinking", "Chat width", "Collapse work", "Show delegated tasks", "Enter sends", "Composer buttons", "Attach long pastes", "Show above the message box", "Open files", "Web links",
    "> Send queued messages automatically", "> Wrap long lines", "> Edit text files", "> Reopen files on return", "> Reuse tab for external links"],
  terminal: ["Terminal input mode", "Terminal display mode", "Password field", "Wheel scroll speed", "Key bar layout", "Key bar", "herdr window", "Ghostty config", "> Clipboard from a pane"],
  shortcuts: ["Command palette", "Find in terminal", "Switch chat / terminal", "Focus pane input", "Quote it in your message", "Scroll pane up", "Scroll pane down", "Toggle sidebar", "New workspace", "New tab", "Rename tab", "Split pane right", "Split pane down", "Zoom or unzoom pane", "Close pane", "Close tab", "Reopen closed panel", "Previous pane", "Next pane", "Previous tab", "Next tab", "Previous workspace", "Next workspace", "Previous agent", "Next agent", "Settings", "Hold message in chat",
    "> Use herdr's prefix keys"],
  experimental: ["Named agent groups", "Lock pinned agents", "Collie", "Codex panes: let Codex select and scroll", "OMP: side conversations chip", "OpenCode: subagent ends from their session", "OMP on macOS herdr-core: chat from the session it holds open"],
} as const satisfies Record<string, readonly string[]>;
