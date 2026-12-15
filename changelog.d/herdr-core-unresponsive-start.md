### Fixed
- A herdr-core whose `hc` answers `--version` but whose core never answers at startup no longer
  keeps serving a dead herdr-core: startup now fails as a core start failure, so a found or saved
  herdr-core falls back to herdr TUI (with Settings explaining why) while `OVIS_RUNTIME=herdr-core`
  still stops. An answering core that only omits its PID continues serving herdr-core as before.
