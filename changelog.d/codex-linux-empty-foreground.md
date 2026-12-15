### Fixed
- On Linux, Codex Chat now recovers the pane's Codex process from `shell_pid` and its active
  terminal foreground process group when `pane.process_info` reports an empty `foreground_processes`
  list (both for direct Codex launches and shell-launched Codex sessions), failing closed when the
  foreground process cannot be unambiguously verified.
