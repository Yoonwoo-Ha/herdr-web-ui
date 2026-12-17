### Changed
- When the desktop app cannot start, it now says why in one plain sentence (port in use, herdr-core
  missing or not starting, data folder not writable, disk full, another Ovis already running, files
  missing after an update, server crash) with one button that fixes or follows up on it: Try again,
  Use the other Ovis, Reinstall herdr-core, Open logs, Download Ovis or Report the problem. A busy
  port is fixed by Try again, which starts on another port; quitting the program that holds it is
  offered beside it and asked about first. The raw error stays behind Details and in the log. The
  whole start screen is in the app's language and follows the system's light theme.
