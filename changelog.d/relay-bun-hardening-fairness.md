### Added
- Self-hosted Bun relays now accept opt-in `--trusted-proxy` (`RELAY_TRUSTED_PROXY`) to extract real
  client IPs behind reverse proxies such as Caddy/nginx (walking `X-Forwarded-For` right-to-left
  while staying fail-closed by default) and `--public-origin` (`RELAY_PUBLIC_ORIGIN`) to reject
  mismatched `Host` headers on WebSocket endpoints with `421 Misdirected Request`.

### Fixed
- Pending client handshake eviction (`MAX_PENDING`) is now source-fair using ephemeral per-process
  HMAC tags of normalized IPv4 or IPv6 `/64` source buckets, so a single flooding IP displaces only
  its own waiting sockets instead of evicting honest devices mid-handshake.
- Eliminated O(N) hot-path scans in `relay/bun.ts` and `relay/bun-limits.ts` (lazy rate-limiter
  pruning, O(1) room-type counters, and `drain`-tracked backpressure sets for O(1) common-case
  frame forwarding).
