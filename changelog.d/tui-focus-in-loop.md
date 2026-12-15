### Fixed
- `ovis tui` no longer enters a `CSI I` / `DECSET 1004h` focus-report loop on focused Ghostty and
  foot terminals, which locked panes in `Painting` and caused high CPU/GPU usage.
