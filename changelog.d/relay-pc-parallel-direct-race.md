### Changed
- PC-to-PC relay sign-ins now race Tailscale and LAN direct carriers in parallel (two-lane, up to
  2 concurrent dials) and overlap with the relay after a 100 ms head start instead of waiting out
  blackholed LAN or direct budgets sequentially for up to 1.5 s.
