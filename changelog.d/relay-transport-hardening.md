### Added
- Pairing QR offers now embed ranked direct carrier hints (Tailscale first, then private RFC 1918
  LAN, excluding link-local `169.254.*`) and can be minted while the relay is offline as long as a
  direct carrier is listening; direct carriers accept six-digit code pairing while keeping codeless
  SAS digit comparison relay-only.
- PCs with direct connections enabled advertise `_ovis._tcp.local.` over LAN mDNS so other Ovis PCs
  on the same local network can rediscover a peer whose IP address changed.
- Self-hosted Bun relays now enforce outbound backpressure and queued-byte budgets (`256 KiB` per
  socket, `64 MiB` total, `8 MiB` per address, closing stalled peers with `1013`) and support
  optional per-PC monthly byte metering (`--max-bytes-per-pc`, `--meter-state`, `?channel=control`
  control bucket, and close code `4430`).
- Added an in-process network simulation regression suite (`relay/netsim.ts`, `relay/netsim.test.ts`)
  covering LAN, good 5G, lossy 4G, silent blackhole handoff and CGNAT relay-only profiles.

### Changed
- Shortened the direct-carrier head start before opening the relay from 300 ms to 100 ms, and race
  direct and relay simultaneously (0 ms head start) for PCs where the relay won the previous open
  (resetting on direct win, direct probe success, `online` or OS wake).
- PC relay links and relay clients now detect OS sleep/wake clock jumps and immediately drop
  half-open sockets to redial instead of waiting for keepalive timeouts or backoff delays.
