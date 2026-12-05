### Fixed
- A Claude Code session started with `CLAUDE_CODE_PROJECT_DIR_NAME` (beside its own `CLAUDE_CONFIG_DIR`)
  shows in the chat, the agent list and the session history: its transcript is looked for in the
  project folder that variable names, not only the one its working folder gives.
