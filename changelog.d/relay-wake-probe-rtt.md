### Fixed
- Reopening the app on a connection that died while it was away (a Wi-Fi/cellular handoff, an
  expired NAT entry, a short trip to the background) reconnects in about a second instead of
  over three: the liveness check now waits four round trips of that connection (at least 1 s,
  at most 3 s) for its answer.
