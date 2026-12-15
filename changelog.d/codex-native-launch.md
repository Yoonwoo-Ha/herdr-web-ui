### Changed
- New Codex panes on herdr-core now use Codex's usual server by default, so you can use
  Codex's own remote control. For direct Chat turns and approvals through a private server,
  set `OVIS_CODEX_APP_SERVER=1` on the Ovis host and restart it.

### Added
- On Linux and macOS, use **View Codex history by ID** in Chat to read a loaded local
  conversation without switching your terminal. Find its ID in Codex's `/status` session tab.

### Fixed
- Chat can follow a local Codex session across multiple panes, late connections and
  side chats when the live screen uniquely identifies the conversation.
- Ovis leaves local Codex's own terminal recovery reports intact when it cannot identify
  the conversation. Local Codex versions that send no report can return to a shell after
  a lost terminal.
