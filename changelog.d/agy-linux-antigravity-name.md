### Fixed
- Chat sends to Antigravity (agy) on Linux. Its package starts `agy` as a process named `antigravity`, which Ovis
  recognized only on macOS, so every send said "the pane's terminal or agent session changed" and Chat showed no
  conversation.
