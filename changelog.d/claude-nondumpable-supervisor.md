### Fixed
- A Claude Code pane launched behind a non-dumpable sandbox supervisor (such as `nono`) no longer
  falls back to the terminal on Linux: the supervisor is passed over when `/proc/<pid>/status`
  shows all four of its UIDs belong to the current user and its parent is a hinted wrapper process.
