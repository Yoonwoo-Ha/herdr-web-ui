### Changed
- The desktop app and **Install herdr-core** in Settings bring herdr-core 0.1.23 (was 0.1.17), with
  its fixes since: the core recovers from a full disk, a second core with another state folder no
  longer takes over the running one, PowerShell 7 and other programs under system PATH entries are
  found on Windows, and the core starts on older Linux with systemd 239. On macOS the app still ships
  the plain `herdr-core`, signed with the app, not the separate Herdr Core app. An app update moves
  the running core to 0.1.23 and keeps its terminals.
