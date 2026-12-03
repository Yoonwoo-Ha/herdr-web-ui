### Fixed
- Coalesced remote `herdr-core` snapshot refreshes, `machine.list` checks, `pane.read` metadata
  lookups, and remote `pane.process_info` / card polls to prevent continuous RPC storms and
  timeout-reconnect loops over high-latency connections.
