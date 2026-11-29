### Fixed
- A phone you removed in Settings → Devices and then paired again with a code connects again over
  Tailscale: pairing it lets its Tailscale device back in (logged as an Allow), where before its
  terminal was cut off on every reconnect. Another pairing of that phone made before the removal now
  stays out on every request, and the PC's own screen asks whether to allow it.
