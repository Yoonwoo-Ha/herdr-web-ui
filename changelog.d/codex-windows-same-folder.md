### Fixed
- On Windows, Chat finds the conversation of each Codex pane when several run in one folder,
  including a Codex installed with npm. Panes that share Codex's app-server daemon need `thread-id`
  enabled in Codex's `/statusline`, which Chat now reads on Windows too. (by @Noobear)
