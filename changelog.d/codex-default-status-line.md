### Fixed
- Codex Chat no longer loses the conversation after **Default status line** is chosen in Codex's
  `/statusline`. Ovis now reads `status_line_provider = "default"` as Codex's own line, so the
  `thread-id` shown there identifies the conversation as before.
