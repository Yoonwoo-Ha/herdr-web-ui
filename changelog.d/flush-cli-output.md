### Fixed
- CLI answers and errors now finish writing before Ovis exits, so long SDK and JSON responses are
  complete through slow pipes and early-closed readers end quietly.
