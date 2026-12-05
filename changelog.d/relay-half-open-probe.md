### Fixed
- Relay clients now probe an open carrier on `online`, `visibilitychange`, and unanswered
  terminal WebSocket liveness probes, tearing down half-open carriers after 3 s and redialing
  immediately instead of reopening streams onto a dead carrier until TCP times out.
