### Fixed
- A `/new` or another command sent while Codex works on the first message of a conversation goes into its
  queue. Often it stayed in Codex's line without being sent, and what came behind it was refused.
