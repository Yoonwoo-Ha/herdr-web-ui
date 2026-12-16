### Fixed
- You can switch to Chat without a Codex thread ID. When Ovis cannot identify the
  saved conversation, Chat shows recent questions and replies from the terminal.
  It switches back to the saved history automatically when Ovis finds it.
- On Linux and macOS, the first local Codex launch or resume through Ovis adds
  `thread-id` to the built-in status line. This also shows the ID outside Ovis.
  You can remove it with `/statusline` or skip setup with `OVIS_CODEX_THREAD_ID=0`.
