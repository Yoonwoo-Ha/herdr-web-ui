### Fixed
- The herdr plugin's `start` command now checks which `HERDR_SOCKET` an already-running Ovis on the
  same port is bound to and warns with both sockets and session names instead of silently reporting
  "Ovis already running" for the wrong herdr session.
- `ovis status` (and the plugin's `status` action) now prints the bound herdr socket and session
  name when known from the running server or plugin config, and flags when the running server serves
  a different session than expected.
