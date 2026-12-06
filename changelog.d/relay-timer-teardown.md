### Fixed
- Failed or aborted relay handshakes and direct-carrier races no longer leave background retry or wait
  timers running, and server shutdown now cancels pending pairing expiry timers and stops in-flight
  status-tracker refresh chains.
