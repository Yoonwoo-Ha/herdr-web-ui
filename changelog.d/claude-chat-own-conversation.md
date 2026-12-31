### Fixed
- Chat shows the terminal's own Claude Code conversation again on Windows, behind a script that sets
  `CLAUDE_CONFIG_DIR`, in an `hc attach` tab, and while a `claude -p` runs inside. The same goes for several
  conversations in the background.
- The list of earlier conversations has those kept under `CLAUDE_CODE_PROJECT_DIR_NAME` again. While a command of
  your own, such as a sandbox, runs Claude in a folder, Ovis no longer resumes a conversation there outside of it,
  and says why.
