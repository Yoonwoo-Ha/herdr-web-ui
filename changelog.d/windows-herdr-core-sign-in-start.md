### Added
- On Windows, `install.ps1` runs Ovis on herdr-core (the Herdr app's core) without herdr, as
  `install.sh` does on Linux and macOS: on a PC where herdr-core answers and herdr is not installed,
  or with `OVIS_RUNTIME=herdr-core`, it installs the release outside herdr's plugins, writes
  `OVIS_RUNTIME=herdr-core` to `~\.config\ovis\env`, and starts Ovis now and at every sign-in (the
  value `Ovis on herdr-core` under HKCU's Run key), so herdr's TUI no longer has to run for it.
  An Ovis herdr plugin already switched to herdr-core in Settings > About > Terminals is moved on the
  next install: its server is stopped, its settings and token carried over, and the plugin removed.
