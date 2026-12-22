### Fixed
- Chat no longer refuses a message to OmO with "the pane's terminal or agent session changed" while OmO runs its
  turns with Claude Code and herdr labels the pane `claude`.
- On Linux and macOS, a message for OmO is no longer typed while a Claude Code or another agent that you started
  yourself runs in the same foreground job, where it could take the text.
